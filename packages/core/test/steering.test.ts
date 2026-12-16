import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessagePart } from '@monolith/contracts';
import { mockProvider, removeTempDir, sseChunk, standardStream, tempHarness, writeFragmented } from './helpers.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Body = { messages: { role: string; content: unknown }[] };
const toolStream = (name: string, args: Record<string, unknown>, id: string) =>
  sseChunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
const tools = (parts: MessagePart[]) => parts.filter((p): p is Extract<MessagePart, { type: 'tool' }> => p.type === 'tool').map((p) => p.call);
const text = (parts: MessagePart[]) => parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
const lastText = (b: Body) => JSON.stringify(b.messages.at(-1)?.content ?? '');

/**
 * Le modèle écrit lentement (« lent ») ou lance une commande longue (« commande ») ; après une orientation,
 * il répond tout de suite. `immediate` : réglage Réglages › Chat › Orientation immédiate.
 */
async function setup(immediate: boolean) {
  const folder = mkdtempSync(join(tmpdir(), 'mh-steer-'));
  // Windows : la commande arrêtée libère son dossier de travail un peu après (suppression réessayée).
  cleanups.push(() => removeTempDir(folder));
  writeFileSync(join(folder, 'README.md'), '# P\n');
  const bodies: Body[] = [];
  const mock = await mockProvider((_req, raw, res) => {
    const body = JSON.parse(raw || '{}') as Body;
    bodies.push(body);
    const last = lastText(body);
    if (last.includes('Change de sujet')) return writeFragmented(res, standardStream('Nouveau sujet.'), 50);
    if (last.includes('commande') && !body.messages.some((m) => m.role === 'tool')) return writeFragmented(res, toolStream('run_command', { command: 'sleep 20', timeout_sec: 60 }, 'c1'), 60);
    if (body.messages.some((m) => m.role === 'tool')) return writeFragmented(res, standardStream('Commande terminée.'), 50);
    // Réponse lente : environ 20 secondes.
    return writeFragmented(res, standardStream('mot '.repeat(400)), 12, 50);
  });
  cleanups.push(mock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const project = await h.call('projects.create', { name: 'P' });
  await h.call('projects.addFolder', { id: project.id, path: folder });
  const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
  await h.call('providers.setModels', { id: p.id, models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: true } }] });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: false, immediateSteering: immediate }, permissions: { policy: 'allow_all' } });
  const c = await h.call('conversations.create', { projectId: project.id });
  await h.call('conversations.update', { id: c.id, patch: { mode: 'agent', agentMode: 'execute' } });
  const firstDelta = () => new Promise<void>((resolve) => {
    const off = h.events.on('message.delta', () => (off(), resolve()));
  });
  return { h, c, bodies, firstDelta };
}

describe('orientation immédiate', () => {
  it('interrompt le texte en cours d’écriture et répond tout de suite à l’orientation', async () => {
    const { h, c, firstDelta } = await setup(true);
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Écris longuement' } });
    await firstDelta();
    const started = Date.now();
    expect((await h.call('chat.send', { conversationId: c.id, input: { text: 'Change de sujet', mode: 'steer' } })).status).toBe('steered');
    await h.generation.idle();
    // Bien avant la fin de la réponse lente (≈ 20 s).
    expect(Date.now() - started).toBeLessThan(5000);
    const list = await h.call('messages.list', { conversationId: c.id });
    expect(list.map((m) => `${m.role}:${m.origin}:${m.status}`)).toEqual(['user:direct:complete', 'assistant:direct:complete', 'user:steer:complete', 'assistant:direct:complete']);
    const cut = list[1]!;
    expect(text(cut.parts).length).toBeGreaterThan(0);
    expect(text(cut.parts).length).toBeLessThan('mot '.repeat(400).length);
    expect(cut.parts.at(-1)).toMatchObject({ type: 'notice', code: 'steered' });
    expect(text(list[3]!.parts)).toBe('Nouveau sujet.');
  });

  it('interrompt une commande en cours et passe à l’orientation', async () => {
    const { h, c, bodies } = await setup(true);
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Lance la commande' } });
    await expect.poll(async () => tools((await h.call('messages.list', { conversationId: c.id })).at(-1)!.parts)[0]?.status, { timeout: 5000 }).toBe('running');
    const started = Date.now();
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Change de sujet', mode: 'steer' } });
    await h.generation.idle();
    expect(Date.now() - started).toBeLessThan(8000);
    const list = await h.call('messages.list', { conversationId: c.id });
    const call = tools(list[1]!.parts)[0]!;
    expect(call).toMatchObject({ name: 'run_command', status: 'interrupted' });
    expect(call.result).toContain('l’utilisateur a transmis une nouvelle instruction');
    expect(text(list.at(-1)!.parts)).toBe('Nouveau sujet.');
    // La réponse à la commande n'a pas été demandée au modèle : on est passé directement à l'orientation.
    expect(bodies.some((b) => lastText(b).includes('Commande terminée'))).toBe(false);
  });

  it('sans l’option, l’orientation attend la fin de l’étape', async () => {
    const { h, c, firstDelta } = await setup(false);
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Écris longuement' } });
    await firstDelta();
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Change de sujet', mode: 'steer' } });
    await new Promise((r) => setTimeout(r, 1500));
    // Toujours en train d'écrire la première réponse.
    expect((await h.call('messages.list', { conversationId: c.id })).map((m) => m.role)).toEqual(['user', 'assistant']);
    await h.call('chat.cancel', { conversationId: c.id });
    await h.generation.idle();
  });
});
