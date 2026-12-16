import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION, SERVER_PROTOCOL, type ClientConfig, type CollabConversation, type LoginResult, type ServerWsMessage } from '@monolith/contracts';
import { ServerApp } from '../src/app.ts';
import { defaults } from '../src/config.ts';
import { compareVersions } from '../src/services/updates.ts';
import { scanUsage, type RelayUsage } from '../src/services/providers.ts';

let dir: string;
let app: ServerApp;
let base: string;
let upstream: Server;
let upstreamUrl: string;
const upstreamSeen: { auth: string | undefined; body: string }[] = [];

const client = { app: 'desktop' as const, version: '3.0.0-alpha.99', platform: 'win32', protocol: SERVER_PROTOCOL };

async function call<T>(method: string, path: string, opts: { token?: string; body?: unknown; cookie?: string; csrf?: boolean; raw?: Buffer } = {}): Promise<{ status: number; body: T; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf) headers['x-monolith'] = '1';
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* texte */
  }
  return { status: res.status, body: body as T, headers: res.headers };
}

async function login(email: string, password = 'motdepasse1'): Promise<string> {
  const r = await call<LoginResult>('POST', '/api/auth/login', { body: { email, password, client } });
  expect(r.status).toBe(200);
  return r.body.token;
}

function socket(token: string, spaceId: number | null): Promise<{ ws: WebSocket; messages: ServerWsMessage[]; next: (pred: (m: ServerWsMessage) => boolean) => Promise<ServerWsMessage> }> {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  const messages: ServerWsMessage[] = [];
  const waiters: { pred: (m: ServerWsMessage) => boolean; resolve: (m: ServerWsMessage) => void }[] = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as ServerWsMessage;
    messages.push(m);
    for (const w of [...waiters]) if (w.pred(m)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(m);
    }
  });
  const next = (pred: (m: ServerWsMessage) => boolean) =>
    new Promise<ServerWsMessage>((resolve, reject) => {
      const found = messages.find(pred);
      if (found) {
        messages.splice(messages.indexOf(found), 1);
        return resolve(found);
      }
      const t = setTimeout(() => reject(new Error('message WebSocket attendu')), 5000);
      waiters.push({ pred, resolve: (m) => (clearTimeout(t), messages.splice(messages.indexOf(m), 1), resolve(m)) });
    });
  return new Promise((resolve) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'hello', token, client, spaceId }));
      void next((m) => m.type === 'welcome').then(() => resolve({ ws, messages, next }));
    });
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mh-server-'));
  // Fournisseur simulé : vérifie la clé ajoutée par le relais et renvoie un flux avec compteurs.
  upstream = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      upstreamSeen.push({ auth: req.headers.authorization, body });
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'gpt-test' }, { id: 'gpt-other' }] }));
      }
      if (req.url === '/releases') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify([
            { tag_name: 'v9.9.9', assets: [] },
            { tag_name: 'server-v99.0.0', html_url: 'https://github.com/x', assets: [{ name: 'MonolithHarness-Server-v99.0.0-linux-x64', browser_download_url: 'https://github.com/x/a', digest: `sha256:${'a'.repeat(64)}`, size: 10 }, { name: 'MonolithHarness-Server-v99.0.0-win-x64.exe', browser_download_url: 'https://github.com/x/b', digest: `sha256:${'b'.repeat(64)}`, size: 10 }] },
          ]),
        );
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Bon' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'jour' } }], usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok));
  const addr = upstream.address();
  upstreamUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  app = new ServerApp({ options: { ...defaults(dir), port: 0, updateMode: 'off', updateFeed: `${upstreamUrl}/releases` }, log: () => undefined });
  base = (await app.listen()).url;
});

