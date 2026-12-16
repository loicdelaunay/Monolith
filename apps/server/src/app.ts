import {
  APP_VERSION,
  SERVER_PROTOCOL,
  SERVER_PROTOCOL_MIN,
  type ClientConfig,
  type ClientIdentity,
  type ClientWsMessage,
  type CollabCreateInput,
  type CollabPublish,
  type KbRootId,
  type ServerInfo,
  type ServerMemoryInput,
  type SharedProviderInput,
  type ServiceAction,
  type ServiceScope,
  type SpaceRole,
} from '@monolith/contracts';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Db } from './db.ts';
import { SecretBox } from './crypto.ts';
import { previewFileOptions, tlsEnabled, tlsProblem, saveFileOptions, type FileOptions, type ServerOptions } from './config.ts';
import { HANDLED, HttpError, Router, badRequest, clientIp, forbidden, intParam, isLoopbackIp, parseCookies, readBody, readJson, sendError, sendJson, type RequestContext } from './http.ts';
import { Accounts, actorOf, type AuthSession } from './services/accounts.ts';
import { Audit, SYSTEM } from './services/audit.ts';
import { Spaces } from './services/spaces.ts';
import { SharedProviders } from './services/providers.ts';
import { Knowledge } from './services/knowledge.ts';
import { ServerMemories } from './services/memory.ts';
import { Collab } from './services/collab.ts';
import { Usage } from './services/usage.ts';
import { Updates } from './services/updates.ts';
import { Realtime } from './realtime.ts';
import type { WebAssets } from './web.ts';
import { isSupervised, type ServiceManager } from './services/service.ts';

interface Ctx extends RequestContext {
  auth: AuthSession | null;
  token: string | null;
  /** Jeton lu dans le cookie de l'administration web (protection CSRF requise pour les modifications). */
  fromCookie: boolean;
}

export interface AppOptions {
  options: ServerOptions;
  web?: WebAssets | null;
  log?: (line: string) => void;
  /** Redémarrage demandé (mise à jour installée, réglages d'écoute) : fourni par le point d'entrée. */
  restart?: (reason: string) => Promise<void>;
  /** Installation en service depuis l'administration. */
  service?: ServiceManager | null;
  /** Bascule vers le service : ce serveur libère le port, puis `start` démarre le service (sinon il se relance). */
  takeOver?: (start: () => Promise<boolean>) => Promise<void>;
  /** Enregistre les réglages d'écoute en vigueur dans server.json (repris par le service). */
  persistOptions?: () => void;
}

const COOKIE = 'mh_session';

export class ServerApp {
  readonly db: Db;
  readonly audit: Audit;
  readonly accounts: Accounts;
  readonly spaces: Spaces;
  readonly providers: SharedProviders;
  readonly knowledge: Knowledge;
  readonly memories: ServerMemories;
  readonly collab: Collab;
  readonly usage: Usage;
  readonly updates: Updates;
  readonly realtime: Realtime;
  readonly server: Server;
  private readonly router = new Router<Ctx>();
  private readonly log: (line: string) => void;
  /** Réglages d'écoute modifiés depuis le démarrage : redémarrage nécessaire. */
  private restartRequired = false;

