#!/usr/bin/env node
// Mesure de réactivité sur la fenêtre réelle (Electron construit) : ouverture d'une conversation d'agent
// très longue, défilement, puis génération simultanée dans plusieurs conversations (faux fournisseur
// local, aucun appel externe). Relève les tâches longues du thread d'interface, les images perdues et
// le retard de la boucle d'événements. Profil isolé, jamais le profil réel.
// Prérequis : npm run build. Usage : npm run perf (ou node scripts/perf-check.mjs [--json])
// Variantes : PERF_TOOL_ROUNDS=0 (réponse en texte seul), PERF_ANSWER=code (un seul long bloc de code),
// PERF_SILENT_ROUNDS=1 (tous les outils dans un seul bloc), PERF_DISPLAY=expanded (réflexion dépliée),
// PERF_RATE / PERF_DURATION (débit en caractères par seconde, durée de la réponse).
// Sans écran (CI, conteneur) : xvfb-run -a node scripts/perf-check.mjs ; en root, PERF_NO_SANDBOX=1.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
if (!existsSync(join(root, 'apps', 'desktop', 'out', 'main', 'index.js'))) {
  console.error('Construisez d’abord l’application : npm run build');
  process.exit(1);
}
const outDir = join(root, 'artifacts', 'perf');
mkdirSync(outDir, { recursive: true });