afterAll(async () => {
  await app.close();
  upstream.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('serveur Monolith', () => {
  let adminCookie = '';
  let adminToken = '';
  let alice = 0;
  let bob = 0;
  let carol = 0;
  let spaceId = 0;
  let providerId = 0;

  it('initialise le premier administrateur depuis ce poste, puis refuse une seconde initialisation', async () => {
    const info = await call<{ setupRequired: boolean; version: string }>('GET', '/api/server/info');
    expect(info.body).toMatchObject({ setupRequired: true, version: APP_VERSION });
    // Requête relayée par un proxy local : le code d'initialisation est exigé.
    const proxied = await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' }, body: JSON.stringify({ email: 'pirate@x.fr', password: 'motdepasse1' }) });
    expect(proxied.status).toBe(403);
    const setup = await call<{ user: { role: string } }>('POST', '/api/setup', { body: { email: 'Admin@Test.fr', name: 'Admin', password: 'motdepasse1' } });
    expect(setup.status).toBe(200);
    expect(setup.body.user.role).toBe('admin');
    adminCookie = setup.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call('POST', '/api/setup', { body: { email: 'x@y.fr', password: 'motdepasse1' } })).status).toBe(403);
    adminToken = await login('admin@test.fr');
  });

  it('protège l’administration web contre les requêtes d’un autre site (en-tête X-Monolith)', async () => {
    expect((await call('POST', '/api/admin/spaces', { cookie: adminCookie, body: { name: 'Sans en-tête' } })).status).toBe(403);
    const ok = await call<{ id: number }>('POST', '/api/admin/spaces', { cookie: adminCookie, csrf: true, body: { name: 'Équipe IA', description: 'Développeurs' } });
    expect(ok.status).toBe(200);
    spaceId = ok.body.id;
  });

  it('crée des comptes, les range dans l’espace et limite les droits des membres et responsables', async () => {
    const mk = async (email: string, name: string) => (await call<{ id: number }>('POST', '/api/admin/users', { token: adminToken, body: { email, name, password: 'motdepasse1' } })).body.id;
    alice = await mk('alice@test.fr', 'Alice');
    bob = await mk('bob@test.fr', 'Bob');
    carol = await mk('carol@test.fr', 'Carol');
    expect((await call('PUT', `/api/admin/spaces/${spaceId}/members/${alice}`, { token: adminToken, body: { role: 'manager' } })).status).toBe(200);
    expect((await call('PUT', `/api/admin/spaces/${spaceId}/members/${bob}`, { token: adminToken, body: { role: 'member' } })).status).toBe(200);
    const aliceToken = await login('alice@test.fr');
    const bobToken = await login('bob@test.fr');
    // Membre : aucune administration.
    expect((await call('GET', '/api/admin/users', { token: bobToken })).status).toBe(403);
    expect((await call('GET', `/api/admin/spaces/${spaceId}/members`, { token: bobToken })).status).toBe(403);
    // Responsable : ajoute un membre, mais ne nomme pas de responsable et ne gère pas les comptes.
    expect((await call('PUT', `/api/admin/spaces/${spaceId}/members/${carol}`, { token: aliceToken, body: { role: 'manager' } })).status).toBe(403);
    expect((await call('PUT', `/api/admin/spaces/${spaceId}/members/${carol}`, { token: aliceToken, body: { role: 'member' } })).status).toBe(200);
    expect((await call('GET', '/api/admin/users', { token: aliceToken })).status).toBe(403);
    const spaces = await call<{ id: number }[]>('GET', '/api/admin/spaces', { token: aliceToken });
    expect(spaces.body.map((s) => s.id)).toEqual([spaceId]);
    // Mot de passe trop court, adresse en double.
    expect((await call('POST', '/api/admin/users', { token: adminToken, body: { email: 'z@test.fr', password: 'court' } })).status).toBe(400);
    expect((await call('POST', '/api/admin/users', { token: adminToken, body: { email: 'ALICE@test.fr', password: 'motdepasse1' } })).status).toBe(409);
  });

  it('bloque les tentatives de connexion répétées', async () => {
    for (let i = 0; i < 5; i++) expect((await call('POST', '/api/auth/login', { body: { email: 'carol@test.fr', password: 'mauvais-mdp' } })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { body: { email: 'carol@test.fr', password: 'motdepasse1' } })).status).toBe(429);
  });

  it('impose ou propose la configuration : politique d’espace puis politique de l’utilisateur par-dessus', async () => {
    const created = await call<{ id: number; hasKey: boolean }>('POST', '/api/admin/providers', {
      token: adminToken,
      body: { name: 'OpenAI équipe', kind: 'openai-compatible', preset: 'openai', baseUrl: `${upstreamUrl}/v1`, apiKey: 'sk-serveur-secret', models: [{ id: 'gpt-test', label: 'GPT test' }, { id: 'gpt-other', label: 'GPT autre' }] },
    });
    expect(created.body.hasKey).toBe(true);
    providerId = created.body.id;
    const list = await call<unknown[]>('GET', '/api/admin/providers', { token: adminToken });
    expect(JSON.stringify(list.body)).not.toContain('sk-serveur-secret');
    const catalog = await call<{ id: string }[]>('POST', `/api/admin/providers/${providerId}/catalog`, { token: adminToken });
    expect(catalog.body.map((m) => m.id)).toEqual(['gpt-other', 'gpt-test']);
    expect(upstreamSeen.at(-1)!.auth).toBe('Bearer sk-serveur-secret');

    const aliceToken = await login('alice@test.fr');
    const put = await call('PUT', `/api/admin/spaces/${spaceId}/policy`, {
      token: aliceToken,
      body: { skills: { terminal: 'forced-off', web: 'default-on', bogus: 'nope' }, permissionPolicy: { mode: 'forced', value: 'ask' }, rules: [{ tool: '*', family: 'network', resource: '', decision: 'deny' }], keyMode: 'both', models: [`${providerId}:gpt-test`] },
    });
    expect(put.status).toBe(200);
    await call('PUT', `/api/admin/users/${bob}/policy`, { token: adminToken, body: { skills: { web: 'forced-off' }, keyMode: 'shared' } });
    const bobToken = await login('bob@test.fr');
    const cfg = await call<ClientConfig>('GET', `/api/client/config?space=${spaceId}`, { token: bobToken });
    expect(cfg.body.activeSpaceId).toBe(spaceId);
    expect(cfg.body.policy.skills).toEqual({ terminal: 'forced-off', web: 'forced-off' });
    expect(cfg.body.policy.permissionPolicy).toEqual({ mode: 'forced', value: 'ask' });
    expect(cfg.body.policy.keyMode).toBe('shared');
    expect(cfg.body.policy.rules).toHaveLength(1);
    expect(cfg.body.providers).toHaveLength(1);
    expect(cfg.body.providers[0]!.models.map((m) => m.id)).toEqual(['gpt-test']);
    expect(JSON.stringify(cfg.body)).not.toContain('sk-serveur');
    // Utilisateur hors de tout espace : configuration par défaut, sans espace actif.
    const carolCfg = await call<ClientConfig>('GET', '/api/client/config', { token: await login('admin@test.fr') });
    expect(carolCfg.body.activeSpaceId).toBeNull();
    expect(carolCfg.body.policy.keyMode).toBe('both');
  });

  it('relaie les requêtes avec la clé du serveur, refuse les modèles non proposés et compte la consommation', async () => {
    const bobToken = await login('bob@test.fr');
    await call('GET', `/api/client/config?space=${spaceId}`, { token: bobToken });
    const res = await fetch(`${base}/api/relay/${providerId}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bobToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-test', stream: true, messages: [{ role: 'user', content: 'Salut' }] }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('Bon');
    expect(text).toContain('[DONE]');
    expect(upstreamSeen.at(-1)!.auth).toBe('Bearer sk-serveur-secret');
    const denied = await fetch(`${base}/api/relay/${providerId}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${bobToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-other' }) });
    expect(denied.status).toBe(403);
    expect((await fetch(`${base}/api/relay/${providerId}/chat/completions`, { method: 'POST', body: '{}' })).status).toBe(401);
    // Compteurs du poste : dédoublonnés.
    const ev = { id: 'poste-1:42', at: new Date().toISOString(), kind: 'chat', providerKind: 'anthropic', model: 'claude-opus-5-5', inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, reasoningTokens: 0, status: 'ok', spaceId };
    expect((await call<{ added: number }>('POST', '/api/client/usage', { token: bobToken, body: { events: [ev, ev] } })).body.added).toBe(1);
    expect((await call<{ added: number }>('POST', '/api/client/usage', { token: bobToken, body: { events: [ev] } })).body.added).toBe(0);
    const stats = await call<{ totals: { requests: number; inputTokens: number; outputTokens: number; cachedInputTokens: number; relayRequests: number }; clients: { version: string }[]; byModel: { model: string }[] }>('GET', '/api/admin/analytics?days=7', { token: adminToken });
    expect(stats.body.totals).toMatchObject({ requests: 2, inputTokens: 112, outputTokens: 53, cachedInputTokens: 4, relayRequests: 1 });
    expect(stats.body.byModel.map((m) => m.model).sort()).toEqual(['claude-opus-5-5', 'gpt-test']);
    expect(stats.body.clients.some((c) => c.version === '3.0.0-alpha.99')).toBe(true);
  });

  it('sert la base de connaissance en lecture aux membres, sans sortir de la racine', async () => {
    const aliceToken = await login('alice@test.fr');
    const up = await call('PUT', `/api/admin/kb/file?root=space:${spaceId}&path=${encodeURIComponent('Guides/Déploiement.md')}`, { token: aliceToken, raw: Buffer.from('# Déploiement\nLe serveur de recette est sur le port 8443.\n') });
    expect(up.status).toBe(204);
    // Base commune : administrateurs seulement.
    expect((await call('PUT', '/api/admin/kb/file?root=global&path=a.md', { token: aliceToken, raw: Buffer.from('x') })).status).toBe(403);
    expect((await call('PUT', '/api/admin/kb/file?root=global&path=Charte.md', { token: adminToken, raw: Buffer.from('Charte commune') })).status).toBe(204);
    expect((await call('PUT', `/api/admin/kb/file?root=space:${spaceId}&path=../evasion.md`, { token: aliceToken, raw: Buffer.from('x') })).status).toBe(400);
    const bobToken = await login('bob@test.fr');
    const tree = await call<{ id: string; entries: { path: string }[] }[]>('GET', `/api/kb/tree?space=${spaceId}`, { token: bobToken });
    expect(tree.body.map((r) => r.id)).toEqual(['global', `space:${spaceId}`]);
    expect(tree.body[1]!.entries.map((e) => e.path)).toEqual(['Guides', 'Guides/Déploiement.md']);
    const file = await fetch(`${base}/api/kb/file?root=space:${spaceId}&path=${encodeURIComponent('Guides/Déploiement.md')}`, { headers: { authorization: `Bearer ${bobToken}` } });
    expect(file.headers.get('content-security-policy')).toBe('sandbox');
    expect(await file.text()).toContain('8443');
    const hits = await call<{ path: string; line: number }[]>('GET', `/api/kb/search?space=${spaceId}&q=recette%20port`, { token: bobToken });
    expect(hits.body[0]).toMatchObject({ path: 'Guides/Déploiement.md', line: 2 });
    // Non-membre : pas d'accès à la base de l'espace.
    const outsider = await call<{ token: string }>('POST', '/api/admin/users', { token: adminToken, body: { email: 'dave@test.fr', password: 'motdepasse1' } });
    expect(outsider.status).toBe(200);
    const daveToken = await login('dave@test.fr');
    expect((await call('GET', `/api/kb/tree?space=${spaceId}`, { token: daveToken })).status).toBe(403);
    expect((await fetch(`${base}/api/kb/file?root=space:${spaceId}&path=Guides/x.md`, { headers: { authorization: `Bearer ${daveToken}` } })).status).toBe(403);
  });

  it('publie directement la mémoire serveur pour les membres ; seuls l’auteur et les responsables la modifient', async () => {
    const bobToken = await login('bob@test.fr');
    const aliceToken = await login('alice@test.fr');
    const created = await call<{ id: number; authorName: string }>('POST', '/api/memories', { token: bobToken, body: { spaceId, title: 'Port de recette', content: 'La recette écoute sur 8443.', tags: ['Infra'] } });
    expect(created.body.authorName).toBe('Bob');
    const list = await call<{ title: string; tags: string[] }[]>('GET', `/api/memories?space=${spaceId}&q=recette`, { token: aliceToken });
    expect(list.body[0]).toMatchObject({ title: 'Port de recette', tags: ['infra'] });
    const daveToken = await login('dave@test.fr');
    expect((await call('GET', `/api/memories?space=${spaceId}`, { token: daveToken })).status).toBe(403);
    expect((await call('PATCH', `/api/memories/${created.body.id}`, { token: aliceToken, body: { content: 'Recette : 8443 (HTTPS).' } })).status).toBe(200);
    expect((await call('DELETE', `/api/memories/${created.body.id}`, { token: daveToken })).status).toBe(403);
  });

  it('relaie une conversation à plusieurs en direct : message d’un participant, flux et réponse du propriétaire', async () => {
    const aliceToken = await login('alice@test.fr');
    const bobToken = await login('bob@test.fr');
    const owner = await socket(aliceToken, spaceId);
    const conv = await call<CollabConversation>('POST', '/api/collab', { token: aliceToken, body: { spaceId, title: 'Revue du déploiement', aiMode: 'every', participantIds: [bob] } });
    expect(conv.status).toBe(200);
    expect(conv.body.ownerOnline).toBe(true);
    // Un non-membre de l'espace ne peut pas être invité.
    const dave = (await call<{ id: number }[]>('GET', '/api/admin/users', { token: adminToken })).body.find((u) => (u as unknown as { email: string }).email === 'dave@test.fr')!.id;
    expect((await call('PATCH', `/api/collab/${conv.body.id}`, { token: aliceToken, body: { participantIds: [bob, dave] } })).status).toBe(400);

    const guest = await socket(bobToken, spaceId);
    const posted = await call<{ id: number; author: { name: string } }>('POST', `/api/collab/${conv.body.id}/messages`, { token: bobToken, body: { text: '@IA vérifie le port de recette' } });
    expect(posted.body.author.name).toBe('Bob');
    const atOwner = await owner.next((m) => m.type === 'collab.message');
    expect(atOwner).toMatchObject({ type: 'collab.message', message: { role: 'user', author: { name: 'Bob' } } });

    // Le propriétaire reprend le message, puis publie la réponse de l'IA en flux.
    owner.ws.send(JSON.stringify({ type: 'collab.publish', id: conv.body.id, message: { ownerMessageId: 10, role: 'user', serverId: posted.body.id, parts: [], status: 'complete', model: null } }));
    owner.ws.send(JSON.stringify({ type: 'collab.publish', id: conv.body.id, message: { ownerMessageId: 11, role: 'assistant', parts: [], status: 'streaming', model: 'gpt-test' } }));
    const started = await guest.next((m) => m.type === 'collab.message' && m.message.role === 'assistant');
    owner.ws.send(JSON.stringify({ type: 'collab.delta', id: conv.body.id, ownerMessageId: 11, deltas: [{ kind: 'text', partIndex: 0, text: 'Le port est 8443.' }] }));
    const delta = await guest.next((m) => m.type === 'collab.delta');
    expect(delta).toMatchObject({ messageId: (started as { message: { id: number } }).message.id, deltas: [{ text: 'Le port est 8443.' }] });
    owner.ws.send(JSON.stringify({ type: 'collab.publish', id: conv.body.id, message: { ownerMessageId: 11, role: 'assistant', parts: [{ type: 'text', text: 'Le port est 8443.' }, { type: 'attachment', attachment: { id: 1, name: 'secret.pdf' } }], status: 'complete', model: 'gpt-test' } }));
    const done = await guest.next((m) => m.type === 'collab.message' && m.message.status === 'complete' && m.message.role === 'assistant');
    expect((done as { message: { parts: { type: string; text?: string }[] } }).message.parts).toEqual([
      { type: 'text', text: 'Le port est 8443.' },
      { type: 'notice', level: 'info', code: 'collab_attachment', text: 'Pièce jointe : secret.pdf' },
    ]);
    // Un participant ne publie pas à la place du propriétaire.
    guest.ws.send(JSON.stringify({ type: 'collab.publish', id: conv.body.id, message: { ownerMessageId: 99, role: 'assistant', parts: [], status: 'complete', model: null } }));
    expect(await guest.next((m) => m.type === 'error')).toMatchObject({ type: 'error' });

    const history = await call<{ messages: { seq: number; ownerMessageId: number | null }[] }>('GET', `/api/collab/${conv.body.id}`, { token: bobToken });
    expect(history.body.messages.map((m) => m.ownerMessageId)).toEqual([10, 11]);
    expect((await call<{ messages: unknown[] }>('GET', `/api/collab/${conv.body.id}?since=1`, { token: bobToken })).body.messages).toHaveLength(1);

    // Propriétaire déconnecté : les participants le voient.
    owner.ws.close();
    const changed = await guest.next((m) => m.type === 'collab.changed' && !m.conversation.ownerOnline);
    expect(changed).toMatchObject({ conversation: { ownerOnline: false } });
    guest.ws.close();
  });

  it('coupe les sessions d’un compte désactivé et refuse de retirer le dernier administrateur', async () => {
    const daveToken = await login('dave@test.fr');
    const dave = (await call<{ id: number; email: string }[]>('GET', '/api/admin/users', { token: adminToken })).body.find((u) => u.email === 'dave@test.fr')!.id;
    await call('PATCH', `/api/admin/users/${dave}`, { token: adminToken, body: { disabled: true } });
    expect((await call('GET', '/api/me', { token: daveToken })).status).toBe(401);
    const admin = (await call<{ id: number; email: string }[]>('GET', '/api/admin/users', { token: adminToken })).body.find((u) => u.email === 'admin@test.fr')!.id;
    expect((await call('PATCH', `/api/admin/users/${admin}`, { token: adminToken, body: { role: 'member' } })).status).toBe(400);
    const audit = await call<{ action: string }[]>('GET', '/api/admin/audit', { token: adminToken });
    expect(audit.body.map((a) => a.action)).toEqual(expect.arrayContaining(['auth.login', 'auth.failed', 'space.policy', 'provider.create', 'kb.write', 'user.update']));
    expect(JSON.stringify(audit.body)).not.toContain('sk-serveur-secret');
  });

  it('refuse d’enregistrer un réglage HTTPS inutilisable (ex. e-mail rempli par le navigateur dans le champ du certificat)', async () => {
    const config = join(dir, 'server.json');
    const before = existsSync(config) ? readFileSync(config, 'utf8') : null;
    const r = await call<{ error: { message: string } }>('PUT', '/api/admin/settings', { token: adminToken, body: { host: '0.0.0.0', tlsPfx: 'admin@test.fr', tlsPassphrase: 'motdepasse1' } });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/HTTPS : fichier introuvable ou illisible .*admin@test\.fr.*tlsPfx/);
    expect(existsSync(config) ? readFileSync(config, 'utf8') : null).toBe(before);
    expect((await call('PUT', '/api/admin/settings', { token: adminToken, body: { tlsCert: join(dir, 'server.sqlite') } })).status).toBe(400);
    // Le serveur ne démarre pas avec un tel réglage, et le dit clairement.
    expect(() => new ServerApp({ options: { ...defaults(dir), port: 0, tlsPfx: join(dir, 'introuvable.pfx') }, log: () => undefined })).toThrow(/HTTPS : fichier introuvable ou illisible .*introuvable\.pfx/);
  });

  it('trouve une version publiée plus récente du serveur (tags server-v…) sans l’installer hors exécutable autonome', async () => {
    const st = await call<{ available: { version: string; asset: string } | null; canApply: boolean }>('POST', '/api/admin/update/check', { token: adminToken });
    expect(st.body.available?.version).toBe('99.0.0');
    expect(st.body.available?.asset).toMatch(/^MonolithHarness-Server-v99\.0\.0-/);
    expect(st.body.canApply).toBe(false);
    expect((await call<{ latestVersion: string }>('GET', '/api/server/info')).body.latestVersion).toBe('99.0.0');
    expect((await call('POST', '/api/admin/update/install', { token: adminToken, body: { source: 'local' } })).status).toBe(200);
  });
});

