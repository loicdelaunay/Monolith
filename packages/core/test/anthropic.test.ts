import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import type { MessagePart, ToolCallRecord } from '@monolith/contracts';
import { mockProvider, removeTempDir, tempHarness, writeFragmented } from './helpers.ts';
import { claudeLevels, claudeReasoning, claudeThinking, markStablePrefix, toClaude } from '../src/providers/anthropic.ts';
import type { ChatMessage } from '../src/providers/adapter.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const sse = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const yes = { supported: true };
const no = { supported: false };
const effortAll = { supported: true, low: yes, medium: yes, high: yes, xhigh: yes, max: yes };

/** Modèle du catalogue `/v1/models` (forme de l'API, capacités réduites aux champs lus). */
function model(id: string, thinking: { adaptive: boolean; enabled: boolean; disabled: boolean; between_tools: boolean }, effort: Record<string, unknown> = effortAll) {
  const t = Object.fromEntries(Object.entries(thinking).map(([k, v]) => [k, v ? yes : no]));
  return {
    type: 'model',
    id,
    display_name: id.replace('claude-', 'Claude '),
    created_at: '2026-11-01T00:00:00Z',
    lifecycle: 'active',
    max_input_tokens: 1_000_000,
    max_tokens: 128_000,
    capabilities: { image_input: yes, effort, thinking: { supported: true, types: t } },
  };
}

const OPUS_55 = model('claude-opus-5-5', { adaptive: true, enabled: false, disabled: false, between_tools: false });
const SONNET_55 = model('claude-sonnet-5-5', { adaptive: true, enabled: false, disabled: false, between_tools: true });
const HAIKU_45 = model('claude-haiku-4-5', { adaptive: false, enabled: true, disabled: true, between_tools: false }, { supported: false });

