import { afterEach, describe, expect, it } from 'vitest';
import { mockProvider, standardStream, tempHarness, writeFragmented } from './helpers.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Body = { messages: { role: string; content: unknown }[] };
const text = (b: Body) => JSON.stringify(b.messages);

async function setup(slowMain = false) {
  const bodies: Body[] = [];
  const mock = await mockProvider((_req, raw, res) => {
    const body = JSON.parse(raw || '{}') as Body;
    bodies.push(body);
    const last = JSON.stringify(body.messages.at(-1)?.content ?? '');
    if (slowMain && last.includes('Rédige le plan de migration')) return writeFragmented(res, standardStream('Étape un : inventaire des tables. Étape deux : copie des données. Étape trois : bascule.'), 60, 60);
    return writeFragmented(res, standardStream(last.includes('migration') ? 'Plan : copier la base puis basculer le trafic.' : 'Réponse annexe.'), 50);
  });
  cleanups.push(mock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const p = await h.call('providers.create', { name: 'P', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
  await h.call('providers.setModels', { id: p.id, models: [{ id: 'm', label: 'M', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null } }] });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: false, defaultMode: 'chat' } });
  return { h, bodies };
}

describe('discussion latérale', () => {
  it('tourne en parallèle de la principale, reçoit son état et ne lui ajoute rien', async () => {
    const { h, bodies } = await setup(true);
    const project = await h.call('projects.create', { name: 'Infra' });
    const main = await h.call('conversations.create', { projectId: project.id, title: 'Migration' });
    await h.call('chat.send', { conversationId: main.id, input: { text: 'Rédige le plan de migration de la base.' } });
    const side = await h.call('conversations.createSide', { id: main.id });
    expect(side).toMatchObject({ sideOf: main.id, projectId: project.id, mode: 'chat', providerId: main.providerId, model: 'm' });
    // Pendant que la principale génère encore : la discussion latérale répond.
    await new Promise((r) => setTimeout(r, 150));
    expect((await h.call('conversations.get', { id: main.id })).generating).toBe(true);
    await h.call('chat.send', { conversationId: side.id, input: { text: 'Où en est-on ?' } });
    await h.generation.idle();
    const sideRequest = bodies.find((b) => text(b).includes('Où en est-on'))!;
    expect(text(sideRequest)).toContain('discussion latérale');
    expect(text(sideRequest)).toContain('Rédige le plan de migration de la base.');
    // La principale n'a reçu que ses propres messages.
    const mainMessages = await h.call('messages.list', { conversationId: main.id });
    expect(mainMessages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(mainMessages.some((m) => JSON.stringify(m.parts).includes('Où en est-on'))).toBe(false);
    // Hors des listes ordinaires (barre latérale du CLI, recherche de conversations), présente à la demande.
    expect((await h.call('conversations.list', {})).map((c) => c.id)).not.toContain(side.id);
    expect((await h.call('conversations.list', { includeSubagents: true })).map((c) => c.id)).toContain(side.id);
    // Elle suit la principale dans un autre projet et disparaît avec elle.
    await h.call('conversations.update', { id: main.id, patch: { projectId: null } });
    expect((await h.call('conversations.get', { id: side.id })).projectId).toBeNull();
    const deleted: number[] = [];
    h.events.on('conversation.deleted', ({ id }) => deleted.push(id));
    await h.call('conversations.delete', { id: main.id });
    expect(deleted).toContain(side.id);
    await expect(h.call('conversations.get', { id: side.id })).rejects.toThrow();
  });

  it('une discussion latérale n’en ouvre pas une autre', async () => {
    const { h } = await setup();
    const main = await h.call('conversations.create', { projectId: null });
    const side = await h.call('conversations.createSide', { id: main.id });
    await expect(h.call('conversations.createSide', { id: side.id })).rejects.toThrow();
  });
});

describe('mention « @conversation »', () => {
  it('joint la transcription de la conversation mentionnée, transmise au modèle', async () => {
    const { h, bodies } = await setup();
    const source = await h.call('conversations.create', { projectId: null, title: 'Choix de la base' });
    await h.call('conversations.update', { id: source.id, patch: { goal: 'Choisir entre PostgreSQL et SQLite' } });
    await h.call('chat.send', { conversationId: source.id, input: { text: 'On part sur PostgreSQL pour la migration ?' } });
    await h.generation.idle();
    const ref = await h.call('conversations.reference', { id: source.id });
    expect(ref).toMatchObject({ name: 'Conversation — Choix de la base.md', kind: 'text' });
    const target = await h.call('conversations.create', { projectId: null, title: 'Autre' });
    await h.call('chat.send', { conversationId: target.id, input: { text: 'Reprends la décision de @Choix de la base', attachmentIds: [ref.id] } });
    await h.generation.idle();
    const sent = text(bodies.at(-1)!);
    expect(sent).toContain('Conversation « Choix de la base »');
    expect(sent).toContain('Choisir entre PostgreSQL et SQLite');
    expect(sent).toContain('On part sur PostgreSQL pour la migration ?');
    expect(sent).toContain('Plan : copier la base puis basculer le trafic.');
  });

  it('longue conversation : les échanges les plus anciens sont retirés en premier', async () => {
    const { h } = await setup();
    const c = await h.call('conversations.create', { projectId: null, title: 'Longue' });
    for (let i = 0; i < 4; i++) {
      await h.call('chat.send', { conversationId: c.id, input: { text: `Question ${i} ${'x'.repeat(300)}` } });
      await h.generation.idle();
    }
    const { text: transcript } = h.history.transcript(c.id, 900);
    expect(transcript).toContain('Question 3');
    expect(transcript).not.toContain('Question 0');
    expect(transcript).toMatch(/échange\(s\) plus ancien\(s\) omis/);
  });
});