describe('outils du serveur', () => {
  it('compare les versions, préversions comprises', () => {
    expect(compareVersions('3.0.0-alpha.10', '3.0.0-alpha.9')).toBe(1);
    expect(compareVersions('3.0.0', '3.0.0-alpha.99')).toBe(1);
    expect(compareVersions('v3.0.0-alpha.48', '3.0.0-alpha.48')).toBe(0);
  });

  it('relève les compteurs de consommation d’OpenAI, de Claude et de Gemini', () => {
    const acc = (): RelayUsage => ({ input: null, output: null, cached: null, reasoning: null });
    const claude = acc();
    scanUsage({ type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 5, output_tokens: 1 } } }, claude);
    scanUsage({ type: 'message_delta', usage: { output_tokens: 42 } }, claude);
    expect(claude).toEqual({ input: 20, output: 42, cached: 5, reasoning: null });
    const responses = acc();
    scanUsage({ type: 'response.completed', response: { usage: { input_tokens: 7, output_tokens: 9, output_tokens_details: { reasoning_tokens: 3 } } } }, responses);
    expect(responses).toEqual({ input: 7, output: 9, cached: null, reasoning: 3 });
    const gemini = acc();
    scanUsage({ usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 6, thoughtsTokenCount: 2 } }, gemini);
    expect(gemini).toEqual({ input: 11, output: 6, cached: null, reasoning: 2 });
  });
});