describe('API Claude : réflexion selon les capacités du modèle', () => {
  it('propose les niveaux déclarés par le catalogue', () => {
    expect(claudeLevels(claudeThinking(OPUS_55 as never, OPUS_55.id))).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(claudeLevels(claudeThinking(SONNET_55 as never, SONNET_55.id))).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(claudeLevels(claudeThinking(HAIKU_45 as never, HAIKU_45.id))).toEqual(['none', 'low', 'medium', 'high']);
    // Sans catalogue (passerelle) : règles documentées.
    expect(claudeLevels(claudeThinking(null, 'claude-opus-4-6'))).toEqual(['none', 'low', 'medium', 'high', 'max']);
    expect(claudeLevels(claudeThinking(null, 'claude-fable-5-2'))).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('traduit le niveau en `thinking` et `effort` acceptés par le modèle', () => {
    const opus = claudeThinking(OPUS_55 as never, OPUS_55.id);
    expect(claudeReasoning(null, opus, 64_000)).toEqual({ thinking: { type: 'adaptive', display: 'summarized' } });
    expect(claudeReasoning('high', opus, 64_000)).toEqual({ effort: 'high', thinking: { type: 'adaptive', display: 'summarized' } });
    expect(() => claudeReasoning('none', opus, 64_000)).toThrow(/ne peut pas être désactivée/);
    expect(claudeReasoning('none', claudeThinking(SONNET_55 as never, SONNET_55.id), 64_000)).toEqual({ thinking: { type: 'between_tools' } });
    const haiku = claudeThinking(HAIKU_45 as never, HAIKU_45.id);
    expect(claudeReasoning(null, haiku, 64_000)).toEqual({});
    expect(claudeReasoning('none', haiku, 64_000)).toEqual({ thinking: { type: 'disabled' } });
    expect(claudeReasoning('medium', haiku, 64_000)).toEqual({ thinking: { type: 'enabled', budget_tokens: 8192, display: 'summarized' } });
    // Budget toujours inférieur à la sortie maximale.
    expect(claudeReasoning('high', haiku, 4096)).toEqual({ thinking: { type: 'enabled', budget_tokens: 3072, display: 'summarized' } });
  });
});

describe('API Claude : historique', () => {
  it('réflexion sans empreinte : tour en cours seulement ; images d’outils dans leur résultat, sans pré-remplissage', () => {
    const thinking = (sig: string) => ({ claudeThinking: JSON.stringify([{ type: 'thinking', thinking: 'plan', signature: sig }]) });
    const r = toClaude(
      [
        { role: 'system', content: 'Consignes' },
        { role: 'user', content: 'Premier' },
        { role: 'assistant', content: 'Je lis.', toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: '{"path":"a"}', meta: thinking('ancien') }] },
        { role: 'tool', toolCallId: 'toolu_1', content: 'contenu' },
        { role: 'assistant', content: 'Fini.' },
        { role: 'user', content: 'Second' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call:2', name: 'browser_screenshot', arguments: '{}', meta: thinking('courant') }] },
        { role: 'tool', toolCallId: 'call:2', content: 'capture prise' },
        { role: 'user', content: [{ type: 'text', text: '[Image(s)]' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBOR' } }], toolImagesFor: ['call:2'] },
      ],
      true,
    );
    expect(r.system).toBe('Consignes');
    expect(r.replayed).toBe(1);
    expect(r.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user']);
    // Tour précédent : appel rejoué sans sa réflexion.
    expect(r.messages[1]!.content).toEqual([
      { type: 'text', text: 'Je lis.' },
      { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a' } },
    ]);
    // Résultat d'outil puis message suivant de l'utilisateur dans le même message.
    expect(r.messages[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'contenu' }]);
    // Tour en cours : réflexion signée avant l'appel ; identifiant d'un autre fournisseur assaini.
    expect(r.messages[5]!.content).toEqual([
      { type: 'thinking', thinking: 'plan', signature: 'courant' },
      { type: 'tool_use', id: 'call_2', name: 'browser_screenshot', input: {} },
    ]);
    expect(r.messages[6]!.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'call_2',
        content: [
          { type: 'text', text: 'capture prise' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } },
        ],
      },
    ]);
    // Historique terminé par l'assistant : relance explicite, jamais de pré-remplissage.
    const tail = toClaude([{ role: 'user', content: 'Q' }, { role: 'assistant', content: 'R' }], false);
    expect(tail.messages.at(-1)).toEqual({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
  });

  it('rejoue la réflexion des tours précédents tant que son préfixe est inchangé', () => {
    const seed = 'claude-opus-5-5|outils';
    const meta = (sig: string, prefix: string) => ({ claudeThinking: JSON.stringify([{ type: 'thinking', thinking: 'plan', signature: sig }]), claudePrefix: prefix });
    // Chaque réflexion porte l'empreinte de la requête qui l'a produite.
    const base: ChatMessage[] = [
      { role: 'system', content: 'Consignes' },
      { role: 'user', content: 'Premier' },
    ];
    const call1: ChatMessage = { role: 'assistant', content: 'Je lis.', toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: '{"path":"a"}', meta: meta('s1', toClaude(base, true, seed).prefixKey) }] };
    const round2 = [...base, call1, { role: 'tool', toolCallId: 'toolu_1', content: 'contenu a' } as ChatMessage];
    const call2: ChatMessage = { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_2', name: 'read_file', arguments: '{"path":"b"}', meta: meta('s2', toClaude(round2, true, seed).prefixKey) }] };
    const history: ChatMessage[] = [...round2, call2, { role: 'tool', toolCallId: 'toolu_2', content: 'contenu b' }, { role: 'assistant', content: 'Fini.' }, { role: 'user', content: 'Second' }];

    // Préfixe intact : la réflexion du tour précédent est rejouée telle quelle (le cache reste valide).
    const intact = toClaude(history, true, seed);
    expect(intact.replayed).toBe(2);
    expect(intact.messages[1]!.content).toEqual([
      { type: 'thinking', thinking: 'plan', signature: 's1' },
      { type: 'text', text: 'Je lis.' },
      { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a' } },
    ]);
    expect((intact.messages[3]!.content as { type: string }[]).map((b) => b.type)).toEqual(['thinking', 'tool_use']);
    // Instructions (compactage), outils ou modèle changés : plus rien n'est rejoué.
    expect(toClaude([{ role: 'system', content: 'Consignes + résumé' }, ...history.slice(1)], true, seed).replayed).toBe(0);
    expect(toClaude(history, true, 'autre-modèle').replayed).toBe(0);
    // Résultat modifié entre les deux appels : le second bloc est invalide, le premier ne peut pas être gardé seul.
    const edited = history.map((m) => (m.role === 'tool' && m.toolCallId === 'toolu_1' ? { ...m, content: 'contenu a (modifié)' } : m));
    expect(toClaude(edited, true, seed).replayed).toBe(0);
    // Modification après les deux blocs : ils restent valides.
    const later = history.map((m) => (m.content === 'Fini.' ? { ...m, content: 'Terminé.' } : m));
    expect(toClaude(later, true, seed).replayed).toBe(2);
    // Réflexion désactivée : rien n'est rejoué.
    expect(toClaude(history, false, seed).replayed).toBe(0);
  });

  it('cache longue durée sur la fin des deux dernières réponses terminées, jamais sur le dernier bloc', () => {
    const r = toClaude(
      [
        { role: 'user', content: 'Q1' },
        { role: 'assistant', content: 'R1' },
        { role: 'user', content: 'Q2' },
        { role: 'assistant', content: 'Je lis.', toolCalls: [{ id: 't1', name: 'read_file', arguments: '{}' }] },
        { role: 'tool', toolCallId: 't1', content: 'ok' },
        { role: 'assistant', content: 'R2' },
        { role: 'user', content: 'Q3' },
        { role: 'assistant', content: 'R3' },
        { role: 'user', content: 'Q4' },
      ],
      false,
    );
    expect(markStablePrefix(r.messages)).toBe(2);
    const marked = r.messages.flatMap((m) => (m.content as { type: string; text?: string; cache_control?: unknown }[]).filter((b) => b.cache_control).map((b) => [m.role, b.text, b.cache_control]));
    expect(marked).toEqual([
      ['assistant', 'R2', { type: 'ephemeral', ttl: '1h' }],
      ['assistant', 'R3', { type: 'ephemeral', ttl: '1h' }],
    ]);
    // Premier tour : aucune réponse terminée à marquer.
    expect(markStablePrefix(toClaude([{ role: 'user', content: 'Q' }], false).messages)).toBe(0);
  });
});

describe('API Claude (SDK officiel)', () => {
  it('catalogue, outils en flux, réflexion rejouée au tour suivant et consommation', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'mh-claude-'));
    cleanups.push(() => removeTempDir(folder));
    writeFileSync(join(folder, 'README.md'), '# Projet Claude\n');
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    const project = await h.call('projects.create', { name: 'P' });
    await h.call('projects.addFolder', { id: project.id, path: folder });

    let n = 0;
    const mock = await mockProvider((req, raw, res: ServerResponse) => {
      if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(req.url.startsWith('/v1/models/') ? OPUS_55 : { data: [OPUS_55, { ...HAIKU_45, id: 'claude-old', lifecycle: 'retired' }], has_more: false, first_id: OPUS_55.id, last_id: OPUS_55.id }));
        return;
      }
      n++;
      const start = (usage: Record<string, number>) => sse('message_start', { message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage } });
      const reply = (text: string) =>
        sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
        sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) +
        sse('content_block_stop', { index: 0 }) +
        sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null, stop_details: null }, usage: { output_tokens: 8 } }) +
        sse('message_stop', {});
      if (String(raw).includes('[Demande de Monolith')) return void writeFragmented(res, start({ input_tokens: 30, output_tokens: 1, cache_read_input_tokens: 200, cache_creation_input_tokens: 0 }) + reply('RÉSUMÉ : README lu'), 13);
      const payload =
        n === 1
          ? start({ input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 }) +
            sse('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }) +
            sse('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Je dois lire le README.' } }) +
            sse('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig-abc' } }) +
            sse('content_block_stop', { index: 0 }) +
            sse('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }) +
            sse('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Je regarde.' } }) +
            sse('content_block_stop', { index: 1 }) +
            sse('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_01', name: 'read_file', input: {} } }) +
            sse('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"path": "REA' } }) +
            sse('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: 'DME.md"}' } }) +
            sse('content_block_stop', { index: 2 }) +
            sse('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null, stop_details: null }, usage: { output_tokens: 30, output_tokens_details: { thinking_tokens: 12 } } }) +
            sse('message_stop', {})
          : start({ input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 140, cache_creation_input_tokens: 0 }) +
            ': ping\n\n' +
            sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
            sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Le README contient un titre.' } }) +
            sse('content_block_stop', { index: 0 }) +
            sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null, stop_details: null }, usage: { output_tokens: 8 } }) +
            sse('message_stop', {});
      void writeFragmented(res, payload, 13);
    });
    cleanups.push(mock.close);

    const p = await h.call('providers.create', { name: 'Claude', kind: 'anthropic', preset: 'anthropic', baseUrl: mock.url, apiKey: 'sk-ant-test-key' });
    const catalog = await h.call('providers.fetchCatalog', { id: p.id });
    expect(catalog.map((m) => m.id)).toEqual(['claude-opus-5-5']);
    expect(catalog[0]).toMatchObject({ label: 'Claude opus-5-5', contextWindow: 1_000_000, maxOutputTokens: 128_000, capabilities: { reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'], vision: true, tools: true } });
    await h.call('providers.setModels', { id: p.id, models: catalog.map((m) => ({ ...m, enabled: true, source: 'catalog' as const })) });
    const c = await h.call('conversations.create', { projectId: project.id });
    await h.call('conversations.update', { id: c.id, patch: { providerId: p.id, model: 'claude-opus-5-5', mode: 'agent', agentMode: 'execute', reasoningLevel: 'high' } });
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Lis le README' } });
    await h.generation.idle();

    const msg = (await h.call('messages.list', { conversationId: c.id })).filter((m) => m.role === 'assistant').at(-1)!;
    expect(msg.status).toBe('complete');
    expect(msg.parts.find((x) => x.type === 'reasoning')).toMatchObject({ text: 'Je dois lire le README.' });
    const call = msg.parts.find((x): x is Extract<MessagePart, { type: 'tool' }> => x.type === 'tool')!.call as ToolCallRecord;
    expect(call).toMatchObject({ id: 'toolu_01', name: 'read_file', status: 'done', arguments: '{"path": "README.md"}' });
    expect(JSON.parse(call.meta!.claudeThinking!)).toEqual([{ type: 'thinking', thinking: 'Je dois lire le README.', signature: 'sig-abc' }]);
    expect(msg.parts.at(-1)).toMatchObject({ type: 'text', text: 'Le README contient un titre.' });
    // Entrées : non mises en cache + écrites + lues dans le cache.
    expect(msg.usage).toMatchObject({ inputTokens: 290, outputTokens: 38, cachedInputTokens: 140, reasoningTokens: 12, estimated: false });

    const chats = mock.requests.filter((r) => r.path === '/v1/messages');
    expect(chats).toHaveLength(2);
    expect(chats[0]!.headers.authorization).toBe('Bearer sk-ant-test-key');
    expect(chats[0]!.headers['anthropic-version']).toBeTruthy();
    type Body = { model: string; max_tokens: number; system: { type: string; text: string; cache_control: unknown }[]; stream: boolean; temperature?: number; cache_control: unknown; thinking: Record<string, unknown>; output_config: unknown; tools: Record<string, unknown>[]; messages: { role: string; content: Record<string, unknown>[] }[] };
    const first = chats[0]!.body as Body;
    // Réglage de réflexion identique à chaque requête (un changement invaliderait le cache de l'historique).
    const binding = { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } };
    expect(first).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 128_000, stream: true, cache_control: { type: 'ephemeral' }, thinking: binding, output_config: { effort: 'high' } });
    expect(first.temperature).toBeUndefined();
    // Outils et système en cache longue durée.
    expect(first.system).toEqual([{ type: 'text', text: expect.stringContaining('Monolith Harness'), cache_control: { type: 'ephemeral', ttl: '1h' } }]);
    expect(first.tools.find((x) => x.name === 'read_file')).toMatchObject({ eager_input_streaming: true, input_schema: { type: 'object' } });
    expect(chats[0]!.headers['anthropic-beta']).toContain('thinking-binding-controls-2026-08-01');
    // Étape suivante : réflexion signée rejouée avant l'appel, écartée par l'API si l'historique a changé.
    const second = chats[1]!.body as Body;
    expect(second.thinking).toEqual(binding);
    expect(chats[1]!.headers['anthropic-beta']).toContain('thinking-binding-controls-2026-08-01');
    const assistant = second.messages.find((m) => m.role === 'assistant')!;
    expect(assistant.content.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use']);
    expect(assistant.content[0]).toEqual({ type: 'thinking', thinking: 'Je dois lire le README.', signature: 'sig-abc' });
    expect(assistant.content[2]).toMatchObject({ id: 'toolu_01', input: { path: 'README.md' } });
    expect(second.messages.at(-1)!.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_01' });

    // Tour suivant de l'utilisateur : l'historique déjà envoyé est repris à l'identique, réflexion comprise
    // (sinon tout le tour précédent serait relu hors cache), et la réponse terminée passe en cache 1 h.
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Merci, et ensuite ?' } });
    await h.generation.idle();
    const next = mock.requests.map((r) => r.body as Body).find((b) => b?.messages && JSON.stringify(b.messages).includes('Merci, et ensuite'))!;
    expect(next.messages.slice(0, second.messages.length).map((m) => m.content.map(({ cache_control: _, ...b }) => b))).toEqual(second.messages.map((m) => m.content));
    expect(next.system).toEqual(first.system);
    const answer = next.messages.at(-2)!;
    expect(answer.content.at(-1)).toEqual({ type: 'text', text: 'Le README contient un titre.', cache_control: { type: 'ephemeral', ttl: '1h' } });
    expect(next.messages.at(-1)!.content.at(-1)!.cache_control).toBeUndefined();

    // Titre automatique : requête ponctuelle, sans écriture en cache, à l'effort le plus bas du modèle.
    await expect.poll(() => mock.requests.some((r) => JSON.stringify(r.body ?? '').includes('titre court'))).toBe(true);
    const naming = mock.requests.map((r) => r.body as Body).find((b) => JSON.stringify(b ?? '').includes('titre court'))!;
    expect(naming.cache_control).toBeUndefined();
    expect(naming.system[0]!.cache_control).toBeUndefined();
    expect(naming.output_config).toEqual({ effort: 'low' });

    // Compactage après une pause de 10 minutes : la demande de résumé suit la conversation (mêmes système,
    // outils, réflexion et historique) et relit les points de cache 1 h déjà écrits, sans en écrire de
    // nouveaux (le résumé change les instructions) ni marquer la fin de requête, expirée.
    await h.call('settings.update', { chat: { compactKeepTurns: 1 } });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000);
    try {
      expect(await h.call('conversations.compact', { id: c.id })).toMatchObject({ summary: 'RÉSUMÉ : README lu' });
    } finally {
      vi.restoreAllMocks();
    }
    const fork = mock.requests.map((r) => r.body as Body).find((b) => JSON.stringify(b ?? '').includes('[Demande de Monolith'))!;
    expect(fork.system).toEqual(next.system);
    expect(fork.tools).toEqual(next.tools);
    expect(fork.thinking).toEqual(binding);
    expect(fork.output_config).toEqual(next.output_config);
    expect(fork.cache_control).toBeUndefined();
    expect(fork.messages.slice(0, next.messages.length)).toEqual(next.messages.map((m, i) => (i === next.messages.length - 1 ? { ...m, content: m.content.map(({ cache_control: _, ...b }) => b) } : m)));
    const marks = fork.messages.flatMap((m) => m.content.filter((b) => b.cache_control).map((b) => b.text));
    expect(marks).toEqual(['Le README contient un titre.']);
    expect(fork.messages.at(-1)!.content.at(-1)!.text).toContain('« Merci, et ensuite ? »');
  });

  it('erreurs de l’API : clé refusée, surcharge réessayée', async () => {
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    let n = 0;
    const mock = await mockProvider((req, _raw, res: ServerResponse) => {
      if (req.url?.startsWith('/v1/models')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      n++;
      if (n === 1) {
        res.writeHead(529, { 'content-type': 'application/json', 'retry-after': '0' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
        return;
      }
      void writeFragmented(
        res,
        sse('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }) +
          sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
          sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Bonjour.' } }) +
          sse('content_block_stop', { index: 0 }) +
          sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } }) +
          sse('message_stop', {}),
      );
    });
    cleanups.push(mock.close);
    const p = await h.call('providers.create', { name: 'Claude', kind: 'anthropic', preset: 'anthropic', baseUrl: mock.url, apiKey: 'sk-ant-bad' });
    const test = await h.call('providers.test', { providerId: p.id, kind: 'anthropic', baseUrl: mock.url });
    expect(test).toMatchObject({ ok: false, status: 401, code: 'provider_auth', message: 'invalid x-api-key' });

    await h.call('providers.setModels', { id: p.id, models: [{ id: 'claude-x', label: 'Claude X', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null } }] });
    const project = await h.call('projects.create', { name: 'P' });
    const c = await h.call('conversations.create', { projectId: project.id });
    await h.call('conversations.update', { id: c.id, patch: { providerId: p.id, model: 'claude-x' } });
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Salut' } });
    await h.generation.idle();
    const msg = (await h.call('messages.list', { conversationId: c.id })).filter((m) => m.role === 'assistant').at(-1)!;
    expect(msg.status).toBe('complete');
    expect(msg.parts.at(-1)).toMatchObject({ type: 'text', text: 'Bonjour.' });
    expect(n).toBe(2);
  });
});
