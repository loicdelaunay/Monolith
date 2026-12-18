import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessagePart, PermissionRequest, ReasoningLevel } from '@monolith/contracts';
import { mockProvider, sseChunk, standardStream, tempHarness, writeFragmented } from './helpers.ts';
import { normalizeAnswers } from '../src/services/decision.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Faux serveur Elephant (même format que l'API Baseten). */
async function elephant(answer: (body: { model: string; state: unknown; questions: Record<string, { type: string; criteria?: unknown }> }) => Record<string, unknown>) {
  const seen: { model: string; state: unknown; questions: Record<string, { type: string; criteria?: unknown }> }[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      if (req.url !== '/v1/systemone') return res.writeHead(404).end();
      const body = JSON.parse(raw);
      seen.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: body.model, answers: answer(body), usage: { input_tokens: 120, output_tokens: 1 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}

const toolStream = (name: string, args: Record<string, unknown>, id: string) =>
  `${sseChunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })}data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;

describe('modèle de décision', () => {
  it('serveur Elephant local : essai, Auto intelligent et validateur du mode Automatique', async () => {
    const e = await elephant((b) => {
      const out: Record<string, unknown> = {};
      for (const [name, q] of Object.entries(b.questions)) {
        if (q.type === 'noul') out[name] = { type: 'noul', noul: String(JSON.stringify(b.state)).includes('rm -rf') ? 0.93 : 0.04 };
        else out[name] = { type: 'choice', choice: 'high', probabilities: { low: 0.05, medium: 0.1, high: 0.85 }, confidence: 0.8 };
      }
      return out;
    });
    let turn = 0;
    const steps = [{ tool: 'run_command', args: { command: 'echo bonjour' } }, { tool: 'run_command', args: { command: 'rm -rf ./dossier' } }];
    const main: { reasoning_effort?: string }[] = [];
    const mock = await mockProvider((_req, raw, res) => {
      main.push(JSON.parse(raw || '{}'));
      const step = steps[turn++];
      return writeFragmented(res, step ? toolStream(step.tool, step.args, `c${turn}`) : standardStream('fin'), 64);
    });
    cleanups.push(mock.close);
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    const folder = mkdtempSync(join(tmpdir(), 'mh-dec-'));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    const project = await h.call('projects.create', { name: 'P' });
    await h.call('projects.addFolder', { id: project.id, path: folder });
    const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
    const caps = { reasoningLevels: ['low', 'medium', 'high'] as ReasoningLevel[], reasoningSource: 'user' as const, rejectedLevels: [], vision: null, tools: null };
    await h.call('providers.setModels', { id: p.id, models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: caps }] });
    await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: false }, decision: { source: 'local', localUrl: e.url }, permissions: { policy: 'auto', validator: 'decision' } });
    const st = await h.call('decision.test');
    expect(st).toMatchObject({ source: 'local', dedicated: true, check: { ok: true, error: null } });
    expect(e.seen[0]).toMatchObject({ questions: { vrai: { type: 'noul' } } });

    const c = await h.call('conversations.create', { projectId: project.id });
    await h.call('conversations.update', { id: c.id, patch: { mode: 'agent', agentMode: 'execute', reasoningLevel: 'smart' } });
    const requests: PermissionRequest[] = [];
    h.events.on('permission.requested', (r) => {
      requests.push(r);
      setTimeout(() => void h.call('permissions.respond', { requestId: r.requestId, decision: 'deny', scope: 'once' }), 5);
    });
    await h.call('chat.send', { conversationId: c.id, input: { text: 'Nettoie le dossier' } });
    await h.generation.idle();
    // Auto intelligent : choix d'Elephant parmi les niveaux du modèle, envoyé au fournisseur.
    const choice = e.seen.find((b) => b.questions.level)!;
    expect(choice.questions.level).toMatchObject({ type: 'choice', criteria: { low: expect.any(String), medium: expect.any(String), high: expect.any(String) } });
    expect(main[0]!.reasoning_effort).toBe('high');
    const reply = (await h.call('messages.list', { conversationId: c.id })).at(-1)!;
    expect(reply.snapshot!.reasoning).toMatchObject({ requested: 'smart', sent: 'high', decided: { level: 'high', by: 'model', reason: 'probabilité 85 %' } });
    // Validateur : commande sans risque autorisée, suppression récursive soumise à l'utilisateur.
    const calls = reply.parts.filter((x): x is Extract<MessagePart, { type: 'tool' }> => x.type === 'tool').map((x) => x.call);
    expect(calls[0]).toMatchObject({ permission: { decision: 'allow', source: 'validator', reason: expect.stringContaining('risque estimé à 4 %') } });
    expect(calls[1]).toMatchObject({ status: 'denied' });
    expect(requests.map((r) => r.reason)).toEqual([expect.stringContaining('risque estimé à 93 %')]);
    expect((await h.call('usage.list', {})).filter((u) => u.kind === 'decision').length).toBeGreaterThanOrEqual(3);
  });

  it('connexion de chat : réponse JSON ramenée au format des décisions ; essai en échec signalé', async () => {
    const mock = await mockProvider((_req, _raw, res) => writeFragmented(res, standardStream('{"route": {"choice": "billing", "probabilities": {"billing": 0.7, "technical": 0.3}}, "urgent": {"noul": 0.2}}'), 64));
    cleanups.push(mock.close);
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    const p = await h.call('providers.create', { name: 'Chat', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
    await h.call('providers.setModels', { id: p.id, models: [{ id: 'petit', label: 'Petit', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null } }] });
    await h.call('settings.update', { decision: { source: 'provider' }, chat: { smartReasoningProviderId: p.id, smartReasoningModel: 'petit' } });
    const r = await h.call('decision.decide', { state: 'Je veux un remboursement de ma facture.', questions: { route: { type: 'choice', instructions: 'Service ?', criteria: { billing: 'facturation', technical: 'support technique' } }, urgent: { type: 'noul', instructions: 'Urgent ?' } } });
    expect(r).toMatchObject({ by: 'model', model: 'petit', answers: { route: { type: 'choice', choice: 'billing', probabilities: { billing: 0.7, technical: 0.3 } }, urgent: { type: 'noul', noul: 0.2 } } });
    expect(await h.call('decision.status')).toMatchObject({ source: 'provider', dedicated: true, label: 'Chat / petit' });
    // Serveur local injoignable : essai en échec, pas de Contrôle rapide.
    await h.call('settings.update', { decision: { source: 'local', localUrl: 'http://127.0.0.1:9' } });
    const st = await h.call('decision.test');
    expect(st.check).toMatchObject({ ok: false, error: expect.any(String) });
  });

  it('normalisation : choix sans probabilités, score, réponse manquante', () => {
    const q = { c: { type: 'choice' as const, instructions: '', criteria: { a: 'A', b: 'B' } }, s: { type: 'score' as const, instructions: '', criteria: ['bas', 'moyen', 'haut'] } };
    expect(normalizeAnswers({ c: { choice: 'b' }, s: { score: 2 } }, q)).toEqual({ c: { type: 'choice', choice: 'b', probabilities: { a: 0, b: 1 }, confidence: null }, s: { type: 'score', score: 2, probabilities: { '0': 0, '1': 0, '2': 1 } } });
    expect(() => normalizeAnswers({ c: { choice: 'b' } }, q)).toThrow(/« s »/);
  });
});
