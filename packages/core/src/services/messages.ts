import {
  HarnessError,
  type AttachmentRef,
  type GenerationSnapshot,
  type Id,
  type Message,
  type MessageError,
  type MessageOrigin,
  type MessagePart,
  type MessageRole,
  type MessageStatus,
  type MessageUsage,
  type MessageAuthor,
} from '@monolith/contracts';
import { json, type Database } from '../storage/database.ts';
import { now } from '../util.ts';

interface MessageRow {
  id: number;
  conversation_id: number;
  seq: number;
  role: string;
  status: string;
  parts_json: string;
  snapshot_json: string | null;
  usage_json: string | null;
  error_json: string | null;
  created_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  first_token_ms: number | null;
  meta_json: string | null;
}

/** Texte indexé pour la recherche : réponses et texte utilisateur, sans la réflexion. */
export function searchableText(parts: MessagePart[]): string {
  return parts
    .filter((p): p is Extract<MessagePart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

/** Dernier état enregistré d'un élément : un texte grandit sur place, le reste est remplacé par un nouvel objet. */
interface SavedPart {
  part: MessagePart;
  length: number;
}
/** Sans effet si le message a été supprimé entre-temps (conversation supprimée pendant la réponse). */
const SAVE_LIVE_PART =
  'INSERT INTO message_live_parts (message_id, idx, part_json) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?) ON CONFLICT (message_id, idx) DO UPDATE SET part_json = excluded.part_json';
const partLength = (p: MessagePart): number => (p.type === 'text' || p.type === 'reasoning' ? p.text.length : 0);

export class MessageService {
  /** Réponses en cours d'écriture : état enregistré de chaque élément. */
  private readonly live = new Map<Id, SavedPart[]>();

  constructor(private readonly db: Database) {}

  list(conversationId: Id): Message[] {
    return this.db.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq', conversationId).map((r) => map(this.withLiveParts(r)));
  }

  /** Pièces jointes de la conversation, sans décoder les réponses (relues à chaque appel d'outil). */
  attachmentRefs(conversationId: Id): AttachmentRef[] {
    return this.db
      .all<{ parts_json: string }>("SELECT parts_json FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY seq", conversationId)
      .flatMap((r) => (r.parts_json.includes('"attachment"') ? json<MessagePart[]>(r.parts_json, []).flatMap((p) => (p.type === 'attachment' ? [p.attachment] : [])) : []));
  }

  /** Éléments enregistrés un par un d'une réponse en cours (ou interrompue) ; parts_json sinon. */
  private withLiveParts<T extends { id: number; status?: string; parts_json: string }>(row: T): T {
    if (row.status !== 'streaming') return row;
    const parts = this.db.all<{ part_json: string }>('SELECT part_json FROM message_live_parts WHERE message_id = ? ORDER BY idx', row.id);
    return parts.length ? { ...row, parts_json: `[${parts.map((p) => p.part_json).join(',')}]` } : row;
  }

  /** Contenu définitif écrit dans parts_json : les éléments enregistrés un par un ne servent plus. */
  private clearLive(id: Id): void {
    this.live.delete(id);
    this.db.run('DELETE FROM message_live_parts WHERE message_id = ?', id);
  }

  get(id: Id): Message {
    const row = this.db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', id);
    if (!row) throw new HarnessError('not_found', `Message ${id} introuvable`);
    return map(this.withLiveParts(row));
  }

  create(input: {
    conversationId: Id;
    role: MessageRole;
    status: MessageStatus;
    parts: MessagePart[];
    snapshot?: GenerationSnapshot | null;
    origin?: MessageOrigin;
    /** Conversation à plusieurs : auteur du message humain et identifiant du message sur le serveur. */
    author?: MessageAuthor | null;
    remoteId?: number | null;
  }): Message {
    const seq = (this.db.get<{ m: number | null }>('SELECT MAX(seq) AS m FROM messages WHERE conversation_id = ?', input.conversationId)?.m ?? 0) + 1;
    const meta: MessageMeta = {};
    if (input.origin && input.origin !== 'direct') meta.origin = input.origin;
    if (input.author) meta.author = input.author;
    if (input.remoteId) meta.remoteId = input.remoteId;
    const { lastInsertRowid } = this.db.run(
      'INSERT INTO messages (conversation_id, seq, role, status, parts_json, text, snapshot_json, meta_json, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      input.conversationId,
      seq,
      input.role,
      input.status,
      JSON.stringify(input.parts),
      searchableText(input.parts),
      input.snapshot ? JSON.stringify(input.snapshot) : null,
      Object.keys(meta).length ? JSON.stringify(meta) : null,
      now(),
      input.status === 'streaming' ? null : now(),
    );
    return this.get(lastInsertRowid);
  }

  /** Identifiant du message sur le serveur (conversation à plusieurs). */
  remoteId(id: Id): number | null {
    const row = this.db.get<{ meta_json: string | null }>('SELECT meta_json FROM messages WHERE id = ?', id);
    return json<MessageMeta>(row?.meta_json ?? null, {}).remoteId ?? null;
  }

  setRemoteId(id: Id, remoteId: number): void {
    const row = this.db.get<{ meta_json: string | null }>('SELECT meta_json FROM messages WHERE id = ?', id);
    if (!row) return;
    this.db.run('UPDATE messages SET meta_json = ? WHERE id = ?', JSON.stringify({ ...json<MessageMeta>(row.meta_json, {}), remoteId }), id);
  }

  /** Message local correspondant à un message du serveur. */
  findRemote(conversationId: Id, remoteId: number): Message | null {
    const row = this.db.get<MessageRow>("SELECT * FROM messages WHERE conversation_id = ? AND json_extract(meta_json, '$.remoteId') = ?", conversationId, remoteId);
    return row ? map(this.withLiveParts(row)) : null;
  }

  /** Copie d'un participant : contenu et état d'un message reçu du serveur. */
  replaceRemote(id: Id, parts: MessagePart[], status: MessageStatus): Message {
    this.clearLive(id);
    this.db.run('UPDATE messages SET parts_json = ?, text = ?, status = ?, completed_at = COALESCE(completed_at, ?) WHERE id = ?', JSON.stringify(parts), searchableText(parts), status, status === 'streaming' ? null : now(), id);
    return this.get(id);
  }

  /** Met à jour l'instantané (résolution du niveau de réflexion après un repli). */
  saveSnapshot(id: Id, snapshot: GenerationSnapshot): void {
    this.db.run('UPDATE messages SET snapshot_json = ? WHERE id = ?', JSON.stringify(snapshot), id);
  }

  /** Copie les messages de rang ≤ upToSeq (tous si null) vers une autre conversation (bifurcation). */
  copyTo(sourceId: Id, targetId: Id, upToSeq: number | null): number {
    // Réponse en cours dans la conversation d'origine : son contenu actuel est copié.
    for (const row of this.db.all<MessageRow>("SELECT * FROM messages WHERE conversation_id = ? AND status = 'streaming'", sourceId)) {
      this.db.run('UPDATE messages SET parts_json = ? WHERE id = ?', this.withLiveParts(row).parts_json, row.id);
    }
    return this.db.run(
      'INSERT INTO messages (conversation_id, seq, role, status, parts_json, text, snapshot_json, usage_json, error_json, meta_json, created_at, completed_at, duration_ms, first_token_ms) ' +
        "SELECT ?, seq, role, CASE status WHEN 'streaming' THEN 'interrupted' ELSE status END, parts_json, text, snapshot_json, usage_json, error_json, meta_json, created_at, completed_at, duration_ms, first_token_ms " +
        'FROM messages WHERE conversation_id = ? AND (? IS NULL OR seq <= ?) ORDER BY seq',
      targetId,
      sourceId,
      upToSeq,
      upToSeq,
    ).changes;
  }

  /** Retire les messages de rang ≥ seq (reprise). */
  deleteFrom(conversationId: Id, seq: number): number {
    return this.db.run('DELETE FROM messages WHERE conversation_id = ? AND seq >= ?', conversationId, seq).changes;
  }

  /** Remplace le contenu d'un message (action déclenchée…), le plus souvent terminé. */
  replaceParts(id: Id, parts: MessagePart[]): void {
    if (this.live.has(id)) return this.saveParts(id, parts);
    this.db.run('UPDATE messages SET parts_json = ? WHERE id = ?', JSON.stringify(parts), id);
  }

  /**
   * Persistance intermédiaire pendant le streaming (sans mise à jour de l'index plein texte). Seuls les
   * éléments nouveaux ou modifiés sont écrits : réécrire toute la réponse à chaque outil bloquait le
   * moteur de plus en plus longtemps au fil d'une longue réponse d'agent.
   */
  saveParts(id: Id, parts: MessagePart[]): void {
    const saved = this.live.get(id);
    const changed: number[] = [];
    parts.forEach((p, i) => {
      const s = saved?.[i];
      if (!s || s.part !== p || s.length !== partLength(p)) changed.push(i);
    });
    const shrunk = !saved || saved.length > parts.length;
    if (!changed.length && !shrunk) return;
    this.db.transaction(() => {
      if (shrunk) this.db.run('DELETE FROM message_live_parts WHERE message_id = ? AND idx >= ?', id, saved ? parts.length : 0);
      for (const i of changed) this.db.run(SAVE_LIVE_PART, id, i, JSON.stringify(parts[i]), id);
    });
    const next = saved ?? [];
    next.length = parts.length;
    for (const i of changed) next[i] = { part: parts[i]!, length: partLength(parts[i]!) };
    this.live.set(id, next);
  }

  finish(
    id: Id,
    result: { status: MessageStatus; parts: MessagePart[]; usage: MessageUsage | null; error: MessageError | null; durationMs: number; firstTokenMs: number | null },
  ): Message {
    this.db.transaction(() => {
      this.finishRow(id, result);
      this.clearLive(id);
    });
    return this.get(id);
  }

  private finishRow(id: Id, result: Parameters<MessageService['finish']>[1]): void {
    this.db.run(
      'UPDATE messages SET status = ?, parts_json = ?, text = ?, usage_json = ?, error_json = ?, completed_at = ?, duration_ms = ?, first_token_ms = ? WHERE id = ?',
      result.status,
      JSON.stringify(result.parts),
      searchableText(result.parts),
      result.usage ? JSON.stringify(result.usage) : null,
      result.error ? JSON.stringify(result.error) : null,
      now(),
      Math.round(result.durationMs),
      result.firstTokenMs === null ? null : Math.round(result.firstTokenMs),
      id,
    );
  }

  /**
   * Au démarrage : un message resté en `streaming` appartient à une génération interrompue
   * (fermeture, plantage). Il est marqué `interrupted`, son contenu partiel est conservé.
   */
  recoverInterrupted(): number {
    // Appels d'outils restés en cours : marqués interrompus (effet incertain), jamais rejoués.
    for (const stored of this.db.all<{ id: number; status: string; parts_json: string }>("SELECT id, status, parts_json FROM messages WHERE status = 'streaming'")) {
      const row = this.withLiveParts(stored);
      const parts = json<MessagePart[]>(row.parts_json, []);
      let changed = row !== stored;
      for (const p of parts) {
        if (p.type === 'tool' && ['pending', 'awaiting_permission', 'running'].includes(p.call.status)) {
          p.call.status = p.call.status === 'running' ? 'interrupted' : 'cancelled';
          p.call.finishedAt = now();
          changed = true;
        }
      }
      if (changed)
        this.db.transaction(() => {
          this.db.run('UPDATE messages SET parts_json = ?, text = ? WHERE id = ?', JSON.stringify(parts), searchableText(parts), row.id);
          this.clearLive(row.id);
        });
    }
    return this.db.run(
      "UPDATE messages SET status = 'interrupted', completed_at = ?, error_json = ? WHERE status = 'streaming'",
      now(),
      JSON.stringify({ code: 'interrupted', message: 'Génération interrompue par la fermeture de l’application.' } satisfies MessageError),
    ).changes;
  }
}

interface MessageMeta {
  origin?: MessageOrigin;
  author?: MessageAuthor;
  remoteId?: number;
}

function map(r: MessageRow): Message {
  const meta = json<MessageMeta>(r.meta_json, {});
  return {
    id: r.id,
    conversationId: r.conversation_id,
    seq: r.seq,
    role: r.role as MessageRole,
    origin: meta.origin ?? 'direct',
    ...(meta.author ? { author: meta.author } : {}),
    status: r.status as MessageStatus,
    parts: json<MessagePart[]>(r.parts_json, []),
    snapshot: json<GenerationSnapshot | null>(r.snapshot_json, null),
    usage: json<MessageUsage | null>(r.usage_json, null),
    error: json<MessageError | null>(r.error_json, null),
    createdAt: r.created_at,
    completedAt: r.completed_at,
    durationMs: r.duration_ms,
    firstTokenMs: r.first_token_ms,
  };
}
