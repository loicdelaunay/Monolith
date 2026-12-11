import { afterEach, describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mockProvider, sseChunk, tempHarness, writeFragmented } from './helpers.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Body = { model: string; tools?: unknown[]; messages: { role: string; content: unknown }[] };
type Usage = { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens: number } };

function end(usage: Usage, reason = 'stop'): string {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`;
}

function stream(text: string, usage: Usage): string {
  let out = '';
  for (const piece of text.match(/.{1,5}/gs) ?? []) out += sseChunk({ content: piece });
  return out + end(usage);
}

const isFork = (b: Body) => JSON.stringify(b.messages.at(-1)?.content ?? '').includes('[Demande de Monolith');
const isTranscript = (b: Body) => String(b.messages[0]?.content ?? '').includes('Tu résumes');

/**
 * Fournisseur fictif compatible OpenAI. `cached` : part de l'entrée annoncée comme relue en cache.
 * `forkTool` : la demande de résumé dans la conversation répond par un appel d'outil.
 */
async function setup(opts: { cached: number; prompt?: (n: number) => number; forkTool?: boolean; threshold?: number }) {
  let n = 0;
  const mock = await mockProvider(async (_req: IncomingMessage, raw, res: ServerResponse) => {
    const body = JSON.parse(raw || '{}') as Body;
    if (isTranscript(body)) return writeFragmented(res, stream('RÉSUMÉ TRANSCRIPTION', { prompt_tokens: 300, completion_tokens: 5 }), 50);
    if (isFork(body)) {
      if (opts.forkTool) return writeFragmented(res, sseChunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }) + end({ prompt_tokens: 1000, completion_tokens: 5 }, 'tool_calls'), 50);
      return writeFragmented(res, stream('RÉSUMÉ CACHE', { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 900 } }), 50);
    }
    n++;
    const prompt = opts.prompt?.(n) ?? 1000;
    return writeFragmented(res, stream(`Réponse ${n}`, { prompt_tokens: prompt, completion_tokens: 20, prompt_tokens_details: { cached_tokens: Math.round(prompt * opts.cached) } }), 50);
  });
  cleanups.push(mock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
  await h.call('providers.setModels', {
    id: p.id,
    models: [{ id: 'm', label: 'm', enabled: true, contextWindow: 128_000, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null } }],
  });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: false, compactKeepTurns: 1, compactThreshold: opts.threshold ?? 80 } });
  const c = await h.call('conversations.create', { projectId: null });
  const send = async (text: string) => {
    await h.call('chat.send', { conversationId: c.id, input: { text } });
    await h.generation.idle();
  };
  const bodies = () => mock.requests.map((r) => r.body as Body).filter((b) => b?.messages);
  const chats = () => bodies().filter((b) => !isFork(b) && !isTranscript(b));
  return { h, c, send, bodies, chats };
}

describe('compactage depuis le cache de la conversation', () => {
  it('demande le résumé à la suite de la dernière requête quand son cache a été relu', async () => {
    const { h, c, send, bodies, chats } = await setup({ cached: 0.9 });
    for (const t of ['un', 'deux', 'trois']) await send(t);
    const last = chats().at(-1)!;

    const compaction = await h.call('conversations.compact', { id: c.id });
    expect(compaction).toMatchObject({ summary: 'RÉSUMÉ CACHE', trigger: 'manual' });
    expect(bodies().some(isTranscript)).toBe(false);
    const fork = bodies().find(isFork)!;
    // Même modèle, mêmes instructions, même historique : le fournisseur relit son cache.
    expect(fork.model).toBe(last.model);
    expect(fork.messages.slice(0, last.messages.length)).toEqual(last.messages);
    expect(fork.messages.slice(last.messages.length).map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(fork.messages.at(-1)!.content).toContain('situés avant le message de l’utilisateur qui commence par « trois »');
    // Consommation comptée comme un compactage, avec la part relue en cache.
    const usage = (await h.call('usage.list', {})).find((u) => u.kind === 'compaction')!;
    expect(usage).toMatchObject({ inputTokens: 1000, cachedInputTokens: 900 });
    // Le résumé remplace les échanges compactés dans les instructions de la requête suivante.
    await send('quatre');
    const after = chats().at(-1)!;
    expect(String(after.messages[0]!.content)).toContain('RÉSUMÉ CACHE');
    expect(after.messages.slice(1).map((m) => m.content)).toEqual(['trois', 'Réponse 3', 'quatre']);
  });

  it('compacte automatiquement avant l’envoi en reprenant la requête précédente', async () => {
    const { h, c, send, bodies, chats } = await setup({ cached: 0.9, prompt: (n) => (n === 1 ? 2_000 : 110_000) });
    await send('un');
    await send('deux');
    const previous = chats().at(-1)!;
    await send('trois');
    expect(await h.call('compactions.list', { conversationId: c.id })).toMatchObject([{ summary: 'RÉSUMÉ CACHE', trigger: 'auto' }]);
    const fork = bodies().find(isFork)!;
    expect(fork.messages.slice(0, previous.messages.length)).toEqual(previous.messages);
    // Réponse précédente et nouveau message (conservé, non résumé), puis la demande de résumé.
    expect(fork.messages.slice(previous.messages.length).map((m) => [m.role, typeof m.content === 'string' && !isFork({ ...fork, messages: [m] }) ? m.content : 'demande'])).toEqual([
      ['assistant', 'Réponse 2'],
      ['user', 'trois'],
      ['user', 'demande'],
    ]);
    expect(fork.messages.at(-1)!.content).toContain('« trois »');
    expect(chats().at(-1)!.messages.slice(1).map((m) => m.content)).toEqual(['trois']);
  });

  it('résume la transcription quand le cache n’a pas été relu', async () => {
    const { h, c, send, bodies } = await setup({ cached: 0 });
    for (const t of ['un', 'deux']) await send(t);
    expect(await h.call('conversations.compact', { id: c.id })).toMatchObject({ summary: 'RÉSUMÉ TRANSCRIPTION' });
    expect(bodies().some(isFork)).toBe(false);
  });

  it('résume la transcription quand les instructions ont changé depuis la dernière requête', async () => {
    const { h, c, send, bodies } = await setup({ cached: 0.9 });
    for (const t of ['un', 'deux']) await send(t);
    await h.call('settings.update', { chat: { customInstructions: 'Réponds en vers.' } });
    expect(await h.call('conversations.compact', { id: c.id })).toMatchObject({ summary: 'RÉSUMÉ TRANSCRIPTION' });
    expect(bodies().some(isFork)).toBe(false);
  });

  it('revient à la transcription si le modèle appelle un outil au lieu de résumer', async () => {
    const { h, c, send, bodies } = await setup({ cached: 0.9, forkTool: true });
    for (const t of ['un', 'deux']) await send(t);
    expect(await h.call('conversations.compact', { id: c.id })).toMatchObject({ summary: 'RÉSUMÉ TRANSCRIPTION' });
    expect(bodies().filter(isFork)).toHaveLength(1);
    expect(bodies().filter(isTranscript)).toHaveLength(1);
  });
});
