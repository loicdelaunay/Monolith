import { afterEach, describe, expect, it } from 'vitest';
import type { ServerResponse } from 'node:http';
import { mockProvider, standardStream, tempHarness, writeFragmented } from './helpers.ts';
import { ToolRegistry } from '../src/tools/registry.ts';
import type { ToolDefinition } from '../src/tools/types.ts';
import { lightestLevel } from '../src/generation/reasoning.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const tool = (name: string): ToolDefinition => ({ name, family: 'test', skill: 'test', description: name, parameters: { type: 'object' }, effects: [], target: () => ({ label: null, resources: [] }), execute: async () => ({ content: '' }) }) as unknown as ToolDefinition;

describe('préfixe des requêtes stable (cache des fournisseurs)', () => {
  it('outils : intégrés dans leur ordre, puis ceux des serveurs triés par nom quel que soit l’ordre de connexion', () => {
    const registry = new ToolRegistry([tool('read_file'), tool('bash')]);
    registry.register(tool('mcp__zeta__run'));
    registry.register(tool('mcp__alpha__query'));
    registry.register(tool('mcp__alpha__list'));
    const first = registry.all().map((t) => t.name);
    expect(first).toEqual(['read_file', 'bash', 'mcp__alpha__list', 'mcp__alpha__query', 'mcp__zeta__run']);
    // Reconnexion d'un serveur : ses outils ré-enregistrés ne changent pas de place.
    registry.unregister('mcp__alpha__');
    registry.register(tool('mcp__alpha__query'));
    registry.register(tool('mcp__alpha__list'));
    expect(registry.all().map((t) => t.name)).toEqual(first);
  });

  it('niveau de réflexion le plus économe déclaré pour les requêtes annexes', () => {
    const caps = (levels: string[], rejected: string[] = []) => ({ reasoningLevels: levels, reasoningSource: 'catalog', rejectedLevels: rejected, vision: null, tools: null }) as never;
    expect(lightestLevel(caps(['none', 'low', 'high']))).toBe('none');
    expect(lightestLevel(caps(['none', 'minimal', 'low'], ['none']))).toBe('minimal');
    expect(lightestLevel(caps(['low', 'medium', 'high', 'xhigh', 'max']))).toBe('low');
    expect(lightestLevel(caps(['high']))).toBe('auto');
    expect(lightestLevel(null)).toBe('auto');
  });

  it('titre automatique : réflexion réduite, conversation inchangée ; nouvel essai en Auto si le niveau est refusé', async () => {
    const bodies: Record<string, unknown>[] = [];
    let rejectNone = false;
    const mock = await mockProvider((_req, raw, res: ServerResponse) => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      bodies.push(body);
      if (rejectNone && body.reasoning_effort === 'none') {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." } }));
        return;
      }
      void writeFragmented(res, standardStream(JSON.stringify(body.messages).includes('titre court') ? 'Titre court' : 'Réponse.'), 50);
    });
    cleanups.push(mock.close);
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
    await h.call('providers.setModels', { id: p.id, models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: ['none', 'low', 'high'], reasoningSource: 'user', rejectedLevels: [], vision: null, tools: null } }] });
    await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: true } });

    const c = await h.call('conversations.create', { projectId: null });
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Bonjour' } });
    await h.generation.idle();
    await expect.poll(() => bodies.length).toBe(2);
    expect(bodies[0]!.reasoning_effort).toBeUndefined();
    expect(bodies[1]!.reasoning_effort).toBe('none');
    await expect.poll(async () => (await h.call('conversations.get', { id: c.id })).title).toBe('Titre court');

    // Niveau refusé par le fournisseur : le titre est quand même produit, en Auto.
    rejectNone = true;
    const d = await h.call('conversations.create', { projectId: null });
    await h.call('chat.send', { conversationId: d.id, input: { text: 'Salut' } });
    await h.generation.idle();
    await expect.poll(async () => (await h.call('conversations.get', { id: d.id })).title).toBe('Titre court');
    expect(bodies.at(-1)!.reasoning_effort).toBeUndefined();
  });
});
