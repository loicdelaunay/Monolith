import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Conversation, LoginResult, Message } from '@monolith/contracts';
import { ServerApp } from '../src/app.ts';
import { defaults } from '../src/config.ts';
import { mockProvider, removeTempDir, standardStream, tempHarness } from '../../../packages/core/test/helpers.ts';
import type { Harness } from '../../../packages/core/src/index.ts';

// Poste Monolith ↔ serveur réel (en mémoire) ↔ faux fournisseur derrière le relais.

let serverDir: string;
let app: ServerApp;
let base: string;
let upstream: Awaited<ReturnType<typeof mockProvider>>;
let admin: string;
let spaceId = 0;
let alice: ReturnType<typeof tempHarness>;
let bob: ReturnType<typeof tempHarness>;
/** Profils rouverts (même dossier) : supprimés à la fin. */
const reopened: string[] = [];

async function api<T>(method: string, path: string, body?: unknown, raw?: Buffer): Promise<T> {
  const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${admin}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

async function until<T>(fn: () => T | Promise<T>, what: string, timeoutMs = 8000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

const textOf = (m: Message) => m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');

beforeAll(async () => {
  upstream = await mockProvider((_req, body, res) => {
    const parsed = JSON.parse(body || '{}') as { messages?: { role: string; content: unknown }[] };
    const last = [...(parsed.messages ?? [])].reverse().find((m) => m.role === 'user');
    const content = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(standardStream(`Réponse à ${content.slice(0, 60)}`));
  });
  serverDir = mkdtempSync(join(tmpdir(), 'mh-srv-int-'));
  app = new ServerApp({ options: { ...defaults(serverDir), port: 0, updateMode: 'off' }, log: () => undefined });
  base = (await app.listen()).url;
  await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@acme.fr', password: 'motdepasse1' }) });
  admin = ((await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@acme.fr', password: 'motdepasse1' }) })).json()) as LoginResult).token;
  spaceId = (await api<{ id: number }>('POST', '/api/admin/spaces', { name: 'Plateforme' })).id;
  for (const [email, name] of [
    ['alice@acme.fr', 'Alice'],
    ['bob@acme.fr', 'Bob'],
  ]) await api('POST', '/api/admin/users', { email, name, password: 'motdepasse1', spaceIds: [spaceId] });
  const provider = await api<{ id: number }>('POST', '/api/admin/providers', { name: 'Modèles de l’équipe', kind: 'openai-compatible', preset: 'custom', baseUrl: upstream.url, apiKey: 'sk-serveur', models: [{ id: 'mock-1', label: 'Mock 1' }] });
  await api('PUT', `/api/admin/spaces/${spaceId}/policy`, {
    skills: { terminal: 'forced-off', web: 'default-on' },
    permissionPolicy: { mode: 'forced', value: 'ask' },
    rules: [{ tool: '*', family: 'web', resource: '', decision: 'deny' }],
    keyMode: 'shared',
    models: [`${provider.id}:*`],
  });
  alice = tempHarness();
  bob = tempHarness();
});

afterAll(async () => {
  await alice?.cleanup();
  await bob?.cleanup();
  await app?.close();
  await upstream?.close();
  await removeTempDir(serverDir);
  for (const dir of reopened) await removeTempDir(dir);
});

describe('poste connecté à un serveur Monolith', () => {
  let convId = 0;

  it('se connecte, applique la configuration imposée et proposée, et propose les modèles partagés', async () => {
    const h: Harness = alice.harness;
    const own = await h.call('providers.create', { name: 'Ma clé', kind: 'openai-compatible', preset: 'custom', baseUrl: upstream.url, apiKey: 'sk-perso' });
    const status = await h.call('server.connect', { url: base.replace('http://', ''), email: 'alice@acme.fr', password: 'motdepasse1' });
    expect(status).toMatchObject({ state: 'online', activeSpaceId: spaceId, compatibility: 'ok', sharedProviders: 1 });
    expect(status.policy?.keyMode).toBe('shared');
    // Imposé : verrouillé même si l'utilisateur le change.
    const enable = async (id: string, on: boolean) => h.call('settings.update', { skills: { enabled: { ...(await h.call('settings.get')).skills.enabled, [id]: on } } } as never);
    await enable('terminal', true);
    expect((await h.call('settings.get')).skills.enabled.terminal).toBe(false);
    expect((await h.call('settings.get')).permissions.policy).toBe('ask');
    // Proposé : appliqué une fois, puis le choix de l'utilisateur est conservé.
    expect((await h.call('settings.get')).skills.enabled.web).toBe(true);
    await enable('web', false);
    await h.call('server.refresh');
    expect((await h.call('settings.get')).skills.enabled.web).toBe(false);
    // Clés personnelles non permises ; fournisseur partagé proposé et choisi par défaut.
    const providers = await h.call('providers.list');
    expect(providers.find((p) => p.id === own.id)?.blocked).toMatch(/fournisseurs partagés/);
    const shared = providers.find((p) => p.managed)!;
    expect(shared).toMatchObject({ name: 'Modèles de l’équipe', blocked: null });
    expect(shared.models.map((m) => m.id)).toEqual(['mock-1']);
    expect((await h.call('settings.get')).chat.defaultProviderId).toBe(shared.id);
    await expect(h.call('providers.update', { id: shared.id, patch: { name: 'x' } })).rejects.toThrow(/serveur/);
  });

  it('passe par le relais du serveur : la clé du serveur est ajoutée, la consommation comptée', async () => {
    const h = alice.harness;
    const conv = await h.call('conversations.create', { projectId: null });
    convId = conv.id;
    await h.call('chat.send', { conversationId: conv.id, input: { text: 'Bonjour' } });
    await h.generation.waitFor(conv.id);
    const msgs = await h.call('messages.list', { conversationId: conv.id });
    expect(textOf(msgs.at(-1)!)).toContain('Réponse à');
    const seen = upstream.requests.at(-1)!;
    expect(seen.headers.authorization).toBe('Bearer sk-serveur');
    // Le relais a compté l'appel ; le poste ne le renvoie pas une seconde fois.
    expect(await h.server.flushUsage()).toBe(0);
    // Réponse et nommage automatique : deux appels, tous deux comptés par le relais, aucun en double.
    const stats = await api<{ totals: { relayRequests: number; requests: number; inputTokens: number } }>('GET', '/api/admin/analytics?days=1');
    expect(stats.totals.relayRequests).toBe(upstream.requests.length);
    expect(stats.totals.requests).toBe(stats.totals.relayRequests);
    expect(stats.totals.inputTokens).toBe(12 * upstream.requests.length);
    // Clé personnelle refusée par la configuration.
    const own = (await h.call('providers.list')).find((p) => !p.managed)!;
    await h.call('conversations.update', { id: conv.id, patch: { providerId: own.id, model: 'x' } });
    await expect(h.call('chat.send', { conversationId: conv.id, input: { text: 'Avec ma clé' } })).rejects.toThrow(/fournisseurs partagés/);
    await h.call('conversations.update', { id: conv.id, patch: { providerId: (await h.call('providers.list')).find((p) => p.managed)!.id, model: 'mock-1' } });
  });

  it('applique les règles d’autorisation du serveur avant celles du poste', async () => {
    const h = alice.harness;
    h.permissions.addRule({ scope: 'global', projectId: null, conversationId: null, tool: '*', family: 'web', resource: '', decision: 'allow' });
    const ev = h.permissions.evaluate({ conversationId: convId, projectId: null, tool: 'web_fetch', family: 'web', effects: ['network'], resources: ['https://example.com'] }, 'ask');
    expect(ev).toMatchObject({ decision: 'deny', source: 'policy' });
    expect(ev.reason).toMatch(/Règle du serveur/);
  });

  it('donne à l’IA la base de connaissance de l’équipe, y compris en mode Chat', async () => {
    const h = alice.harness;
    await api('PUT', `/api/admin/kb/file?root=space:${spaceId}&path=${encodeURIComponent('Procédures/Recette.md')}`, undefined, Buffer.from('# Recette\nLe serveur de recette écoute sur le port 8443.\n'));
    const hits = await h.call('server.kb.search', { query: 'recette port' });
    expect(hits[0]).toMatchObject({ root: `space:${spaceId}`, path: 'Procédures/Recette.md', line: 2 });
    expect((await h.call('server.kb.read', { root: `space:${spaceId}`, path: 'Procédures/Recette.md' })).text).toContain('8443');
    const tools = h.tools.available(await h.call('settings.get'), 'chat', 'plan', 'cli').map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['team_kb_search', 'team_kb_read', 'team_memory_search']));
  });

  it('propose de partager une mémoire utile à l’équipe, puis la publie après accord', async () => {
    const h = alice.harness;
    const mem = h.memory.save({ scope: 'global', title: 'Port de recette', content: 'La recette écoute sur 8443.', tags: ['infra'] }, { source: 'agent' });
    h.server.suggestMemory(mem, convId);
    const status = await h.call('server.status');
    expect(status.suggestions).toHaveLength(1);
    const shared = await h.call('server.memories.share', { suggestionId: status.suggestions[0]!.id });
    expect(shared).toMatchObject({ title: 'Port de recette', authorName: 'Alice', spaceId });
    expect((await h.call('server.status')).suggestions).toHaveLength(0);
    expect(h.server.teamPrompt(await h.call('settings.get'))).toContain('Port de recette');
  });

  it('partage une conversation : le participant écrit, l’IA du propriétaire répond, tout le monde voit la réponse', async () => {
    const owner = alice.harness;
    const guest = bob.harness;
    await guest.call('server.connect', { url: base, email: 'bob@acme.fr', password: 'motdepasse1' });
    const people = await owner.call('server.people');
    const bobId = people.find((p) => p.name === 'Bob')!.userId;
    const shared = await owner.call('server.collab.share', { conversationId: convId, participantIds: [bobId], aiMode: 'every' });
    expect(shared.collab).toMatchObject({ role: 'owner', participants: [{ name: 'Bob' }] });
    // Copie chez le participant, avec l'historique.
    const mirror = await until(() => guest.conversations.listCollab()[0] as Conversation | undefined, 'copie chez Bob');
    expect(mirror.collab).toMatchObject({ role: 'participant', ownerName: 'Alice' });
    await until(() => guest.messages.list(mirror.id).length >= 2, 'historique chez Bob');
    // Bob écrit ; l'IA d'Alice répond ; la réponse arrive chez Bob.
    const before = upstream.requests.length;
    expect(await guest.call('chat.send', { conversationId: mirror.id, input: { text: 'Peux-tu vérifier le port ?' } })).toMatchObject({ status: 'started' });
    const reply = await until(() => guest.messages.list(mirror.id).find((m) => m.role === 'assistant' && m.status === 'complete' && textOf(m).includes('[Bob]')), 'réponse chez Bob');
    expect(textOf(reply)).toContain('Peux-tu vérifier le port ?');
    const request = upstream.requests.slice(before).at(-1)!.body as { messages: { role: string; content: unknown }[] };
    const users = request.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
    expect(users[0]).toMatch(/^\[Alice\] Bonjour/);
    expect(users.at(-1)).toMatch(/^\[Bob\] Peux-tu/);
    const sys = request.messages.find((m) => m.role === 'system')!.content as string;
    expect(sys).toContain('Conversation à plusieurs');
    // Chez le propriétaire : le message de Bob porte son auteur.
    const bobMsg = owner.messages.list(convId).find((m) => m.author?.name === 'Bob');
    expect(bobMsg).toBeTruthy();
    // Chez Bob : son message apparaît avec son nom ; l'IA n'y tourne pas.
    expect(guest.messages.list(mirror.id).some((m) => m.role === 'user' && m.author?.name === 'Bob')).toBe(true);
    await expect(guest.generation.reply(mirror.id)).rejects.toThrow(/Alice/);
  });

  it('en mode @IA, seuls les messages qui mentionnent l’IA reçoivent une réponse', async () => {
    const owner = alice.harness;
    await owner.call('server.collab.update', { conversationId: convId, aiMode: 'mention' });
    const count = upstream.requests.length;
    await owner.call('chat.send', { conversationId: convId, input: { text: 'Note pour Bob, sans l’IA' } });
    await until(() => owner.messages.list(convId).some((m) => textOf(m) === 'Note pour Bob, sans l’IA'), 'message ajouté');
    await new Promise((r) => setTimeout(r, 300));
    expect(upstream.requests.length).toBe(count);
    await owner.call('chat.send', { conversationId: convId, input: { text: '@IA résume' } });
    await until(() => upstream.requests.length > count, 'réponse à la mention');
  });

  it('garde les messages envoyés pendant l’absence du propriétaire et répond à son retour', async () => {
    const dir = alice.dir;
    await alice.harness.generation.idle();
    await alice.harness.close();
    const mirror = bob.harness.conversations.listCollab()[0]!;
    await until(() => !bob.harness.conversations.get(mirror.id).collab!.ownerOnline, 'propriétaire hors ligne chez Bob');
    await bob.harness.call('chat.send', { conversationId: mirror.id, input: { text: '@IA message pendant ton absence' } });
    const before = upstream.requests.length;
    // Le propriétaire relance Monolith : reconnexion, reprise du message, réponse de l'IA.
    alice = tempHarness(dir);
    reopened.push(dir);
    await until(() => upstream.requests.length > before, 'réponse au retour du propriétaire', 15_000);
    await until(() => bob.harness.messages.list(mirror.id).some((m) => m.role === 'assistant' && m.status === 'complete' && textOf(m).includes('pendant ton absence')), 'réponse chez Bob', 15_000);
    expect(alice.harness.messages.list(convId).some((m) => m.author?.name === 'Bob' && textOf(m).includes('pendant ton absence'))).toBe(true);
  });

  it('se déconnecte : fournisseurs partagés et réglages imposés retirés, partages en lecture seule', async () => {
    const h = alice.harness;
    await h.generation.idle();
    // La fenêtre de réglages renvoie toutes les valeurs, imposées comprises : elles ne sont pas enregistrées.
    await h.call('settings.update', { skills: { enabled: { ...(await h.call('settings.get')).skills.enabled } }, permissions: { policy: 'ask' } } as never);
    await h.call('server.disconnect');
    expect((await h.call('providers.list')).some((p) => p.managed)).toBe(false);
    // Valeurs d'avant (choisies sur le poste) retrouvées : terminal activé par l'utilisateur plus tôt, politique par défaut.
    expect((await h.call('settings.get')).skills.enabled.terminal).toBe(true);
    expect((await h.call('settings.get')).permissions.policy).toBe('rules');
    expect((await h.call('conversations.get', { id: convId })).collab?.ended).toBe(true);
    expect((await h.call('server.status')).state).toBe('disconnected');
  });
});
