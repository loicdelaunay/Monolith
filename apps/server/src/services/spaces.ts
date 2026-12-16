import {
  EMPTY_POLICY,
  USER_COLORS,
  cleanPolicy,
  mergePolicies,
  type EffectivePolicy,
  type MySpace,
  type ServerPolicy,
  type ServerUser,
  type Space,
  type SpaceMember,
  type SpaceRole,
} from '@monolith/contracts';
import { nowIso, parseJson, type Db } from '../db.ts';
import { badRequest, forbidden, notFound } from '../http.ts';
import type { Actor, Audit } from './audit.ts';

interface SpaceRow {
  id: number;
  name: string;
  description: string;
  color: string;
  policy_json: string;
  created_at: string;
  updated_at: string;
  members?: number;
}

const mapSpace = (r: SpaceRow): Space => ({ id: r.id, name: r.name, description: r.description, color: r.color, memberCount: r.members ?? 0, createdAt: r.created_at });

/** Espaces, membres (responsable ou membre) et politiques (par espace et par utilisateur). */
export class Spaces {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    /** Configuration modifiée pour ces utilisateurs : les postes connectés la rechargent. */
    private readonly onConfigChanged: (userIds: number[]) => void = () => undefined,
  ) {}

  list(): Space[] {
    return this.db.all<SpaceRow>('SELECT s.*, (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id) AS members FROM spaces s ORDER BY s.name COLLATE NOCASE').map(mapSpace);
  }

  /** Espaces visibles dans l'administration : tous pour un administrateur, ceux qu'il gère pour un responsable. */
  listManaged(user: ServerUser): Space[] {
    if (user.role === 'admin') return this.list();
    return this.db
      .all<SpaceRow>(
        "SELECT s.*, (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id) AS members FROM spaces s JOIN space_members me ON me.space_id = s.id AND me.user_id = ? AND me.role = 'manager' ORDER BY s.name COLLATE NOCASE",
        user.id,
      )
      .map(mapSpace);
  }

  listFor(userId: number): MySpace[] {
    return this.db
      .all<SpaceRow & { role: string }>('SELECT s.*, m.role FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE m.user_id = ? ORDER BY s.name COLLATE NOCASE', userId)
      .map((r) => ({ id: r.id, name: r.name, description: r.description, color: r.color, role: r.role === 'manager' ? 'manager' : 'member' }));
  }

  get(id: number): Space {
    const r = this.db.get<SpaceRow>('SELECT s.*, (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id) AS members FROM spaces s WHERE s.id = ?', id);
    if (!r) throw notFound('Espace introuvable');
    return mapSpace(r);
  }

  roleOf(spaceId: number, userId: number): SpaceRole | null {
    const r = this.db.get<{ role: string }>('SELECT role FROM space_members WHERE space_id = ? AND user_id = ?', spaceId, userId);
    return r ? (r.role === 'manager' ? 'manager' : 'member') : null;
  }

  /** Administrateur, ou responsable de cet espace. */
  canManage(spaceId: number, user: ServerUser): boolean {
    return user.role === 'admin' || this.roleOf(spaceId, user.id) === 'manager';
  }

  requireManage(spaceId: number, user: ServerUser): void {
    this.get(spaceId);
    if (!this.canManage(spaceId, user)) throw forbidden('Réservé aux administrateurs et aux responsables de cet espace');
  }

  requireMember(spaceId: number, user: ServerUser): void {
    this.get(spaceId);
    if (user.role !== 'admin' && !this.roleOf(spaceId, user.id)) throw forbidden('Vous n’êtes pas membre de cet espace');
  }

  create(input: { name: unknown; description?: unknown; color?: unknown }, actor: Actor): Space {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80) throw badRequest('Nom d’espace requis (80 caractères maximum)');
    const count = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM spaces')!.n;
    const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : USER_COLORS[(count + 3) % USER_COLORS.length]!;
    const at = nowIso();
    const { lastId } = this.db.run('INSERT INTO spaces (name, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', name, typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : '', color, at, at);
    this.audit.log(actor, 'space.create', name);
    return this.get(lastId);
  }

  update(id: number, patch: { name?: unknown; description?: unknown; color?: unknown }, actor: Actor): Space {
    const before = this.get(id);
    const name = patch.name !== undefined ? (typeof patch.name === 'string' ? patch.name.trim() : '') : before.name;
    if (!name || name.length > 80) throw badRequest('Nom d’espace requis (80 caractères maximum)');
    const description = patch.description !== undefined && typeof patch.description === 'string' ? patch.description.trim().slice(0, 1000) : before.description;
    const color = typeof patch.color === 'string' && /^#[0-9a-f]{6}$/i.test(patch.color) ? patch.color : before.color;
    this.db.run('UPDATE spaces SET name = ?, description = ?, color = ?, updated_at = ? WHERE id = ?', name, description, color, nowIso(), id);
    this.audit.log(actor, 'space.update', name);
    this.onConfigChanged(this.memberIds(id));
    return this.get(id);
  }

  delete(id: number, actor: Actor): number[] {
    const space = this.get(id);
    const members = this.memberIds(id);
    this.db.run('DELETE FROM spaces WHERE id = ?', id);
    this.audit.log(actor, 'space.delete', space.name);
    this.onConfigChanged(members);
    return members;
  }

  memberIds(spaceId: number): number[] {
    return this.db.all<{ user_id: number }>('SELECT user_id FROM space_members WHERE space_id = ?', spaceId).map((r) => r.user_id);
  }

  members(spaceId: number): SpaceMember[] {
    this.get(spaceId);
    return this.db
      .all<{ user_id: number; name: string; email: string; color: string; role: string; added_at: string }>(
        'SELECT m.user_id, u.name, u.email, u.color, m.role, m.added_at FROM space_members m JOIN users u ON u.id = m.user_id WHERE m.space_id = ? ORDER BY u.name COLLATE NOCASE',
        spaceId,
      )
      .map((r) => ({ userId: r.user_id, name: r.name, email: r.email, color: r.color, role: r.role === 'manager' ? 'manager' : 'member', addedAt: r.added_at }));
  }

  /** Ajout ou changement de rôle. Un responsable ajoute des membres ; seul un administrateur nomme des responsables. */
  setMember(spaceId: number, userId: number, role: SpaceRole, by: ServerUser): SpaceMember[] {
    this.requireManage(spaceId, by);
    const current = this.roleOf(spaceId, userId);
    if (by.role !== 'admin' && (role === 'manager' || current === 'manager')) throw forbidden('Seul un administrateur nomme ou retire les responsables');
    const user = this.db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', userId);
    if (!user) throw notFound('Utilisateur introuvable');
    this.db.run(
      'INSERT INTO space_members (space_id, user_id, role, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(space_id, user_id) DO UPDATE SET role = excluded.role',
      spaceId,
      userId,
      role,
      nowIso(),
    );
    this.audit.log({ id: by.id, name: by.name }, current ? 'space.member.role' : 'space.member.add', `${this.get(spaceId).name} / ${user.email}`, role);
    this.onConfigChanged([userId]);
    return this.members(spaceId);
  }

  removeMember(spaceId: number, userId: number, by: ServerUser): SpaceMember[] {
    this.requireManage(spaceId, by);
    const current = this.roleOf(spaceId, userId);
    if (!current) return this.members(spaceId);
    if (by.role !== 'admin' && current === 'manager') throw forbidden('Seul un administrateur retire un responsable');
    this.db.run('DELETE FROM space_members WHERE space_id = ? AND user_id = ?', spaceId, userId);
    const email = this.db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', userId)?.email ?? String(userId);
    this.audit.log({ id: by.id, name: by.name }, 'space.member.remove', `${this.get(spaceId).name} / ${email}`);
    this.onConfigChanged([userId]);
    return this.members(spaceId);
  }

  policy(spaceId: number): ServerPolicy {
    const r = this.db.get<{ policy_json: string }>('SELECT policy_json FROM spaces WHERE id = ?', spaceId);
    if (!r) throw notFound('Espace introuvable');
    return cleanPolicy(parseJson(r.policy_json, EMPTY_POLICY));
  }

  setPolicy(spaceId: number, raw: unknown, by: ServerUser): ServerPolicy {
    this.requireManage(spaceId, by);
    const policy = cleanPolicy(raw);
    this.db.run('UPDATE spaces SET policy_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(policy), nowIso(), spaceId);
    this.audit.log({ id: by.id, name: by.name }, 'space.policy', this.get(spaceId).name, summarize(policy));
    this.onConfigChanged(this.memberIds(spaceId));
    return policy;
  }

  userPolicy(userId: number): ServerPolicy {
    const r = this.db.get<{ policy_json: string }>('SELECT policy_json FROM users WHERE id = ?', userId);
    if (!r) throw notFound('Utilisateur introuvable');
    return cleanPolicy(parseJson(r.policy_json, EMPTY_POLICY));
  }

  setUserPolicy(userId: number, raw: unknown, actor: Actor): ServerPolicy {
    const policy = cleanPolicy(raw);
    const r = this.db.run('UPDATE users SET policy_json = ? WHERE id = ?', JSON.stringify(policy), userId);
    if (!r.changes) throw notFound('Utilisateur introuvable');
    const email = this.db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', userId)!.email;
    this.audit.log(actor, 'user.policy', email, summarize(policy));
    this.onConfigChanged([userId]);
    return policy;
  }

  /** Espace actif retenu : celui demandé s'il en est membre, sinon le premier de ses espaces (ou aucun). */
  resolveActive(userId: number, wanted: number | null | undefined): number | null {
    const spaces = this.listFor(userId);
    if (wanted && spaces.some((s) => s.id === wanted)) return wanted;
    return spaces[0]?.id ?? null;
  }

  effective(userId: number, spaceId: number | null): EffectivePolicy {
    return mergePolicies(spaceId ? this.policy(spaceId) : null, this.userPolicy(userId));
  }
}

function summarize(p: ServerPolicy): string {
  const skills = Object.entries(p.skills).map(([k, v]) => `${k}=${v}`);
  return [
    skills.length ? `skills : ${skills.join(', ')}` : '',
    p.permissionPolicy ? `autorisations : ${p.permissionPolicy.value} (${p.permissionPolicy.mode === 'forced' ? 'imposé' : 'proposé'})` : '',
    p.rules.length ? `${p.rules.length} règle(s)` : '',
    p.keyMode ? `clés : ${p.keyMode}` : '',
    p.models ? `modèles : ${p.models.length}` : '',
  ]
    .filter(Boolean)
    .join(' ; ')
    .slice(0, 1900);
}
