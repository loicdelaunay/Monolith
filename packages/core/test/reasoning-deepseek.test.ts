import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REASONING_PRESETS, sortLevels } from '@monolith/contracts';
import { mockProvider, sseChunk, tempHarness, writeFragmented } from './helpers.ts';
import { documentedLevels } from '../src/generation/reasoning.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Body = { reasoning_effort?: string; tools?: unknown[]; messages: { role: string; content: unknown; reasoning_content?: string; tool_calls?: unknown[] }[] };
const done = (reason: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`;

/** Tour d'outils puis réponse, avec la réflexion transmise en `reasoning_content` comme DeepSeek. */
async function setup(kind: 'deepseek' | 'openai-compatible') {
  const folder = mkdtempSync(join(tmpdir(), 'mh-ds-'));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'README.md'), '# Projet\n');
  const bodies: Body[] = [];
  const mock = await mockProvider((req, raw, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }));
      return;
    }
    const body = JSON.parse(raw || '{}') as Body;
    bodies.push(body);
    const tools = body.messages.filter((m) => m.role === 'tool').length;
    if (tools === 0) return writeFragmented(res, sseChunk({ reasoning_content: 'Je dois lire le README.' }) + sseChunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] }) + done('tool_calls'), 60);
    return writeFragmented(res, sseChunk({ reasoning_content: 'Le titre suffit.' }) + sseChunk({ content: 'Le README a un titre.' }) + done('stop'), 60);
  });
  cleanups.push(mock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const project = await h.call('projects.create', { name: 'P' });
  await h.call('projects.addFolder', { id: project.id, path: folder });
  const p = await h.call('providers.create', { name: 'DS', kind, preset: kind === 'deepseek' ? 'deepseek' : 'custom', baseUrl: mock.url, apiKey: 'sk-test' });
  const catalog = await h.call('providers.fetchCatalog', { id: p.id });
  await h.call('providers.setModels', { id: p.id, models: catalog.map((m) => ({ ...m, enabled: true, source: 'catalog' as const })) });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'deepseek-v4-pro', autoNaming: false }, permissions: { policy: 'allow_all' } });
  const c = await h.call('conversations.create', { projectId: project.id });
  await h.call('conversations.update', { id: c.id, patch: { mode: 'agent', agentMode: 'execute', reasoningLevel: 'max' } });
  return { h, c, bodies, catalog };
}

describe('DeepSeek : réflexion', () => {
  it('niveaux documentés de V4 et effort envoyé en reasoning_effort', async () => {
    expect(documentedLevels('deepseek', 'deepseek-v4-pro')).toEqual(['none', 'low', 'high', 'max']);
    expect(documentedLevels('deepseek', 'deepseek-flash')).toEqual(['none', 'low', 'high', 'max']);
    const { h, c, bodies, catalog } = await setup('deepseek');
    expect(catalog.find((m) => m.id === 'deepseek-v4-pro')!.capabilities).toMatchObject({ reasoningLevels: ['none', 'low', 'high', 'max'], reasoningSource: 'documented' });
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Lis le README' } });
    await h.generation.idle();
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(['max', 'max']);
  });

  it('renvoie la réflexion de chaque réponse quand la requête a des outils (sinon DeepSeek répond 400)', async () => {
    const { h, c, bodies } = await setup('deepseek');
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Lis le README' } });
    await h.generation.idle();
    const step = bodies[1]!.messages.find((m) => m.role === 'assistant')!;
    expect(step).toMatchObject({ reasoning_content: 'Je dois lire le README.', tool_calls: [expect.objectContaining({ id: 'c1' })] });
    // Tour suivant : la réponse finale du tour précédent garde aussi sa réflexion.
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Merci' } });
    await h.generation.idle();
    const next = bodies.at(-1)!;
    const replies = next.messages.filter((m) => m.role === 'assistant');
    expect(replies.map((m) => m.reasoning_content)).toEqual(['Je dois lire le README.', 'Le titre suffit.']);
  });

  it('ne l’envoie pas aux autres fournisseurs compatibles OpenAI', async () => {
    const { h, c, bodies } = await setup('openai-compatible');
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Lis le README' } });
    await h.generation.idle();
    expect(bodies[1]!.messages.some((m) => 'reasoning_content' in m)).toBe(false);
  });
});

describe('ordre des niveaux de réflexion', () => {
  it('du moins élevé au plus élevé, partout', async () => {
    expect(sortLevels(['max', 'low', 'none', 'high', 'auto', 'low', 'minimal', 'xhigh', 'medium'])).toEqual(['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    for (const p of REASONING_PRESETS) expect(p.levels).toEqual(sortLevels(p.levels));
    // Niveaux saisis dans le désordre (ou enregistrés par une version précédente) : rendus triés.
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const p = await t.harness.call('providers.create', { name: 'X', kind: 'openai-compatible', preset: 'custom', baseUrl: 'http://127.0.0.1:9' });
    const saved = await t.harness.call('providers.setModels', {
      id: p.id,
      models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: ['high', 'none', 'low'], reasoningSource: 'user', rejectedLevels: ['high', 'low'], vision: null, tools: null } }],
    });
    expect(saved.models[0]!.capabilities).toMatchObject({ reasoningLevels: ['none', 'low', 'high'], rejectedLevels: ['low', 'high'] });
  });
});
