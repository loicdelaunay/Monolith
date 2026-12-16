import { afterEach, describe, expect, it } from 'vitest';
import { selectableLevels, type ReasoningLevel } from '@monolith/contracts';
import { mockProvider, standardStream, tempHarness, writeFragmented } from './helpers.ts';
import { rulesDecision } from '../src/generation/runner.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

type Body = { model: string; reasoning_effort?: string; messages: { role: string; content: unknown }[] };
const caps = (levels: ReasoningLevel[]) => ({ reasoningLevels: levels, reasoningSource: 'user' as const, rejectedLevels: [], vision: null, tools: null });

/** Connexion principale (niveaux low/medium/high) et connexion de décision dont la réponse est donnée. */
async function setup(decision: string, opts: { mainLevels?: ReasoningLevel[]; dedicated?: boolean } = {}) {
  const main: Body[] = [];
  const decider: Body[] = [];
  const mainMock = await mockProvider((_req, raw, res) => {
    const body = JSON.parse(raw || '{}') as Body;
    if (String(body.messages[0]?.content).includes('Tu choisis le niveau de réflexion')) {
      decider.push(body);
      return writeFragmented(res, standardStream(decision), 50);
    }
    main.push(body);
    return writeFragmented(res, standardStream('Réponse.'), 50);
  });
  cleanups.push(mainMock.close);
  const deciderMock = await mockProvider((_req, raw, res) => {
    decider.push(JSON.parse(raw || '{}') as Body);
    return writeFragmented(res, standardStream(decision), 50);
  });
  cleanups.push(deciderMock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const p = await h.call('providers.create', { name: 'Principal', kind: 'openai-compatible', preset: 'custom', baseUrl: mainMock.url });
  await h.call('providers.setModels', { id: p.id, models: [{ id: 'gros', label: 'Gros', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: caps(opts.mainLevels ?? ['low', 'medium', 'high']) }] });
  const d = await h.call('providers.create', { name: 'Décision', kind: 'openai-compatible', preset: 'custom', baseUrl: deciderMock.url });
  await h.call('providers.setModels', { id: d.id, models: [{ id: 'petit', label: 'Petit', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: caps([]) }] });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'gros', autoNaming: false, ...(opts.dedicated === false ? {} : { smartReasoningProviderId: d.id, smartReasoningModel: 'petit' }) } });
  const c = await h.call('conversations.create', { projectId: null });
  await h.call('conversations.update', { id: c.id, patch: { providerId: p.id, model: 'gros', reasoningLevel: 'smart' } });
  const send = async (text: string) => {
    await h.call('chat.send', { conversationId: c.id, input: { text } });
    await h.generation.idle();
    return (await h.call('messages.list', { conversationId: c.id })).filter((m) => m.role === 'assistant').at(-1)!;
  };
  return { h, main, decider, send };
}

describe('réflexion « Auto intelligent »', () => {
  it('le modèle de décision choisit le niveau envoyé, enregistré avec la réponse', async () => {
    const { h, main, decider, send } = await setup('{"level": "high", "reason": "débogage en plusieurs étapes"}');
    // Le niveau choisi est annoncé à l'interface dès la décision, avant le premier mot de la réponse.
    const early: { level: string | undefined; streaming: boolean; text: number }[] = [];
    h.events.on('message.updated', ({ message }) => {
      if (message.role === 'assistant' && message.snapshot?.reasoning?.decided) early.push({ level: message.snapshot.reasoning.decided.level, streaming: message.status === 'streaming', text: message.parts.length });
    });
    const reply = await send('Pourquoi ce test échoue-t-il après la migration ?');
    expect(early[0]).toEqual({ level: 'high', streaming: true, text: 0 });
    expect(decider).toHaveLength(1);
    expect(decider[0]!.model).toBe('petit');
    expect(JSON.stringify(decider[0]!.messages)).toContain('low, medium, high');
    expect(main.map((b) => b.reasoning_effort)).toEqual(['high']);
    expect(reply.snapshot!.reasoning).toMatchObject({ requested: 'smart', sent: 'high', decided: { level: 'high', by: 'model', model: 'petit', reason: 'débogage en plusieurs étapes' } });
    expect((await h.call('usage.list', {})).some((u) => u.kind === 'reasoning' && u.model === 'petit')).toBe(true);
  });

  it('sans réponse exploitable, des règles simples décident', async () => {
    const { main, send } = await setup('je ne sais pas', { mainLevels: ['none', 'low', 'medium', 'high'] });
    const reply = await send('merci');
    expect(main.at(-1)!.reasoning_effort).toBe('none');
    expect(reply.snapshot!.reasoning!.decided).toMatchObject({ level: 'none', by: 'rules' });
  });

  it('modèle de la conversation par défaut ; sans niveaux connus, aucune décision', async () => {
    const own = await setup('{"level": "low", "reason": "question simple"}', { dedicated: false });
    await own.send('Quelle heure est-il à Tokyo ?');
    expect(own.decider[0]!.model).toBe('gros');
    expect(own.main.at(-1)!.reasoning_effort).toBe('low');

    const unknown = await setup('{"level": "high"}', { mainLevels: ['high'] });
    const reply = await unknown.send('Bonjour');
    expect(unknown.decider).toHaveLength(0);
    expect(unknown.main.at(-1)!.reasoning_effort).toBeUndefined();
    expect(reply.snapshot!.reasoning).toMatchObject({ requested: 'smart', sent: null, fallback: expect.stringContaining('inconnus') });
  });

  it('proposé seulement s’il y a au moins deux niveaux ; règles avec hystérésis', () => {
    expect(selectableLevels(caps(['high', 'low']))).toEqual(['auto', 'smart', 'low', 'high']);
    expect(selectableLevels(caps(['high']))).toEqual(['auto', 'high']);
    const levels: ReasoningLevel[] = ['low', 'medium', 'high', 'xhigh'];
    expect(rulesDecision(levels, 'Refactorise ce module et explique pourquoi :\n```ts\nconst a = 1;\n```', 0, true, null).level).toBe('high');
    // Un cran d'écart avec le niveau précédent : il est gardé (cache des fournisseurs).
    expect(rulesDecision(levels, 'Refactorise ce module et explique pourquoi :\n```ts\nconst a = 1;\n```', 0, true, 'xhigh').level).toBe('xhigh');
    expect(rulesDecision(levels, 'Et en anglais ?', 0, false, null).level).toBe('low');
  });
});
