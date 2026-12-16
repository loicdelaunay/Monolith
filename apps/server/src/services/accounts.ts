import { USER_COLORS, type ClientIdentity, type LoginResult, type ServerRole, type ServerUser } from '@monolith/contracts';
import { nowIso, type Db } from '../db.ts';
import { hashPassword, hashToken, newToken, passwordProblem, verifyPassword } from '../crypto.ts';
import { HttpError, badRequest, forbidden, notFound } from '../http.ts';
import type { Actor, Audit } from './audit.ts';

interface UserRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  disabled: number;
  color: string;
  created_at: string;
  last_login_at: string | null;
  last_seen_at: string | null;
}

interface SessionRow {
  id: number;
  user_id: number;
  kind: string;
  active_space_id: number | null;
  last_seen_at: string;
  expires_at: string;
}

export interface AuthSession {
  sessionId: number;
  user: ServerUser;
  kind: 'web' | 'client';
  activeSpaceId: number | null;
}

const TTL_DAYS = { web: 7, client: 90 };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

export const mapUser = (r: UserRow): ServerUser => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role === 'admin' ? 'admin' : 'member',
  disabled: !!r.disabled,
  color: r.color,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at,
  lastSeenAt: r.last_seen_at,
});

export const actorOf = (u: ServerUser): Actor => ({ id: u.id, name: u.name });

function cleanEmail(value: unknown): string {
  const e = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EMAIL.test(e)) throw badRequest('Adresse e-mail invalide');
  return e;
}

function cleanName(value: unknown, fallback: string): string {
  const n = typeof value === 'string' ? value.trim() : '';
  if (n.length > 80) throw badRequest('Nom trop long (80 caractères maximum)');
  return n || fallback;
}

