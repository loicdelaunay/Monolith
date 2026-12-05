// Profil de mesure isolé (jamais le profil réel) : une conversation d'agent très longue (réflexion,
// centaines d'appels d'outils, Markdown) et des conversations prêtes à générer en parallèle.
// Usage : node scripts/seed-perf.ts <dossier-de-données> <port-du-faux-fournisseur>
import { Harness, FileProtector, silentLogger } from '@monolith/core';
import type { MessagePart, ToolCallRecord } from '@monolith/contracts';

const [dir, port] = process.argv.slice(2);
if (!dir || !port) {
  console.error('Usage : node scripts/seed-perf.ts <dossier-de-données> <port>');
  process.exit(1);
}
const h = new Harness({ host: 'cli', data: { explicit: dir, exeDir: null }, logger: silentLogger, keyProtector: new FileProtector(), allowFileKeyFallback: true });
const p = await h.call('providers.create', { name: 'Mesure', kind: 'openai-compatible', preset: 'custom', baseUrl: `http://127.0.0.1:${port}/v1` });
await h.call('providers.setModels', { id: p.id, models: [{ id: 'perf', label: 'perf', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: true } }] });
await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'perf', autoNaming: false, autoCompact: false, showThroughput: true, ...(process.env.PERF_DISPLAY ? { reasoningDisplay: process.env.PERF_DISPLAY as 'expanded' } : {}) }, loop: { enabled: false } });

const code = (n: number) => Array.from({ length: 40 }, (_, i) => `  const value${i} = compute(${n}, ${i}); // ligne ${i} du module ${n}`).join('\n');
const answer = (n: number) => `## Étape ${n}\n\nLe module \`src/module-${n}.ts\` est **structuré** en trois parties :\n\n1. Les types publics\n2. Les fonctions pures\n3. L'adaptateur\n\n\`\`\`ts\nexport function module${n}() {\n${code(n)}\n}\n\`\`\`\n\n| Fichier | Rôle |\n| --- | --- |\n| \`types.ts\` | Types |\n| \`core.ts\` | Logique |\n\n> Vérifié par les tests du module ${n}.\n\n${'Un paragraphe d’explication assez long pour ressembler à une vraie réponse. '.repeat(6)}`;
let callId = 0;
const tool = (n: number, round: number): MessagePart => {
  const id = `call_${++callId}`;
  const kinds = ['read_file', 'run_command', 'edit_file', 'list_files'] as const;
  const name = kinds[callId % kinds.length]!;
  const base = { id, name, effects: [], arguments: JSON.stringify({ path: `src/module-${n}/fichier-${callId}.ts` }), target: `src/module-${n}/fichier-${callId}.ts`, status: 'done', permission: null, startedAt: null, finishedAt: null, round } as const;
  const call: ToolCallRecord =
    name === 'read_file' ? { ...base, family: 'sources', result: code(n), display: { kind: 'file', path: base.target, startLine: 1, endLine: 40, totalLines: 40, content: code(n) } }
    : name === 'run_command' ? { ...base, family: 'terminal', target: 'npm test', result: code(n), display: { kind: 'command', command: 'npm test', cwd: '/projet', output: code(n), exitCode: 0, status: 'exited', terminalId: id } }
    : name === 'edit_file' ? { ...base, family: 'edit', result: 'Modifié.', display: { kind: 'changes', applied: true, changes: [{ path: base.target, status: 'modified', before: code(n), after: code(n + 1) }] } }
    : { ...base, family: 'sources', result: 'ok', display: { kind: 'list', title: 'src', items: Array.from({ length: 60 }, (_, i) => `src/fichier-${i}.ts`), truncated: false } };
  return { type: 'tool', call };
};
const agentReply = (n: number, rounds: number, toolsPerRound: number): MessagePart[] => {
  const parts: MessagePart[] = [];
  let round = 0;
  for (let r = 0; r < rounds; r++) {
    parts.push({ type: 'reasoning', text: `**Analyse du tour ${r}**\n\n${'Je dois vérifier les fichiers avant de modifier le module. '.repeat(10)}` });
    for (let k = 0; k < toolsPerRound; k++) parts.push(tool(n, round++));
    parts.push({ type: 'text', text: `Tour ${r} terminé : ${toolsPerRound} fichiers examinés, je continue.` });
  }
  parts.push({ type: 'text', text: answer(n) });
  return parts;
};

// Projet avec un dossier de démonstration : les outils de fichiers du tour d'agent en direct y travaillent.
const { mkdirSync, writeFileSync } = await import('node:fs');
const { resolve } = await import('node:path');
const files = resolve(`${dir}-fichiers`);
mkdirSync(`${files}/src`, { recursive: true });
for (let i = 0; i < 30; i++) writeFileSync(`${files}/src/fichier-${i}.ts`, `${code(i)}\n`);
const project = await h.call('projects.create', { name: 'Mesure', icon: 'code', color: '#0f8a7a' });
await h.call('projects.addFolder', { id: project.id, path: files });

const exchanges = Number(process.env.PERF_EXCHANGES ?? 60);
const long = await h.call('conversations.create', { projectId: project.id, title: 'Agent longue (performance)' });
await h.call('conversations.update', { id: long.id, patch: { mode: 'agent', agentMode: 'execute' } });
for (let i = 1; i <= exchanges; i++) {
  h.messages.create({ conversationId: long.id, role: 'user', status: 'complete', parts: [{ type: 'text', text: `Demande ${i} : mets à jour le module ${i} et vérifie les tests.` }] });
  h.messages.create({ conversationId: long.id, role: 'assistant', status: 'complete', parts: agentReply(i, 3 + (i % 5), 6) });
}
const parallel = Number(process.env.PERF_PARALLEL ?? 5);
for (let c = 1; c <= parallel; c++) {
  const conv = await h.call('conversations.create', { projectId: null, title: `Travail parallèle ${c}` });
  for (let i = 1; i <= 15; i++) {
    h.messages.create({ conversationId: conv.id, role: 'user', status: 'complete', parts: [{ type: 'text', text: `Demande ${i}` }] });
    h.messages.create({ conversationId: conv.id, role: 'assistant', status: 'complete', parts: agentReply(i, 2, 5) });
  }
}
// Barre latérale chargée : des centaines de conversations réparties dans plusieurs projets.
const sidebar = Number(process.env.PERF_SIDEBAR ?? 400);
const projects = [project.id, null];
for (let i = 0; i < 4; i++) projects.push((await h.call('projects.create', { name: `Projet ${i + 1}`, icon: 'folder', color: '#1D6FC8' })).id);
for (let i = 0; i < sidebar; i++) await h.call('conversations.create', { projectId: projects[i % projects.length]!, title: `Conversation ${i + 1}` });
console.log(JSON.stringify({ tools: callId, exchanges, parallel, sidebar }));
await h.close();
