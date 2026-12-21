// Mesure du moteur seul (sans interface) : agents en parallèle qui lisent des fichiers, faux fournisseur local.
// Relève le temps passé à enregistrer les réponses et le retard de la boucle d'événements (un retard
// du moteur = une application qui ne répond plus). Profil isolé, jamais le profil réel.
// Usage : npm run perf:engine [-- agents outils]   (sans arguments : 1 × 100 puis 6 × 60)
import { FileProtector, Harness, silentLogger } from '@monolith/core';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const [a, b] = process.argv.slice(2).map(Number);
const cases = a && b ? [[a, b]] : [[1, 100], [6, 60]];

for (const [agents, rounds] of cases as [number, number][]) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-perf-engine-'));
  mkdirSync(join(dir, 'src'));
  for (let i = 0; i < 40; i++) writeFileSync(join(dir, 'src', `f${i}.ts`), `const v${i} = calcul(${i}); // ligne de code\n`.repeat(400));
  // Un appel read_file par tour, puis la réponse finale.
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const done = (JSON.parse(body) as { messages: { role: string }[] }).messages.filter((m) => m.role === 'tool').length;
      const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (done < rounds) {
        send({ content: `Tour ${done}. ` });
        send({ tool_calls: [{ index: 0, id: `c${done}`, function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'src', `f${done % 40}.ts`) }) } }] });
        send({}, 'tool_calls');
      } else {
        send({ content: 'Terminé.' });
        send({}, 'stop');
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const h = new Harness({ host: 'cli', data: { explicit: join(dir, 'profil'), exeDir: null }, logger: silentLogger, keyProtector: new FileProtector(), allowFileKeyFallback: true });
  const p = await h.call('providers.create', { name: 'Mesure', kind: 'openai-compatible', preset: 'custom', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` });
  await h.call('providers.setModels', { id: p.id, models: [{ id: 'perf', label: 'perf', enabled: true, contextWindow: 1_000_000, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: true } }] });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'perf', autoNaming: false, autoCompact: false }, loop: { enabled: false }, permissions: { policy: 'allow_all' } });
  let saves = 0;
  let saving = 0;
  const save = h.messages.saveParts.bind(h.messages);
  h.messages.saveParts = (id, parts) => {
    const t = performance.now();
    save(id, parts);
    saving += performance.now() - t;
    saves++;
  };
  const project = await h.call('projects.create', { name: 'Mesure', icon: 'code', color: '#0f8a7a' });
  await h.call('projects.addFolder', { id: project.id, path: dir });
  const ids: number[] = [];
  for (let i = 0; i < agents; i++) {
    const c = await h.call('conversations.create', { projectId: project.id, title: `Agent ${i + 1}` });
    await h.call('conversations.update', { id: c.id, patch: { mode: 'agent', agentMode: 'execute' } });
    ids.push(c.id);
  }
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const started = performance.now();
  for (const id of ids) await h.call('chat.send', { conversationId: id, input: { text: 'Lis les fichiers.' } });
  while (ids.some((id) => h.generation.isActive(id))) await new Promise((r) => setTimeout(r, 50));
  lag.disable();
  const seconds = (performance.now() - started) / 1000;
  const tools = ids.map((id) => h.messages.list(id).at(-1)!.parts.filter((x) => x.type === 'tool').length);
  console.log(`${agents} agent(s) × ${tools.join('/')} outils : ${seconds.toFixed(1)} s ; enregistrement ${(saving / 1000).toFixed(2)} s (${saves} sauvegardes) ; retard du moteur p50 ${(lag.percentile(50) / 1e6).toFixed(0)} ms, p99 ${(lag.percentile(99) / 1e6).toFixed(0)} ms, max ${(lag.max / 1e6).toFixed(0)} ms`);
  await h.close();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