/** Comptes, mots de passe, sessions (jetons stockés hachés) et limitation des tentatives de connexion. */
export class Accounts {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly onChanged: (userId: number) => void = () => undefined,
  ) {}

  /** Aucun administrateur actif : l'initialisation est ouverte. */
  setupRequired(): boolean {
    return !this.db.get('SELECT 1 FROM users WHERE role = ? AND disabled = 0', 'admin');
  }

  list(): ServerUser[] {
    return this.db.all<UserRow>('SELECT * FROM users ORDER BY name COLLATE NOCASE').map(mapUser);
  }

  get(id: number): ServerUser {
    const r = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    if (!r) throw notFound('Utilisateur introuvable');
    return mapUser(r);
  }

  async create(input: { email: unknown; name?: unknown; password: unknown; role?: unknown }, actor: Actor): Promise<ServerUser> {
    const email = cleanEmail(input.email);
    const problem = passwordProblem(input.password);
    if (problem) throw badRequest(problem);
    if (this.db.get('SELECT 1 FROM users WHERE email = ?', email)) throw new HttpError(409, 'conflict', 'Un compte existe déjà avec cette adresse');
    const role: ServerRole = input.role === 'admin' ? 'admin' : 'member';
    const count = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!.n;
    const color = USER_COLORS[count % USER_COLORS.length]!;
    const { lastId } = this.db.run(
      'INSERT INTO users (email, name, password_hash, role, color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      email,
      cleanName(input.name, email.split('@')[0]!),
      await hashPassword(input.password as string),
      role,
      color,
      nowIso(),
    );
    this.audit.log(actor, 'user.create', email, `rôle ${role}`);
    return this.get(lastId);
  }

  async update(id: number, patch: { email?: unknown; name?: unknown; role?: unknown; disabled?: unknown; password?: unknown; color?: unknown }, actor: Actor): Promise<ServerUser> {
    const before = this.get(id);
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (patch.email !== undefined) {
      const email = cleanEmail(patch.email);
      if (email !== before.email && this.db.get('SELECT 1 FROM users WHERE email = ? AND id <> ?', email, id)) throw new HttpError(409, 'conflict', 'Un compte existe déjà avec cette adresse');
      sets.push('email = ?');
      params.push(email);
    }
    if (patch.name !== undefined) {
      sets.push('name = ?');
      params.push(cleanName(patch.name, before.name));
    }
    if (typeof patch.color === 'string' && /^#[0-9a-f]{6}$/i.test(patch.color)) {
      sets.push('color = ?');
      params.push(patch.color);
    }
    const demoting = (patch.role !== undefined && patch.role !== 'admin' && before.role === 'admin') || (patch.disabled === true && before.role === 'admin');
    if (demoting && this.adminCount() <= 1) throw badRequest('Il doit rester au moins un administrateur actif');
    if (patch.role !== undefined) {
      sets.push('role = ?');
      params.push(patch.role === 'admin' ? 'admin' : 'member');
    }
    if (patch.disabled !== undefined) {
      sets.push('disabled = ?');
      params.push(patch.disabled ? 1 : 0);
    }
    if (patch.password !== undefined) {
      const problem = passwordProblem(patch.password);
      if (problem) throw badRequest(problem);
      sets.push('password_hash = ?');
      params.push(await hashPassword(patch.password as string));
    }
    if (sets.length) this.db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    const after = this.get(id);
    // Mot de passe changé ou compte désactivé : les sessions ouvertes sont fermées.
    if (patch.password !== undefined || after.disabled) this.revokeSessions(id);
    const changes = [
      patch.email !== undefined && after.email !== before.email ? `e-mail ${after.email}` : '',
      patch.role !== undefined && after.role !== before.role ? `rôle ${after.role}` : '',
      patch.disabled !== undefined && after.disabled !== before.disabled ? (after.disabled ? 'désactivé' : 'réactivé') : '',
      patch.password !== undefined ? 'mot de passe changé' : '',
    ].filter(Boolean);
    this.audit.log(actor, 'user.update', after.email, changes.join(', '));
    this.onChanged(id);
    return after;
  }

  delete(id: number, actor: Actor): void {
    const user = this.get(id);
    if (actor.id === id) throw badRequest('Vous ne pouvez pas supprimer votre propre compte');
    if (user.role === 'admin' && !user.disabled && this.adminCount() <= 1) throw badRequest('Il doit rester au moins un administrateur actif');
    this.db.run('DELETE FROM users WHERE id = ?', id);
    this.audit.log(actor, 'user.delete', user.email);
    this.onChanged(id);
  }

  private adminCount(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0")!.n;
  }

  /** Connexion : 5 échecs par adresse et par IP bloquent 1 minute (puis doublent jusqu'à 15 minutes). */
  async login(emailInput: unknown, password: unknown, ip: string, kind: 'web' | 'client', client?: ClientIdentity | null): Promise<LoginResult> {
    const email = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
    const key = `${ip}|${email}`;
    const f = this.failures.get(key);
    if (f && f.until > Date.now()) throw new HttpError(429, 'rate_limited', `Trop de tentatives : réessayez dans ${Math.ceil((f.until - Date.now()) / 1000)} s`);
    const row = email ? this.db.get<UserRow>('SELECT * FROM users WHERE email = ?', email) : undefined;
    // Vérification toujours effectuée (temps constant entre compte existant ou non).
    const ok = await verifyPassword(typeof password === 'string' ? password : '', row?.password_hash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AA==');
    if (!row || !ok || row.disabled) {
      const count = (f?.count ?? 0) + 1;
      const until = count >= 5 ? Date.now() + Math.min(15 * 60_000, 60_000 * 2 ** (count - 5)) : 0;
      this.failures.set(key, { count, until });
      if (this.failures.size > 10_000) this.failures.clear();
      this.audit.log({ id: row?.id ?? null, name: row?.name ?? null }, 'auth.failed', email.slice(0, 200), `IP ${ip}${row?.disabled ? ', compte désactivé' : ''}`);
      throw new HttpError(401, 'unauthorized', row?.disabled && ok ? 'Ce compte est désactivé' : 'Adresse ou mot de passe incorrect');
    }
    this.failures.delete(key);
    const token = newToken();
    const at = nowIso();
    const expiresAt = new Date(Date.now() + TTL_DAYS[kind] * 86_400_000).toISOString();
    this.db.run(
      'INSERT INTO sessions (user_id, token_hash, kind, app, version, platform, protocol, ip, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id,
      hashToken(token),
      kind,
      client?.app ?? (kind === 'web' ? 'web' : ''),
      client?.version ?? '',
      client?.platform ?? '',
      client?.protocol ?? 0,
      ip,
      at,
      at,
      expiresAt,
    );
    this.db.run('UPDATE users SET last_login_at = ?, last_seen_at = ? WHERE id = ?', at, at, row.id);
    this.db.run('INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, ?)', row.id, at.slice(0, 10));
    this.audit.log({ id: row.id, name: row.name }, 'auth.login', row.email, `${kind === 'web' ? 'administration web' : `${client?.app ?? 'poste'} ${client?.version ?? ''}`.trim()}, IP ${ip}`);
    // Sessions expirées : nettoyées à chaque connexion.
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', at);
    return { token, expiresAt, user: mapUser({ ...row, last_login_at: at, last_seen_at: at }) };
  }

  /** Session d'un jeton : expiration glissante, utilisateur actif. */
  authenticate(token: string | null | undefined): AuthSession | null {
    if (!token || token.length > 200) return null;
    const s = this.db.get<SessionRow>('SELECT id, user_id, kind, active_space_id, last_seen_at, expires_at FROM sessions WHERE token_hash = ?', hashToken(token));
    if (!s) return null;
    const nowMs = Date.now();
    if (Date.parse(s.expires_at) < nowMs) {
      this.db.run('DELETE FROM sessions WHERE id = ?', s.id);
      return null;
    }
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', s.user_id);
    if (!row || row.disabled) return null;
    const kind = s.kind === 'web' ? 'web' : 'client';
    if (nowMs - Date.parse(s.last_seen_at) > 60_000) {
      const at = new Date(nowMs).toISOString();
      this.db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', at, new Date(nowMs + TTL_DAYS[kind] * 86_400_000).toISOString(), s.id);
      this.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', at, row.id);
      this.db.run('INSERT OR IGNORE INTO activity (user_id, day) VALUES (?, ?)', row.id, at.slice(0, 10));
    }
    return { sessionId: s.id, user: mapUser(row), kind, activeSpaceId: s.active_space_id };
  }

  async checkPassword(userId: number, password: unknown): Promise<boolean> {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    return !!row && typeof password === 'string' && (await verifyPassword(password, row.password_hash));
  }

  logout(token: string): void {
    this.db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
  }

  revokeSessions(userId: number): void {
    this.db.run('DELETE FROM sessions WHERE user_id = ?', userId);
  }

  /** Poste connecté : application, version, plateforme et protocole (tableau de bord, compatibilité). */
  setClient(sessionId: number, client: ClientIdentity, ip: string): void {
    const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    this.db.run(
      'UPDATE sessions SET app = ?, version = ?, platform = ?, protocol = ?, ip = ?, last_seen_at = ? WHERE id = ?',
      clean(client.app, 20),
      clean(client.version, 40),
      clean(client.platform, 40),
      Number.isInteger(client.protocol) ? client.protocol : 0,
      ip,
      nowIso(),
      sessionId,
    );
  }

  setActiveSpace(sessionId: number, spaceId: number | null): void {
    this.db.run('UPDATE sessions SET active_space_id = ? WHERE id = ?', spaceId, sessionId);
  }

  /** Ligne de commande (serveur arrêté ou non) : nouveau mot de passe, sessions fermées. */
  async resetPassword(email: string, password: string): Promise<ServerUser> {
    const row = this.db.get<UserRow>('SELECT * FROM users WHERE email = ?', email.trim().toLowerCase());
    if (!row) throw notFound(`Aucun compte pour ${email}`);
    return this.update(row.id, { password, disabled: false }, { id: null, name: 'Ligne de commande' });
  }

  requireAdmin(user: ServerUser): void {
    if (user.role !== 'admin') throw forbidden('Réservé aux administrateurs');
  }
}