// ---------- Faux fournisseur : réflexion puis longue réponse Markdown, à débit constant ----------
const CHARS_PER_SECOND = Number(process.env.PERF_RATE ?? 900);
const DURATION_S = Number(process.env.PERF_DURATION ?? 40);
const TOOL_ROUNDS = Number(process.env.PERF_TOOL_ROUNDS ?? 80);
const block = (n) => `### Partie ${n}\n\nVoici une explication **détaillée** avec du \`code en ligne\` et une liste :\n\n- premier point de la partie ${n}\n- second point, un peu plus long pour occuper la ligne\n\n\`\`\`ts\nexport function partie${n}(entree: string): string {\n  const resultat = entree.trim().toUpperCase();\n  return \`\${resultat} — partie ${n}\`;\n}\n\`\`\`\n\n| Clé | Valeur |\n| --- | --- |\n| partie | ${n} |\n\n`;
const chunk = (delta) => `data: ${JSON.stringify({ id: 'perf', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    if (!req.url?.endsWith('/chat/completions')) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // Tour d'agent : plusieurs tours d'outils de lecture (texte court puis appels), avant la réponse finale.
    const request = JSON.parse(body || '{}');
    const names = (request.tools ?? []).map((t) => t.function?.name);
    const lastUser = request.messages.findLastIndex((m) => m.role === 'user');
    const rounds = request.messages.slice(lastUser + 1).filter((m) => m.role === 'assistant').length;
    if (names.includes('read_file') && names.includes('list_files') && rounds < TOOL_ROUNDS) {
      await new Promise((r) => setTimeout(r, 60));
      // PERF_SILENT_ROUNDS=1 : aucun texte entre les tours, tout le travail tient dans un seul bloc « réflexion et outils ».
      if (!process.env.PERF_SILENT_ROUNDS) res.write(chunk({ content: `Tour ${rounds + 1} : je vérifie les fichiers du module. ` }));
      const calls = [
        { name: 'list_files', arguments: {} },
        { name: 'read_file', arguments: { path: `src/fichier-${rounds % 30}.ts` } },
        { name: 'read_file', arguments: { path: `src/fichier-${(rounds + 7) % 30}.ts` } },
      ];
      res.write(chunk({ tool_calls: calls.map((c, index) => ({ index, id: `call_${Date.now()}_${index}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }));
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3000, completion_tokens: 60 } })}\n\n`);
      return void res.end('data: [DONE]\n\n');
    }
    const total = CHARS_PER_SECOND * DURATION_S;
    let text = '';
    // PERF_ANSWER=code : un seul long bloc de code, le cas le plus coûteux pour la coloration en direct.
    if (process.env.PERF_ANSWER === 'code') {
      text = 'Voici le module complet :\n\n```ts\n';
      for (let n = 1; text.length < total; n++) text += `export function etape${n}(entree: string, options: { strict?: boolean } = {}): string {\n  const valeur = entree.trim();\n  if (options.strict && valeur.length === 0) throw new Error('entrée vide — étape ${n}');\n  return \`\${valeur}:${n}\`;\n}\n\n`;
      text += '```\n';
    } else
    for (let n = 1; text.length < total; n++) text += block(n);
    const reasoning = 'Je réfléchis à la structure de la réponse avant de l’écrire. '.repeat(20);
    const step = Math.max(4, Math.round(CHARS_PER_SECOND / 100));
    const send = async (key, value) => {
      for (let i = 0; i < value.length && !res.destroyed; i += step) {
        res.write(chunk({ [key]: value.slice(i, i + step) }));
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await send('reasoning_content', reasoning);
    await send('content', text);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 9000 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const data = mkdtempSync(join(tmpdir(), 'mh-perf-'));
const seeded = JSON.parse(execFileSync(process.execPath, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', join(root, 'scripts', 'seed-perf.ts'), join(data, 'profil'), String(port)], { cwd: root, encoding: 'utf8' }).trim().split('\n').at(-1));

// ---------- Sondes injectées dans la page ----------
const probes = `
window.__perf = (() => {
  const long = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push({ start: e.startTime, duration: e.duration }); }).observe({ entryTypes: ['longtask'] });
  let rpcId = 9e8;
  const waiters = new Map();
  window.monolith.engine.onMessage((m) => { if (m && m.t === 'result' && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } });
  const rpc = (method, params) => new Promise((resolve) => { const id = ++rpcId; waiters.set(id, resolve); window.monolith.engine.send({ t: 'call', id, method, params: params ?? null }); });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Mesure pendant \`ms\` : images (rAF), tâches longues, retard d'un minuteur de 20 ms. */
  async function measure(ms, during) {
    const t0 = performance.now();
    const frames = [];
    const lags = [];
    let last = t0, on = true;
    const tick = (t) => { frames.push(t - last); last = t; if (on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    let expected = performance.now() + 20;
    const timer = setInterval(() => { const now = performance.now(); lags.push(Math.max(0, now - expected)); expected = now + 20; }, 20);
    if (during) await during();
    const left = ms - (performance.now() - t0);
    if (left > 0) await sleep(left);
    on = false;
    clearInterval(timer);
    const t1 = performance.now();
    const tasks = long.filter((e) => e.start >= t0 && e.start <= t1);
    const sorted = [...frames].sort((a, b) => a - b);
    const pct = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0);
    return {
      seconds: +((t1 - t0) / 1000).toFixed(1),
      fps: Math.round(frames.length / ((t1 - t0) / 1000)),
      frameP50: pct(0.5), frameP95: pct(0.95), frameMax: Math.round(sorted.at(-1) ?? 0),
      framesOver50: frames.filter((f) => f > 50).length,
      longTasks: tasks.length,
      blockedMs: Math.round(tasks.reduce((n, e) => n + Math.max(0, e.duration - 50), 0)),
      longestTaskMs: Math.round(Math.max(0, ...tasks.map((e) => e.duration))),
      lagMaxMs: Math.round(Math.max(0, ...lags)),
    };
  }
  const conv = (label) => [...document.querySelectorAll('.conv-main')].find((b) => b.textContent.includes(label));
  const dom = () => ({ codeBlocks: document.querySelectorAll('.mh-code').length, coloredBlocks: document.querySelectorAll('.mh-code pre.shiki[style]').length, domNodes: document.getElementsByTagName('*').length, heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null });
  return { rpc, sleep, measure, conv, dom };
})();`;
const probeFile = join(data, 'probes.js');
writeFileSync(probeFile, probes);

const steps = [
  // 1. Ouverture de la conversation longue.
  `(async () => {
    const p = window.__perf;
    const target = p.conv('Agent longue');
    if (!target) return { step: 'open', error: 'conversation introuvable' };
    const t = performance.now();
    const m = await p.measure(3000, async () => {
      target.click();
      for (let i = 0; i < 600 && !document.querySelector('article.msg'); i++) await p.sleep(5);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.__opened = Math.round(performance.now() - t);
    });
    return { step: 'open', openMs: window.__opened, messages: document.querySelectorAll('article.msg').length, ...p.dom(), ...m };
  })()`,
  // 2. Défilement jusqu'en haut (chargement des messages anciens) puis retour en bas.
  `(async () => {
    const p = window.__perf;
    const el = document.querySelector('.scroller');
    const m = await p.measure(6000, async () => {
      for (let i = 0; i < 120; i++) { el.scrollTop = Math.max(0, el.scrollTop - 1500); await new Promise((r) => requestAnimationFrame(r)); }
      for (let i = 0; i < 60; i++) { el.scrollTop += 4000; await new Promise((r) => requestAnimationFrame(r)); }
      el.scrollTop = el.scrollHeight;
    });
    return { step: 'scroll', messages: document.querySelectorAll('article.msg').length, ...p.dom(), ...m };
  })()`,
  // 3. Génération dans la conversation affichée et dans les autres en même temps.
  `(async () => {
    const p = window.__perf;
    const list = (await p.rpc('conversations.list', { includeArchived: false })).value;
    const active = list.find((c) => c.title.includes('Agent longue'));
    const others = list.filter((c) => c.title.includes('Travail parallèle'));
    for (const c of [active, ...others]) await p.rpc('chat.send', { conversationId: c.id, input: { text: 'Continue le travail en détail.' } });
    await p.sleep(1500);
    // Bloc « réflexion et outils » de la réponse en cours : ouvert, comme un utilisateur qui suit le travail.
    let live = null;
    for (let i = 0; i < 400 && !live; i++) { live = [...document.querySelectorAll('article.msg')].at(-1)?.querySelector('details.activity'); if (!live) await p.sleep(10); }
    if (live && !live.open) live.querySelector('summary').click();
    const m = await p.measure(15000);
    const last = (await p.rpc('messages.list', { conversationId: active.id })).value.at(-1);
    return { step: 'stream', generating: 1 + others.length, liveTools: last.parts.filter((x) => x.type === 'tool').length, shownTools: document.querySelectorAll('article.msg .tool').length, attention: (await p.rpc('conversations.get', { id: active.id })).value?.attention ?? null, ...p.dom(), ...m };
  })()`,
  // 4. Lecture pendant la génération : l'utilisateur remonte dans la conversation.
  `(async () => {
    const p = window.__perf;
    const el = document.querySelector('.scroller');
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
    const m = await p.measure(6000, async () => {
      for (let i = 0; i < 100; i++) { el.scrollTop = Math.max(0, el.scrollTop - 600); await new Promise((r) => requestAnimationFrame(r)); }
    });
    return { step: 'stream+scroll', ...m };
  })()`,
  // 5. Changement de conversation pendant que tout génère.
  `(async () => {
    const p = window.__perf;
    const t = performance.now();
    const m = await p.measure(4000, async () => {
      p.conv('Travail parallèle 1')?.click();
      await p.sleep(50);
      for (let i = 0; i < 600 && document.querySelector('.chat-head .title')?.textContent?.includes('Agent longue'); i++) await p.sleep(5);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.__switched = Math.round(performance.now() - t);
    });
    return { step: 'switch', switchMs: window.__switched, ...p.dom(), ...m };
  })()`,
];

const env = { ...process.env, MONOLITH_DATA_DIR: join(data, 'profil'), MONOLITH_SMOKE_SHOT: join(outDir, 'perf.png'), MONOLITH_SMOKE_STEPS: steps.join('|||'), MONOLITH_SMOKE_DELAY: '2500', MONOLITH_SMOKE_INJECT: probeFile };
delete env.ELECTRON_RUN_AS_NODE;
const results = [];
const child = spawn('npx', ['electron', ...(process.env.PERF_NO_SANDBOX ? ['--no-sandbox'] : []), ...(process.env.PERF_DEBUG_PORT ? [`--remote-debugging-port=${process.env.PERF_DEBUG_PORT}`] : []), 'apps/desktop'], { cwd: root, env, shell: true });
let buffer = '';
child.stdout.on('data', (d) => {
  buffer += d.toString('utf8');
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    const m = /^SMOKE (\d+) (.*)$/.exec(line);
    if (!m) continue;
    try {
      results.push(JSON.parse(m[2]));
    } catch {
      results.push({ step: `étape ${m[1]}`, error: m[2] });
    }
  }
});
const code = await new Promise((r) => child.on('exit', r));
server.closeAllConnections();
server.close();
rmSync(data, { recursive: true, force: true });

const report = { date: new Date().toISOString(), platform: `${process.platform} ${process.arch}`, profile: seeded, rate: CHARS_PER_SECOND, steps: results };
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2));
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`Profil : ${seeded.exchanges} échanges, ${seeded.tools} appels d’outils, ${seeded.sidebar} conversations dans la barre latérale, ${seeded.parallel + 1} en génération (${CHARS_PER_SECOND} car./s chacune).`);
  for (const r of results) {
    if (typeof r !== 'object' || r === null || r.error) {
      console.log(`${r?.step ?? '?'} : ${r?.error ?? JSON.stringify(r)}`);
      continue;
    }
    const live = r.step === 'stream' ? `${r.liveTools} outils en direct (${r.shownTools} affichés)${r.attention ? ` (attente : ${r.attention})` : ''}, ` : '';
    const head = r.step === 'open' ? `ouverte en ${r.openMs} ms, ${r.messages} messages, ` : r.step === 'switch' ? `changée en ${r.switchMs} ms, ` : '';
    console.log(`${r.step.padEnd(14)} ${head}${live}${r.fps} img/s, image p95 ${r.frameP95} ms (max ${r.frameMax}), ${r.longTasks} tâches longues (bloqué ${r.blockedMs} ms, pire ${r.longestTaskMs} ms), retard max ${r.lagMaxMs} ms${r.domNodes ? `, ${r.domNodes} nœuds DOM, code coloré ${r.coloredBlocks}/${r.codeBlocks}, tas ${r.heapMb} Mo` : ''}`);
  }
  console.log(`Rapport : artifacts/perf/report.json${code ? ` (Electron : code ${code})` : ''}`);
}
process.exit(results.length < steps.length ? 1 : 0);
