import { randomUUID } from 'node:crypto';
import type { CollabAiMode, CollabConversation, CollabCreateInput, CollabMessage, CollabPublish, MessageDelta, MessagePart, ServerUser, ServerWsMessage } from '@monolith/contracts';
import { nowIso, parseJson, type Db } from '../db.ts';
import { badRequest, forbidden, notFound } from '../http.ts';
import type { Spaces } from './spaces.ts';

export interface Broadcaster {
  toUsers(userIds: number[], msg: ServerWsMessage, exceptUserId?: number): void;
  isOnline(userId: number): boolean;
}

interface ConvRow {
  id: string;
  space_id: number;
  owner_id: number;
  owner_name: string;
  title: string;
  ai_mode: string;
  closed: number;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
  message_count: number;
}

interface MsgRow {
  id: number;
  seq: number;
  role: string;
  author_id: number | null;
  author_name: string | null;
  author_color: string | null;
  owner_message_id: number | null;
  parts_json: string;
  status: string;
  model: string | null;
  created_at: string;
  updated_at: string;
}

const STATUSES = ['complete', 'streaming', 'error', 'cancelled', 'interrupted'];
const MAX_PARTS_JSON = 2 * 1024 * 1024;

const mapMsg = (r: MsgRow): CollabMessage => ({
  id: r.id,
  seq: r.seq,
  role: r.role === 'assistant' ? 'assistant' : r.role === 'system' ? 'system' : 'user',
  author: r.author_id !== null || r.author_name ? { id: r.author_id ?? 0, name: r.author_name ?? '', color: r.author_color ?? '#888888' } : null,
  parts: parseJson<MessagePart[]>(r.parts_json, []),
  status: (STATUSES.includes(r.status) ? r.status : 'complete') as CollabMessage['status'],
  model: r.model,
  ownerMessageId: r.owner_message_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/**
 * Parties publiées : les pièces jointes restent chez le propriétaire (remplacées par leur nom), et un message
 * trop volumineux ne garde que son texte.
 */
export function sanitizeParts(parts: unknown): MessagePart[] {
  if (!Array.isArray(parts)) return [];
  const out: MessagePart[] = [];
  for (const p of parts.slice(0, 500) as MessagePart[]) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text' || p.type === 'reasoning') out.push({ ...p, text: String(p.text ?? '').slice(0, 200_000) });
    else if (p.type === 'notice') out.push({ type: 'notice', level: p.level, code: String(p.code ?? '').slice(0, 60), text: String(p.text ?? '').slice(0, 2000) });
    else if (p.type === 'attachment') out.push({ type: 'notice', level: 'info', code: 'collab_attachment', text: `Pièce jointe : ${String(p.attachment?.name ?? 'fichier')}` });
    else if (p.type === 'tool' && p.call && typeof p.call === 'object') out.push({ type: 'tool', call: p.call });
  }
  if (JSON.stringify(out).length > MAX_PARTS_JSON) {
    return [...out.filter((p) => p.type === 'text'), { type: 'notice', level: 'info', code: 'collab_truncated', text: 'Détails des outils non partagés (message trop volumineux).' }];
  }
  return out;
}

/** Conversations à plusieurs : l'IA tourne chez le propriétaire, le serveur conserve les messages et les relaie en direct. */
export class Collab {
  constructor(
    private readonly db: Db,
    private readonly spaces: Spaces,
    private readonly hub: Broadcaster,
  ) {}

  private row(id: string): ConvRow {
    const r = this.db.get<ConvRow>(
      `SELECT c.*, u.name AS owner_name, (SELECT COUNT(*) FROM collab_messages m WHERE m.conversation_id = c.id) AS message_count
       FROM collab_conversations c JOIN users u ON u.id = c.owner_id WHERE c.id = ?`,
      id,
    );
    if (!r) throw notFound('Conversation introuvable');
    return r;
  }

  private map(r: ConvRow): CollabConversation {
    const participants = this.db
      .all<{ user_id: number; name: string; color: string }>('SELECT p.user_id, u.name, u.color FROM collab_participants p JOIN users u ON u.id = p.user_id WHERE p.conversation_id = ? ORDER BY u.name COLLATE NOCASE', r.id)
      .map((p) => ({ userId: p.user_id, name: p.name, color: p.color, online: this.hub.isOnline(p.user_id) }));
    return {
      id: r.id,
      spaceId: r.space_id,
      ownerId: r.owner_id,
      ownerName: r.owner_name,
      title: r.title,
      aiMode: r.ai_mode === 'mention' ? 'mention' : 'every',
      participants,
      ownerOnline: this.hub.isOnline(r.owner_id),
      closed: !!r.closed,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      lastMessageAt: r.last_message_at,
      messageCount: r.message_count,
    };
  }

  memberIds(id: string): number[] {
    const r = this.row(id);
    return [r.owner_id, ...this.db.all<{ user_id: number }>('SELECT user_id FROM collab_participants WHERE conversation_id = ?', id).map((p) => p.user_id)];
  }

  private requireMember(id: string, user: ServerUser): ConvRow {
    const r = this.row(id);
    if (r.owner_id !== user.id && !this.db.get('SELECT 1 FROM collab_participants WHERE conversation_id = ? AND user_id = ?', id, user.id)) throw forbidden('Vous ne participez pas à cette conversation');
    return r;
  }

  private requireOwner(id: string, user: ServerUser): ConvRow {
    const r = this.row(id);
    if (r.owner_id !== user.id) throw forbidden('Réservé au propriétaire de la conversation');
    return r;
  }

  list(userId: number): CollabConversation[] {
    return this.db
      .all<ConvRow>(
        `SELECT c.*, u.name AS owner_name, (SELECT COUNT(*) FROM collab_messages m WHERE m.conversation_id = c.id) AS message_count
         FROM collab_conversations c JOIN users u ON u.id = c.owner_id
         WHERE c.owner_id = ? OR c.id IN (SELECT conversation_id FROM collab_participants WHERE user_id = ?)
         ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
        userId,
        userId,
      )
      .map((r) => this.map(r));
  }

  /** Administration : toutes les conversations (sans les messages). */
  listAll(): CollabConversation[] {
    return this.db
      .all<ConvRow>(
        `SELECT c.*, u.name AS owner_name, (SELECT COUNT(*) FROM collab_messages m WHERE m.conversation_id = c.id) AS message_count
         FROM collab_conversations c JOIN users u ON u.id = c.owner_id ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 500`,
      )
      .map((r) => this.map(r));
  }

  get(id: string, user: ServerUser): CollabConversation {
    return this.map(this.requireMember(id, user));
  }

  messages(id: string, user: ServerUser, since = 0): CollabMessage[] {
    this.requireMember(id, user);
    return this.db.all<MsgRow>('SELECT * FROM collab_messages WHERE conversation_id = ? AND seq > ? ORDER BY seq', id, since).map(mapMsg);
  }

  private cleanParticipants(spaceId: number, ownerId: number, ids: unknown): number[] {
    if (!Array.isArray(ids)) return [];
    const members = new Set(this.spaces.memberIds(spaceId));
    const out = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n !== ownerId))];
    const outsider = out.find((n) => !members.has(n));
    if (outsider !== undefined) throw badRequest('Les participants doivent être membres de l’espace');
    return out.slice(0, 50);
  }

  create(input: CollabCreateInput, owner: ServerUser): CollabConversation {
    const spaceId = Number(input.spaceId);
    this.spaces.requireMember(spaceId, owner);
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : 'Conversation partagée';
    const participants = this.cleanParticipants(spaceId, owner.id, input.participantIds);
    const id = randomUUID();
    const at = nowIso();
    this.db.tx(() => {
      this.db.run('INSERT INTO collab_conversations (id, space_id, owner_id, title, ai_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, spaceId, owner.id, title, input.aiMode === 'mention' ? 'mention' : 'every', at, at);
      for (const p of participants) this.db.run('INSERT INTO collab_participants (conversation_id, user_id, added_at) VALUES (?, ?, ?)', id, p, at);
    });
    const conv = this.map(this.row(id));
    this.hub.toUsers(this.memberIds(id), { type: 'collab.changed', conversation: conv });
    return conv;
  }

  update(id: string, patch: { title?: unknown; aiMode?: unknown; participantIds?: unknown; closed?: unknown }, user: ServerUser): CollabConversation {
    const r = this.requireOwner(id, user);
    const before = new Set(this.memberIds(id));
    this.db.tx(() => {
      if (typeof patch.title === 'string' && patch.title.trim()) this.db.run('UPDATE collab_conversations SET title = ? WHERE id = ?', patch.title.trim().slice(0, 200), id);
      if (patch.aiMode === 'every' || patch.aiMode === 'mention') this.db.run('UPDATE collab_conversations SET ai_mode = ? WHERE id = ?', patch.aiMode as CollabAiMode, id);
      if (typeof patch.closed === 'boolean') this.db.run('UPDATE collab_conversations SET closed = ? WHERE id = ?', patch.closed ? 1 : 0, id);
      if (patch.participantIds !== undefined) {
        const ids = this.cleanParticipants(r.space_id, r.owner_id, patch.participantIds);
        this.db.run('DELETE FROM collab_participants WHERE conversation_id = ?', id);
        const at = nowIso();
        for (const p of ids) this.db.run('INSERT INTO collab_participants (conversation_id, user_id, added_at) VALUES (?, ?, ?)', id, p, at);
      }
      this.db.run('UPDATE collab_conversations SET updated_at = ? WHERE id = ?', nowIso(), id);
    });
    const conv = this.map(this.row(id));
    const after = this.memberIds(id);
    const removed = [...before].filter((u) => !after.includes(u));
    if (removed.length) this.hub.toUsers(removed, { type: 'collab.removed', id });
    this.hub.toUsers(after, { type: 'collab.changed', conversation: conv });
    return conv;
  }

  delete(id: string, user: ServerUser): void {
    const r = this.row(id);
    if (r.owner_id !== user.id && user.role !== 'admin') throw forbidden('Réservé au propriétaire de la conversation');
    const members = this.memberIds(id);
    this.db.run('DELETE FROM collab_conversations WHERE id = ?', id);
    this.hub.toUsers(members, { type: 'collab.removed', id });
  }

  private nextSeq(id: string): number {
    return (this.db.get<{ s: number | null }>('SELECT MAX(seq) AS s FROM collab_messages WHERE conversation_id = ?', id)?.s ?? 0) + 1;
  }

  /** Message d'un participant (ou du propriétaire depuis un autre poste) : texte seul, transmis au propriétaire. */
  post(id: string, user: ServerUser, text: unknown): CollabMessage {
    const r = this.requireMember(id, user);
    if (r.closed) throw badRequest('Cette conversation est fermée');
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body) throw badRequest('Message vide');
    if (body.length > 20_000) throw badRequest('Message trop long (20 000 caractères maximum)');
    const at = nowIso();
    const msg = this.db.tx(() => {
      const { lastId } = this.db.run(
        'INSERT INTO collab_messages (conversation_id, seq, role, author_id, author_name, author_color, parts_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        this.nextSeq(id),
        'user',
        user.id,
        user.name,
        user.color,
        JSON.stringify([{ type: 'text', text: body }]),
        'complete',
        at,
        at,
      );
      this.db.run('UPDATE collab_conversations SET last_message_at = ?, updated_at = ? WHERE id = ?', at, at, id);
      return mapMsg(this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE id = ?', lastId)!);
    });
    this.hub.toUsers(this.memberIds(id), { type: 'collab.message', id, message: msg });
    return msg;
  }

  /** Message du propriétaire (création ou mise à jour), ou reprise d'un message de participant. */
  publish(id: string, user: ServerUser, m: CollabPublish): CollabMessage {
    this.requireOwner(id, user);
    const ownerMessageId = Number(m.ownerMessageId);
    if (!Number.isInteger(ownerMessageId) || ownerMessageId <= 0) throw badRequest('Message invalide');
    const at = nowIso();
    const status = STATUSES.includes(m.status) ? m.status : 'complete';
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
    const saved = this.db.tx(() => {
      if (m.serverId) {
        const r = this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE id = ? AND conversation_id = ?', m.serverId, id);
        if (!r) throw notFound('Message introuvable');
        this.db.run('UPDATE collab_messages SET owner_message_id = ? WHERE id = ?', ownerMessageId, r.id);
        return { msg: mapMsg(this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE id = ?', r.id)!), changed: false };
      }
      const parts = JSON.stringify(sanitizeParts(m.parts));
      const existing = this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE conversation_id = ? AND owner_message_id = ?', id, ownerMessageId);
      if (existing) {
        this.db.run('UPDATE collab_messages SET parts_json = ?, status = ?, model = ?, updated_at = ? WHERE id = ?', parts, status, m.model ?? null, at, existing.id);
        return { msg: mapMsg(this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE id = ?', existing.id)!), changed: true };
      }
      const author = role === 'user' ? user : null;
      const { lastId } = this.db.run(
        'INSERT INTO collab_messages (conversation_id, seq, role, author_id, author_name, author_color, owner_message_id, parts_json, status, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        this.nextSeq(id),
        role,
        author?.id ?? null,
        author?.name ?? null,
        author?.color ?? null,
        ownerMessageId,
        parts,
        status,
        m.model ?? null,
        at,
        at,
      );
      this.db.run('UPDATE collab_conversations SET last_message_at = ?, updated_at = ? WHERE id = ?', at, at, id);
      return { msg: mapMsg(this.db.get<MsgRow>('SELECT * FROM collab_messages WHERE id = ?', lastId)!), changed: true };
    });
    if (saved.changed) this.hub.toUsers(this.memberIds(id), { type: 'collab.message', id, message: saved.msg });
    return saved.msg;
  }

  /** Flux en cours chez le propriétaire : relayé aux participants, non conservé (la version finale arrive par publish). */
  delta(id: string, user: ServerUser, ownerMessageId: number, deltas: MessageDelta[]): void {
    const r = this.requireOwner(id, user);
    const msg = this.db.get<{ id: number }>('SELECT id FROM collab_messages WHERE conversation_id = ? AND owner_message_id = ?', id, ownerMessageId);
    if (!msg || !Array.isArray(deltas)) return;
    const safe = deltas.slice(0, 200).filter((d) => d && (d.kind === 'text' || d.kind === 'reasoning' || d.kind === 'status' || d.kind === 'part'));
    this.hub.toUsers(this.memberIds(id), { type: 'collab.delta', id, messageId: msg.id, deltas: safe }, r.owner_id);
  }

  /** Connexion ou déconnexion d'un utilisateur : les participants de ses conversations voient si l'IA peut répondre. */
  presenceChanged(userId: number): void {
    const rows = this.db.all<{ id: string }>('SELECT id FROM collab_conversations WHERE owner_id = ? OR id IN (SELECT conversation_id FROM collab_participants WHERE user_id = ?)', userId, userId);
    for (const r of rows) this.hub.toUsers(this.memberIds(r.id), { type: 'collab.changed', conversation: this.map(this.row(r.id)) });
  }

  counts(): { conversations: number; messages: number } {
    return {
      conversations: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM collab_conversations')!.n,
      messages: this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM collab_messages')!.n,
    };
  }
}
