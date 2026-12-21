#!/usr/bin/env node
// Vérification de bout en bout sur l'application construite (Electron réel, faux fournisseur local, profil isolé) :
// ouverture, message, outil d'agent, puis pannes provoquées du moteur — arrêt brutal, blocage, base
// illisible. Après chaque panne, l'application doit se rétablir ou dire ce qui se passe, jamais rester muette.
// Prérequis : npm run build. Usage : npm run check:app (sans écran : xvfb-run -a npm run check:app).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const root = join(import.meta.dirname, '..');
if (!existsSync(join(root, 'apps/desktop/out/main/index.js'))) {
  console.error('Construisez d’abord l’application : npm run build');
  process.exit(1);
}
const shots = join(root, 'artifacts', 'app-check');
mkdirSync(shots, { recursive: true });
const started = Date.now();
const log = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${text}`);

// Faux fournisseur : « cherche » déclenche un appel grep_files, le reste une réponse simple.
const provider = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const { messages = [] } = JSON.parse(body || '{}');
    const send = (delta, finish = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const last = messages.at(-1);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (last?.role === 'tool') send({ content: `Résultat de l’outil : ${String(last.content).includes('aiguille.txt:2') ? 'aiguille trouvée' : 'rien'}` });
    else if (JSON.stringify(last?.content ?? '').includes('cherche')) send({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'grep_files', arguments: JSON.stringify({ pattern: '^aiguille' }) } }] });
    else send({ content: `Bien reçu : ${messages.filter((m) => m.role === 'user').length} message(s).` });
    send({}, last?.role !== 'tool' && JSON.stringify(last?.content ?? '').includes('cherche') ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => provider.listen(0, '127.0.0.1', r));

const data = mkdtempSync(join(tmpdir(), 'mh-app-check-'));
const profile = join(data, 'profil');
const env = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
execFileSync(process.execPath, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', join(root, 'scripts', 'seed-app-check.ts'), profile, String(provider.address().port), join(data, 'fichiers')], { cwd: root, stdio: 'inherit', env });

/** Gèle le processus : il tourne toujours, mais ne répond plus (comme un calcul sans fin). */
function freeze(pid) {
  if (process.platform !== 'win32') return process.kill(pid, 'SIGSTOP');
  const script = `Add-Type -Name N -Namespace W -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);'; exit [W.N]::NtSuspendProcess((Get-Process -Id ${pid}).Handle)`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
}

const app = await _electron.launch({ executablePath: electronPath, args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${join(data, 'electron')}`, 'apps/desktop'], cwd: root, env: { ...env, MONOLITH_DATA_DIR: profile } });
let page;
let step = 'ouverture';
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const enginePid = async () => (await app.evaluate(({ app: a }) => a.getAppMetrics().filter((m) => m.type === 'Utility' && `${m.name} ${m.serviceName}`.includes('Monolith Harness Engine')).map((m) => m.pid)))[0];
  const killEngine = async () => {
    let pid;
    for (let i = 0; i < 100 && !pid; i++) if (!(pid = await enginePid())) await page.waitForTimeout(100);
    process.kill(pid, 'SIGKILL');
    // Attend la disparition du processus, pour ne pas viser deux fois le même.
    for (let i = 0; i < 100 && (await enginePid()) === pid; i++) await page.waitForTimeout(50);
  };
  const open = (title) => page.locator('.conv-main', { hasText: title }).click();
  const reply = (text) => page.locator('article.msg.assistant', { hasText: text }).last().waitFor();
  const send = async (text) => {
    await page.locator('.composer textarea').fill(text);
    await page.keyboard.press('Enter');
  };
  const problem = page.locator('.mh-engine-failed');

  await open('Vérification');
  await send('Bonjour');
  await reply('Bien reçu : 1 message(s).');
  log('application ouverte, message envoyé, réponse affichée');

  step = 'outil d’agent';
  await open('Agent');
  await send('cherche l’aiguille');
  await reply('aiguille trouvée');
  log('agent : recherche dans les fichiers exécutée par le moteur');

  step = 'arrêt brutal du moteur';
  await killEngine();
  await open('Vérification');
  await reply('Bien reçu : 1 message(s).');
  await send('Encore là ?');
  await reply('Bien reçu : 2 message(s).');
  log('moteur tué : relancé seul, conversation intacte, envoi possible');

  step = 'moteur bloqué';
  freeze(await enginePid());
  await problem.waitFor({ timeout: 40_000 });
  await page.screenshot({ path: join(shots, 'moteur-bloque.png') });
  await problem.getByRole('button').click();
  await problem.waitFor({ state: 'detached' });
  await open('Agent');
  await reply('aiguille trouvée');
  log('moteur gelé : signalé, relancé par le bouton');

  step = 'arrêts répétés';
  for (let i = 0; i < 6 && !(await problem.isVisible()); i++) {
    await killEngine();
    await page.waitForTimeout(300);
  }
  await problem.waitFor();
  log('arrêts répétés : signalés');

  step = 'base illisible';
  for (const ext of ['-wal', '-shm']) rmSync(join(profile, `monolith.sqlite${ext}`), { force: true });
  writeFileSync(join(profile, 'monolith.sqlite'), 'ceci n’est pas une base'.repeat(500));
  await problem.getByRole('button').click();
  const restore = problem.locator('button:has(.pi-history)');
  await restore.waitFor();
  await page.screenshot({ path: join(shots, 'base-illisible.png') });
  await restore.click();
  await problem.waitFor({ state: 'detached' });
  await open('Vérification');
  // Sauvegarde antérieure aux messages : la conversation existe et accepte de nouveaux envois.
  await send('Après restauration');
  await reply('Bien reçu : 1 message(s).');
  log('base illisible : signalée, sauvegarde restaurée depuis l’application');

  if (pageErrors.length) throw new Error(`Erreurs dans l’interface : ${pageErrors.join(' | ')}`);
  log('OK');
} catch (error) {
  await page?.screenshot({ path: join(shots, 'echec.png') }).catch(() => undefined);
  console.error(`Échec à l’étape « ${step} » (capture : artifacts/app-check/echec.png)\n`, error);
  process.exitCode = 1;
} finally {
  const main = app.process();
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 8_000))]);
  if (main.exitCode === null) main.kill('SIGKILL');
  provider.closeAllConnections();
  provider.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit();