  constructor(private readonly o: AppOptions) {
    const opts = o.options;
    this.log = o.log ?? ((l) => console.log(l));
    // HTTPS inutilisable : message clair avant toute ouverture (et non une erreur système brute).
    const tls = tlsEnabled(opts) ? tlsProblem(opts) : null;
    if (tls) throw new Error(tls);
    this.db = Db.open(join(opts.dataDir, 'server.sqlite'));
    const box = new SecretBox(join(opts.dataDir, 'secret.key'));
    this.audit = new Audit(this.db);
    this.realtime = new Realtime({
      authenticate: (token) => this.accounts.authenticate(token),
      hello: (session, client, spaceId, ip) => this.hello(session, client, spaceId, ip),
      message: (session, msg) => this.wsMessage(session, msg),
      presence: (userId) => this.collab.presenceChanged(userId),
      info: () => this.info(),
      ip: (req) => clientIp(req, opts.behindProxy),
    });
    const configChanged = (ids: number[]) => {
      for (const id of ids) this.realtime.refresh(id);
      this.realtime.toUsers(ids, { type: 'config.changed' });
    };
    this.accounts = new Accounts(this.db, this.audit, (id) => {
      this.realtime.refresh(id);
      this.realtime.toUsers([id], { type: 'config.changed' });
    });
    this.spaces = new Spaces(this.db, this.audit, configChanged);
    this.providers = new SharedProviders(this.db, box, this.audit, () => this.realtime.toAll({ type: 'config.changed' }));
    this.knowledge = new Knowledge(join(opts.dataDir, 'knowledge'));
    this.memories = new ServerMemories(this.db, this.spaces, (spaceId) => this.realtime.toUsers(this.spaces.memberIds(spaceId), { type: 'memory.changed', spaceId }));
    this.collab = new Collab(this.db, this.spaces, this.realtime);
    this.usage = new Usage(this.db);
    this.updates = new Updates({
      mode: () => this.o.options.updateMode,
      feed: () => this.o.options.updateFeed,
      dataDir: opts.dataDir,
      restart: (reason) => this.restart(reason),
      log: this.log,
    });
    this.routes();
    const handler = (req: IncomingMessage, res: ServerResponse) => void this.handle(req, res);
    this.server = tlsEnabled(opts)
      ? createHttps(
          opts.tlsPfx ? { pfx: readFileSync(opts.tlsPfx), passphrase: opts.tlsPassphrase || undefined } : { cert: readFileSync(opts.tlsCert), key: readFileSync(opts.tlsKey), passphrase: opts.tlsPassphrase || undefined },
          handler,
        )
      : createHttp(handler);
    this.server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url ?? '/', 'http://x').pathname === '/ws') this.realtime.upgrade(req, socket, head);
      else socket.destroy();
    });
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 30_000;
  }

  info(): ServerInfo {
    return { name: this.o.options.name, version: APP_VERSION, protocol: SERVER_PROTOCOL, protocolMin: SERVER_PROTOCOL_MIN, setupRequired: this.accounts.setupRequired(), latestVersion: this.updates.latestVersion() };
  }

  listen(): Promise<{ url: string; port: number }> {
    const { host, port } = this.o.options;
    return new Promise((resolve, reject) => {
      const onError = (e: Error) => reject(e);
      this.server.once('error', onError);
      this.server.listen(port, host, () => {
        this.server.off('error', onError);
        const addr = this.server.address();
        const actual = typeof addr === 'object' && addr ? addr.port : port;
        const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host.includes(':') ? `[${host}]` : host;
        resolve({ url: `${tlsEnabled(this.o.options) ? 'https' : 'http'}://${shown}:${actual}`, port: actual });
      });
    });
  }

  async close(): Promise<void> {
    this.updates.stop();
    this.realtime.close();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
    });
    this.db.close();
  }

  private async restart(reason: string): Promise<void> {
    this.realtime.toAll({ type: 'restarting', reason });
    this.audit.log(SYSTEM, 'server.restart', '', reason);
    if (this.o.restart) await this.o.restart(reason);
  }

  // ---- Temps réel ----

  private hello(session: AuthSession, client: ClientIdentity, spaceId: number | null, ip: string): void {
    if (client && typeof client === 'object') this.accounts.setClient(session.sessionId, client, ip);
    const active = this.spaces.resolveActive(session.user.id, spaceId);
    this.accounts.setActiveSpace(session.sessionId, active);
    session.activeSpaceId = active;
  }

  private wsMessage(session: AuthSession, msg: ClientWsMessage): void {
    switch (msg.type) {
      case 'space': {
        const active = this.spaces.resolveActive(session.user.id, msg.spaceId);
        this.accounts.setActiveSpace(session.sessionId, active);
        session.activeSpaceId = active;
        return;
      }
      case 'collab.publish':
        this.collab.publish(msg.id, session.user, msg.message);
        return;
      case 'collab.delta':
        this.collab.delta(msg.id, session.user, msg.ownerMessageId, msg.deltas);
        return;
      default:
        return;
    }
  }

  // ---- HTTP ----

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ip = clientIp(req, this.o.options.behindProxy);
    try {
      if (!url.pathname.startsWith('/api/')) return this.serveWeb(url.pathname, req, res);
      const m = this.router.match(req.method ?? 'GET', url.pathname);
      if (m === null) throw new HttpError(404, 'not_found', 'Route inconnue');
      if (m === 'method') throw new HttpError(405, 'method_not_allowed', 'Méthode non permise');
      const { token, fromCookie } = this.tokenOf(req);
      const auth = token ? this.accounts.authenticate(token) : null;
      const ctx: Ctx = { req, res, url, params: m.params, ip, auth, token, fromCookie };
      // Administration web (cookie) : les modifications exigent l'en-tête X-Monolith (pas d'envoi depuis un autre site).
      if (fromCookie && auth && req.method !== 'GET' && req.headers['x-monolith'] !== '1') throw forbidden('En-tête X-Monolith manquant');
      const out = await m.handler(ctx);
      if (out === HANDLED) return;
      sendJson(res, out === undefined ? 204 : 200, out);
    } catch (e) {
      if (!(e instanceof HttpError)) this.log(`Erreur ${req.method} ${url.pathname} : ${(e as Error).stack ?? String(e)}`);
      if (res.headersSent) res.end();
      else sendError(res, e);
    }
  }

  private tokenOf(req: IncomingMessage): { token: string | null; fromCookie: boolean } {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return { token: auth.slice(7).trim(), fromCookie: false };
    const apiKey = req.headers['x-api-key'] ?? req.headers['x-goog-api-key'];
    if (typeof apiKey === 'string' && apiKey) return { token: apiKey.trim(), fromCookie: false };
    const cookie = parseCookies(req.headers.cookie)[COOKIE];
    return cookie ? { token: cookie, fromCookie: true } : { token: null, fromCookie: false };
  }

  private user(ctx: Ctx): AuthSession {
    if (!ctx.auth) throw new HttpError(401, 'unauthorized', 'Connexion requise');
    return ctx.auth;
  }

  private admin(ctx: Ctx): AuthSession {
    const a = this.user(ctx);
    this.accounts.requireAdmin(a.user);
    return a;
  }

  private cookie(res: ServerResponse, token: string | null, expiresAt?: string): void {
    const secure = tlsEnabled(this.o.options) || this.o.options.behindProxy ? '; Secure' : '';
    const value = token ? `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}; Expires=${new Date(expiresAt!).toUTCString()}` : `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=0`;
    res.setHeader('set-cookie', value);
  }

  private spaceParam(ctx: Ctx, name = 'space'): number | null {
    const raw = ctx.url.searchParams.get(name);
    return raw ? intParam(raw, 'Espace') : null;
  }

  /** Racines de base de connaissance lisibles : globale, et l'espace demandé si l'utilisateur en est membre. */
  private kbRoots(a: AuthSession, spaceId: number | null): { id: KbRootId; label: string }[] {
    const roots: { id: KbRootId; label: string }[] = [{ id: 'global', label: 'Base commune' }];
    if (spaceId) {
      this.spaces.requireMember(spaceId, a.user);
      roots.push({ id: `space:${spaceId}`, label: this.spaces.get(spaceId).name });
    }
    return roots;
  }

  private canReadRoot(a: AuthSession, root: KbRootId): boolean {
    if (root === 'global' || a.user.role === 'admin') return true;
    const id = Number(root.slice(6));
    return !!this.spaces.roleOf(id, a.user.id);
  }

  private requireManageRoot(a: AuthSession, root: KbRootId): void {
    if (root === 'global') this.accounts.requireAdmin(a.user);
    else this.spaces.requireManage(Number(root.slice(6)), a.user);
  }

  clientConfig(a: AuthSession, wanted: number | null): ClientConfig {
    const active = this.spaces.resolveActive(a.user.id, wanted ?? a.activeSpaceId);
    if (active !== a.activeSpaceId) {
      this.accounts.setActiveSpace(a.sessionId, active);
      a.activeSpaceId = active;
    }
    const policy = this.spaces.effective(a.user.id, active);
    return {
      server: this.info(),
      user: a.user,
      spaces: this.spaces.listFor(a.user.id),
      activeSpaceId: active,
      policy,
      providers: this.providers.forPolicy(policy),
      announcement: this.db.setting('announcement'),
    };
  }

  private routes(): void {
    const r = this.router;

    r.add('GET', '/api/server/info', () => this.info());

    r.add('GET', '/api/setup', (ctx) => ({ required: this.accounts.setupRequired(), local: isLoopbackIp(ctx.ip) && ctx.req.headers['x-forwarded-for'] === undefined && ctx.req.headers.forwarded === undefined }));
    r.add('POST', '/api/setup', async (ctx) => {
      if (!this.accounts.setupRequired()) throw forbidden('Le serveur est déjà initialisé');
      const body = await readJson<{ email?: string; name?: string; password?: string; setupToken?: string }>(ctx.req);
      // Sans code : seulement depuis le serveur lui-même (pas une requête relayée par un proxy local).
      if (!isLoopbackIp(ctx.ip) || ctx.req.headers['x-forwarded-for'] !== undefined || ctx.req.headers.forwarded !== undefined) {
        const expected = this.db.setting('setup_token');
        if (!expected || body.setupToken?.trim() !== expected) throw forbidden('Code d’initialisation requis (affiché dans la console du serveur et dans setup-token.txt)');
      }
      await this.accounts.create({ email: body.email, name: body.name, password: body.password, role: 'admin' }, { id: null, name: 'Initialisation' });
      this.db.setSetting('setup_token', null);
      const result = await this.accounts.login(body.email, body.password, ctx.ip, 'web', { app: 'web', version: APP_VERSION, platform: '', protocol: SERVER_PROTOCOL });
      this.cookie(ctx.res, result.token, result.expiresAt);
      return { user: result.user };
    });

    r.add('POST', '/api/auth/login', async (ctx) => {
      const body = await readJson<{ email?: string; password?: string; client?: ClientIdentity; web?: boolean }>(ctx.req);
      if (body.web) {
        const result = await this.accounts.login(body.email, body.password, ctx.ip, 'web', { app: 'web', version: APP_VERSION, platform: '', protocol: SERVER_PROTOCOL });
        this.cookie(ctx.res, result.token, result.expiresAt);
        return { user: result.user };
      }
      return this.accounts.login(body.email, body.password, ctx.ip, 'client', body.client ?? null);
    });
    r.add('POST', '/api/auth/logout', (ctx) => {
      if (ctx.token) this.accounts.logout(ctx.token);
      if (ctx.fromCookie) this.cookie(ctx.res, null);
      return undefined;
    });

    r.add('GET', '/api/me', (ctx) => {
      const a = this.user(ctx);
      return { user: a.user, spaces: this.spaces.listFor(a.user.id), managedSpaces: this.spaces.listManaged(a.user), server: this.info() };
    });
    r.add('PATCH', '/api/me', async (ctx) => {
      const a = this.user(ctx);
      const body = await readJson<{ name?: string; password?: string; currentPassword?: string }>(ctx.req);
      if (body.password !== undefined && !(await this.accounts.checkPassword(a.user.id, body.currentPassword))) throw badRequest('Mot de passe actuel incorrect');
      const user = await this.accounts.update(a.user.id, { name: body.name, password: body.password }, actorOf(a.user));
      return { user };
    });

    // ---- Postes ----

    r.add('GET', '/api/client/config', (ctx) => this.clientConfig(this.user(ctx), this.spaceParam(ctx)));
    r.add('POST', '/api/client/usage', async (ctx) => {
      const a = this.user(ctx);
      const body = await readJson<{ events?: unknown }>(ctx.req, 8 * 1024 * 1024);
      return { added: this.usage.recordClient(a.user.id, body.events) };
    });
    r.add('GET', '/api/spaces/:id/people', (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.requireMember(id, a.user);
      return this.spaces.members(id).map((m) => ({ userId: m.userId, name: m.name, color: m.color, online: this.realtime.isOnline(m.userId) }));
    });

    // Base de connaissance (lecture).
    r.add('GET', '/api/kb/tree', async (ctx) => {
      const a = this.user(ctx);
      return Promise.all(this.kbRoots(a, this.spaceParam(ctx)).map((root) => this.knowledge.tree(root.id, root.label)));
    });
    r.add('GET', '/api/kb/file', (ctx) => {
      const a = this.user(ctx);
      const root = Knowledge.parseRoot(ctx.url.searchParams.get('root'));
      if (!this.canReadRoot(a, root)) throw forbidden('Base de connaissance d’un espace dont vous n’êtes pas membre');
      this.knowledge.send(root, ctx.url.searchParams.get('path') ?? '', ctx.res, ctx.url.searchParams.get('download') === '1');
      return HANDLED;
    });
    r.add('GET', '/api/kb/search', async (ctx) => {
      const a = this.user(ctx);
      const q = ctx.url.searchParams.get('q') ?? '';
      return this.knowledge.search(this.kbRoots(a, this.spaceParam(ctx)), q.slice(0, 300));
    });

    // Mémoire serveur.
    r.add('GET', '/api/memories', (ctx) => {
      const a = this.user(ctx);
      const space = this.spaceParam(ctx);
      if (!space) throw badRequest('Espace requis');
      this.spaces.requireMember(space, a.user);
      return this.memories.list(space, ctx.url.searchParams.get('q') ?? undefined);
    });
    r.add('POST', '/api/memories', async (ctx) => this.memories.create(await readJson<ServerMemoryInput>(ctx.req), this.user(ctx).user));
    r.add('PATCH', '/api/memories/:id', async (ctx) => this.memories.update(intParam(ctx.params.id, 'Mémoire'), await readJson<Partial<ServerMemoryInput>>(ctx.req), this.user(ctx).user));
    r.add('DELETE', '/api/memories/:id', (ctx) => {
      this.memories.delete(intParam(ctx.params.id, 'Mémoire'), this.user(ctx).user);
      return undefined;
    });

    // Conversations à plusieurs.
    r.add('GET', '/api/collab', (ctx) => this.collab.list(this.user(ctx).user.id));
    r.add('POST', '/api/collab', async (ctx) => this.collab.create(await readJson<CollabCreateInput>(ctx.req), this.user(ctx).user));
    r.add('GET', '/api/collab/:id', (ctx) => {
      const a = this.user(ctx);
      const since = Number(ctx.url.searchParams.get('since') ?? 0) || 0;
      return { conversation: this.collab.get(ctx.params.id!, a.user), messages: this.collab.messages(ctx.params.id!, a.user, since) };
    });
    r.add('PATCH', '/api/collab/:id', async (ctx) => this.collab.update(ctx.params.id!, await readJson(ctx.req), this.user(ctx).user));
    r.add('DELETE', '/api/collab/:id', (ctx) => {
      this.collab.delete(ctx.params.id!, this.user(ctx).user);
      return undefined;
    });
    r.add('POST', '/api/collab/:id/messages', async (ctx) => this.collab.post(ctx.params.id!, this.user(ctx).user, (await readJson<{ text?: unknown }>(ctx.req)).text));
    r.add('POST', '/api/collab/:id/publish', async (ctx) => this.collab.publish(ctx.params.id!, this.user(ctx).user, await readJson<CollabPublish>(ctx.req, 8 * 1024 * 1024)));

    // Relais des fournisseurs partagés.
    r.add('*', '/api/relay/:id/*', async (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Fournisseur');
      const space = this.spaces.resolveActive(a.user.id, a.activeSpaceId);
      const policy = this.spaces.effective(a.user.id, space);
      const result = await this.providers.relay(id, ctx.params.rest ?? '', ctx.req, ctx.res, ctx.url.search, policy);
      if (ctx.req.method !== 'GET' && result.model) this.usage.recordRelay(a.user.id, space, id, this.providers.get(id).kind, result.model, result.usage, result.status);
      return HANDLED;
    });

    // ---- Administration ----

    r.add('GET', '/api/admin/users', (ctx) => {
      this.admin(ctx);
      return this.accounts.list();
    });
    r.add('GET', '/api/admin/users/lookup', (ctx) => {
      const a = this.user(ctx);
      if (a.user.role !== 'admin' && !this.spaces.listManaged(a.user).length) throw forbidden();
      return this.accounts.list().filter((u) => !u.disabled).map((u) => ({ id: u.id, name: u.name, email: u.email, color: u.color }));
    });
    r.add('POST', '/api/admin/users', async (ctx) => {
      const a = this.admin(ctx);
      const body = await readJson<{ email?: string; name?: string; password?: string; role?: string; spaceIds?: number[] }>(ctx.req);
      const user = await this.accounts.create({ email: body.email, name: body.name, password: body.password, role: body.role }, actorOf(a.user));
      for (const sid of Array.isArray(body.spaceIds) ? body.spaceIds : []) this.spaces.setMember(Number(sid), user.id, 'member', a.user);
      return user;
    });
    r.add('PATCH', '/api/admin/users/:id', async (ctx) => {
      const a = this.admin(ctx);
      const id = intParam(ctx.params.id, 'Utilisateur');
      const user = await this.accounts.update(id, await readJson(ctx.req), actorOf(a.user));
      if (user.disabled) this.realtime.dropUser(id);
      return user;
    });
    r.add('DELETE', '/api/admin/users/:id', (ctx) => {
      const a = this.admin(ctx);
      const id = intParam(ctx.params.id, 'Utilisateur');
      this.accounts.delete(id, actorOf(a.user));
      this.realtime.dropUser(id);
      return undefined;
    });
    r.add('GET', '/api/admin/users/:id/policy', (ctx) => {
      this.admin(ctx);
      return this.spaces.userPolicy(intParam(ctx.params.id, 'Utilisateur'));
    });
    r.add('PUT', '/api/admin/users/:id/policy', async (ctx) => {
      const a = this.admin(ctx);
      return this.spaces.setUserPolicy(intParam(ctx.params.id, 'Utilisateur'), await readJson(ctx.req), actorOf(a.user));
    });
    r.add('GET', '/api/admin/users/:id/spaces', (ctx) => {
      this.admin(ctx);
      return this.spaces.listFor(intParam(ctx.params.id, 'Utilisateur'));
    });

    r.add('GET', '/api/admin/spaces', (ctx) => this.spaces.listManaged(this.user(ctx).user));
    r.add('POST', '/api/admin/spaces', async (ctx) => {
      const a = this.admin(ctx);
      return this.spaces.create(await readJson(ctx.req), actorOf(a.user));
    });
    r.add('PATCH', '/api/admin/spaces/:id', async (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.requireManage(id, a.user);
      return this.spaces.update(id, await readJson(ctx.req), actorOf(a.user));
    });
    r.add('DELETE', '/api/admin/spaces/:id', (ctx) => {
      const a = this.admin(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.delete(id, actorOf(a.user));
      this.knowledge.dropSpace(id);
      return undefined;
    });
    r.add('GET', '/api/admin/spaces/:id/members', (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.requireManage(id, a.user);
      return this.spaces.members(id);
    });
    r.add('PUT', '/api/admin/spaces/:id/members/:userId', async (ctx) => {
      const a = this.user(ctx);
      const body = await readJson<{ role?: SpaceRole }>(ctx.req);
      return this.spaces.setMember(intParam(ctx.params.id, 'Espace'), intParam(ctx.params.userId, 'Utilisateur'), body.role === 'manager' ? 'manager' : 'member', a.user);
    });
    r.add('DELETE', '/api/admin/spaces/:id/members/:userId', (ctx) => this.spaces.removeMember(intParam(ctx.params.id, 'Espace'), intParam(ctx.params.userId, 'Utilisateur'), this.user(ctx).user));
    r.add('GET', '/api/admin/spaces/:id/policy', (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.requireManage(id, a.user);
      return this.spaces.policy(id);
    });
    r.add('PUT', '/api/admin/spaces/:id/policy', async (ctx) => this.spaces.setPolicy(intParam(ctx.params.id, 'Espace'), await readJson(ctx.req), this.user(ctx).user));
    r.add('GET', '/api/admin/spaces/:id/memories', (ctx) => {
      const a = this.user(ctx);
      const id = intParam(ctx.params.id, 'Espace');
      this.spaces.requireManage(id, a.user);
      return this.memories.list(id, ctx.url.searchParams.get('q') ?? undefined);
    });

    r.add('GET', '/api/admin/providers', (ctx) => {
      this.admin(ctx);
      return this.providers.list();
    });
    /** Fournisseurs et modèles (sans clé) pour l'éditeur de politique des responsables d'espace. */
    r.add('GET', '/api/admin/models', (ctx) => {
      const a = this.user(ctx);
      if (a.user.role !== 'admin' && !this.spaces.listManaged(a.user).length) throw forbidden();
      return this.providers.list().map((p) => ({ id: p.id, name: p.name, kind: p.kind, preset: p.preset, enabled: p.enabled, models: p.models.map((m) => ({ id: m.id, label: m.label })) }));
    });
    r.add('POST', '/api/admin/providers', async (ctx) => {
      const a = this.admin(ctx);
      return this.providers.create(await readJson<SharedProviderInput>(ctx.req), actorOf(a.user));
    });
    r.add('PATCH', '/api/admin/providers/:id', async (ctx) => {
      const a = this.admin(ctx);
      return this.providers.update(intParam(ctx.params.id, 'Fournisseur'), await readJson<Partial<SharedProviderInput>>(ctx.req), actorOf(a.user));
    });
    r.add('DELETE', '/api/admin/providers/:id', (ctx) => {
      const a = this.admin(ctx);
      this.providers.delete(intParam(ctx.params.id, 'Fournisseur'), actorOf(a.user));
      return undefined;
    });
    r.add('POST', '/api/admin/providers/:id/catalog', async (ctx) => {
      this.admin(ctx);
      return this.providers.catalog(intParam(ctx.params.id, 'Fournisseur'));
    });

    // Base de connaissance (gestion) : globale par les administrateurs, d'un espace par ses responsables.
    r.add('GET', '/api/admin/kb/tree', async (ctx) => {
      const a = this.user(ctx);
      const root = Knowledge.parseRoot(ctx.url.searchParams.get('root'));
      this.requireManageRoot(a, root);
      return this.knowledge.tree(root, root === 'global' ? 'Base commune' : this.spaces.get(Number(root.slice(6))).name);
    });
    r.add('PUT', '/api/admin/kb/file', async (ctx) => {
      const a = this.user(ctx);
      const root = Knowledge.parseRoot(ctx.url.searchParams.get('root'));
      this.requireManageRoot(a, root);
      const path = Knowledge.cleanPath(ctx.url.searchParams.get('path'));
      this.knowledge.write(root, path, await readBody(ctx.req, 200 * 1024 * 1024));
      this.audit.log(actorOf(a.user), 'kb.write', `${root}/${path}`);
      this.kbChanged(root);
      return undefined;
    });
    r.add('POST', '/api/admin/kb/mkdir', async (ctx) => {
      const a = this.user(ctx);
      const body = await readJson<{ root?: string; path?: string }>(ctx.req);
      const root = Knowledge.parseRoot(body.root);
      this.requireManageRoot(a, root);
      this.knowledge.mkdir(root, body.path ?? '');
      this.kbChanged(root);
      return undefined;
    });
    r.add('POST', '/api/admin/kb/move', async (ctx) => {
      const a = this.user(ctx);
      const body = await readJson<{ root?: string; from?: string; to?: string }>(ctx.req);
      const root = Knowledge.parseRoot(body.root);
      this.requireManageRoot(a, root);
      this.knowledge.move(root, body.from ?? '', body.to ?? '');
      this.audit.log(actorOf(a.user), 'kb.move', `${root}/${body.from}`, `→ ${body.to}`);
      this.kbChanged(root);
      return undefined;
    });
    r.add('DELETE', '/api/admin/kb', (ctx) => {
      const a = this.user(ctx);
      const root = Knowledge.parseRoot(ctx.url.searchParams.get('root'));
      this.requireManageRoot(a, root);
      const path = ctx.url.searchParams.get('path') ?? '';
      this.knowledge.remove(root, path);
      this.audit.log(actorOf(a.user), 'kb.delete', `${root}/${path}`);
      this.kbChanged(root);
      return undefined;
    });

    r.add('GET', '/api/admin/collab', (ctx) => {
      this.admin(ctx);
      return this.collab.listAll();
    });

    r.add('GET', '/api/admin/analytics', async (ctx) => {
      this.admin(ctx);
      return this.usage.analytics(Number(ctx.url.searchParams.get('days') ?? 30), {
        onlineUsers: this.realtime.onlineUsers(),
        isOnline: (sid) => this.realtime.isSessionOnline(sid),
        collab: this.collab.counts(),
        memories: this.memories.count(),
        kb: await this.knowledge.stats(),
      });
    });
    r.add('GET', '/api/admin/audit', (ctx) => {
      this.admin(ctx);
      const before = Number(ctx.url.searchParams.get('before') ?? 0) || undefined;
      return this.audit.list(200, before);
    });

    r.add('GET', '/api/admin/settings', (ctx) => {
      this.admin(ctx);
      const { dataDir, tlsPassphrase, ...rest } = this.o.options;
      return { ...rest, hasTlsPassphrase: !!tlsPassphrase, dataDir, announcement: this.db.setting('announcement') ?? '', restartRequired: this.restartRequired };
    });
    r.add('PUT', '/api/admin/settings', async (ctx) => {
      const a = this.admin(ctx);
      const body = await readJson<Partial<FileOptions> & { announcement?: string }>(ctx.req);
      if (body.announcement !== undefined) {
        const text = String(body.announcement).trim().slice(0, 2000);
        this.db.setSetting('announcement', text || null);
        this.realtime.toAll({ type: 'announcement', text: text || null });
      }
      const patch: Partial<FileOptions> = {};
      for (const k of ['name', 'host', 'port', 'tlsCert', 'tlsKey', 'tlsPfx', 'tlsPassphrase', 'behindProxy', 'updateMode', 'updateFeed'] as const) {
        if (body[k] !== undefined) (patch as Record<string, unknown>)[k] = body[k];
      }
      if (Object.keys(patch).length) {
        // Certificat vérifié avant d'enregistrer : un réglage HTTPS inutilisable empêcherait le serveur de redémarrer.
        const problem = tlsProblem(previewFileOptions(this.o.options.dataDir, patch));
        if (problem) throw badRequest(problem);
        const saved = saveFileOptions(this.o.options.dataDir, patch);
        const listenChanged = saved.host !== this.o.options.host || saved.port !== this.o.options.port || saved.tlsCert !== this.o.options.tlsCert || saved.tlsKey !== this.o.options.tlsKey || saved.tlsPfx !== this.o.options.tlsPfx || saved.behindProxy !== this.o.options.behindProxy;
        if (listenChanged) this.restartRequired = true;
        // Nom et mode de mise à jour : appliqués tout de suite.
        this.o.options.name = saved.name;
        this.o.options.updateMode = saved.updateMode;
        this.o.options.updateFeed = saved.updateFeed;
        this.updates.start();
        this.audit.log(actorOf(a.user), 'server.settings', '', Object.keys(patch).filter((k) => k !== 'tlsPassphrase').join(', '));
      }
      return { restartRequired: this.restartRequired };
    });

    r.add('GET', '/api/admin/service', async (ctx) => {
      this.admin(ctx);
      if (!this.o.service) throw new HttpError(409, 'unavailable', 'Installation en service indisponible dans ce mode');
      return this.o.service.status();
    });
    r.add('POST', '/api/admin/service', async (ctx) => {
      const a = this.admin(ctx);
      const svc = this.o.service;
      if (!svc) throw new HttpError(409, 'unavailable', 'Installation en service indisponible dans ce mode');
      const body = await readJson<{ action?: string; scope?: string; dryRun?: boolean }>(ctx.req);
      const action = body.action as ServiceAction;
      if (!['install', 'uninstall', 'start', 'stop'].includes(action)) throw badRequest('Action inconnue');
      const scope: ServiceScope = body.scope === 'user' ? 'user' : 'system';
      if (body.dryRun) return { ...(await svc.act(action, scope, true)), handover: false };
      const self = isSupervised();
      this.audit.log(actorOf(a.user), 'server.service', action, scope === 'system' ? 'démarrage de la machine' : 'ouverture de session');
      // Arrêt ou retrait du service qui fait tourner ce serveur : la réponse part avant que le processus s'arrête.
      if (self && (action === 'stop' || action === 'uninstall')) {
        this.realtime.toAll({ type: 'restarting', reason: action === 'stop' ? 'arrêt du service' : 'retrait du service' });
        setTimeout(() => void svc.act(action, scope, false, true).catch((e: Error) => this.log(`Service : ${e.message}`)), 300);
        return { ok: true, dryRun: false, commands: [], output: '', status: await svc.status(), handover: true };
      }
      if (action === 'install') this.o.persistOptions?.();
      // Installer ou démarrer depuis un serveur lancé à la main : le service prend sa place (même port, mêmes données).
      if ((action === 'install' || action === 'start') && !self && this.o.takeOver) {
        const r = action === 'install' ? await svc.act('install', scope) : { ok: true, dryRun: false, commands: [], output: '', status: await svc.status() };
        if (!r.ok) return { ...r, handover: false };
        this.realtime.toAll({ type: 'restarting', reason: 'passage en service' });
        setTimeout(() => void this.o.takeOver!(async () => (await svc.act('start', scope, false, false)).ok), 200);
        return { ...r, handover: true };
      }
      return { ...(await svc.act(action, scope)), handover: false };
    });

    r.add('GET', '/api/admin/update', async (ctx) => {
      this.admin(ctx);
      return this.updates.state();
    });
    r.add('POST', '/api/admin/update/check', async (ctx) => {
      this.admin(ctx);
      return this.updates.check();
    });
    r.add('POST', '/api/admin/update/install', async (ctx) => {
      const a = this.admin(ctx);
      const body = await readJson<{ source?: string }>(ctx.req);
      this.audit.log(actorOf(a.user), 'server.update', body.source === 'local' ? 'fichier .update' : 'version publiée');
      // Réponse envoyée avant le redémarrage.
      setTimeout(() => void (body.source === 'local' ? this.updates.installLocal() : this.updates.installRelease()).catch((e: Error) => this.log(e.message)), 100);
      return { started: true };
    });
    r.add('POST', '/api/admin/restart', (ctx) => {
      const a = this.admin(ctx);
      if (!this.o.restart) throw new HttpError(409, 'unavailable', 'Redémarrage indisponible dans ce mode');
      this.audit.log(actorOf(a.user), 'server.restart.request');
      setTimeout(() => void this.restart('redémarrage demandé par un administrateur'), 100);
      return { started: true };
    });
  }

  private kbChanged(root: KbRootId): void {
    const ids = root === 'global' ? this.accounts.list().map((u) => u.id) : this.spaces.memberIds(Number(root.slice(6)));
    this.realtime.toUsers(ids, { type: 'kb.changed', root });
  }

  private serveWeb(path: string, req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Méthode non permise');
    const web = this.o.web;
    const file = web?.get(path) ?? web?.get('/index.html') ?? null;
    if (!file) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>Monolith Server</title><p>Interface d’administration non construite (npm run build -w @monolith/server).</p>');
      return;
    }
    const isAsset = path.startsWith('/assets/');
    res.writeHead(200, {
      'content-type': file.type,
      'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    res.end(req.method === 'HEAD' ? undefined : file.body);
  }
}
