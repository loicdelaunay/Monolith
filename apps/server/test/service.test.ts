import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceManager, TASK_NAME, type Command } from '../src/services/service.ts';
import { saveFileOptions } from '../src/config.ts';
import { removeTempDir } from '../../../packages/core/test/helpers.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = join(root, 'dist', 'server.cjs');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fake(results: Record<string, boolean> = {}) {
  const calls: string[] = [];
  const run = async (c: Command) => {
    const line = [c.file, ...c.args].join(' ');
    calls.push(line);
    const key = Object.keys(results).find((k) => line.includes(k));
    return { ok: key ? results[key]! : true, output: '' };
  };
  return { calls, run };
}

async function waitInfo(port: number, timeoutMs = 30_000): Promise<{ version: string }> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/server/info`);
      if (r.ok) return (await r.json()) as { version: string };
    } catch {
      /* pas encore prêt */
    }
    if (Date.now() > end) throw new Error(`Serveur muet sur le port ${port}`);
    await sleep(300);
  }
}

let dataDir: string;
beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'mh-service-'));
  // Bundle du serveur (sans l'interface web) : lancé par le superviseur et par la tâche planifiée.
  execFileSync(process.execPath, [join(root, 'build.mjs'), '--no-web'], { cwd: root, stdio: 'ignore' });
});
afterAll(async () => {
  await removeTempDir(dataDir);
});

describe('installation en service', () => {
  it('Windows : tâche planifiée au démarrage de la machine (SYSTEM) avec superviseur et relance après échec', async () => {
    const f = fake();
    const svc = new ServiceManager({ launch: { file: 'C:\\Monolith\\MonolithHarness-Server.exe', args: ['--data', dataDir] }, workDir: 'C:\\Monolith', dataDir, standalone: true, env: { MONOLITH_SERVER_PORT: '5800' }, platform: 'win32', run: f.run });
    const r = await svc.act('install', 'system', false, false);
    expect(r.ok).toBe(true);
    const xmlFile = join(dataDir, 'monolith-task.xml');
    const raw = readFileSync(xmlFile);
    expect([raw[0], raw[1]]).toEqual([0xff, 0xfe]);
    const xml = raw.subarray(2).toString('utf16le');
    expect(xml).toContain('<BootTrigger>');
    expect(xml).toContain('<UserId>S-1-5-18</UserId>');
    expect(xml).toContain('<RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    const launcher = readFileSync(join(dataDir, 'monolith-service.cmd'), 'utf8');
    expect(launcher).toContain('"C:\\Monolith\\MonolithHarness-Server.exe" "--data"');
    expect(launcher).toContain('--supervise');
    expect(launcher).toContain('set "MONOLITH_SERVER_PORT=5800"');
    expect(f.calls).toContain(`schtasks.exe /Create /TN ${TASK_NAME} /XML ${xmlFile} /F`);
    // À l'ouverture de session : sans fenêtre (VBScript), sous le compte de l'utilisateur.
    const user = svc.plan('user')!;
    expect(user.files.map((x) => x.path.split(/[\\/]/).pop())).toEqual(['monolith-service.cmd', 'monolith-service.vbs', 'monolith-task.xml']);
    expect(user.files[2]!.content).toContain('<LogonTrigger>');
    expect(user.files[2]!.content).toContain('<Command>wscript.exe</Command>');
  });

  it('Windows : depuis le serveur lancé par le service, la tâche est retirée avant l’arrêt (qui termine ce processus)', async () => {
    const f = fake();
    const svc = new ServiceManager({ launch: { file: 'C:\\m.exe', args: [] }, workDir: 'C:\\', dataDir, standalone: true, env: {}, platform: 'win32', run: f.run });
    await svc.act('uninstall', 'system', false, true);
    const del = f.calls.findIndex((c) => c.startsWith('schtasks.exe /Delete'));
    const kill = f.calls.findIndex((c) => c.includes('taskkill'));
    expect(del).toBeGreaterThanOrEqual(0);
    expect(kill).toBeGreaterThan(del);
    expect(existsSync(join(dataDir, 'monolith-task.xml'))).toBe(false);
  });

  it('Linux : unité systemd relancée automatiquement (système) ou à la session (utilisateur, linger facultatif)', async () => {
    const f = fake({ 'enable-linger': false });
    const svc = new ServiceManager({ launch: { file: '/opt/monolith/MonolithHarness-Server', args: ['--data', '/opt/monolith/data'] }, workDir: '/opt/monolith', dataDir, standalone: true, env: {}, platform: 'linux', run: f.run });
    const sys = svc.plan('system')!;
    expect(sys.files[0]!.path).toBe('/etc/systemd/system/monolith-server.service');
    expect(sys.files[0]!.content).toContain('ExecStart=/opt/monolith/MonolithHarness-Server --data /opt/monolith/data');
    expect(sys.files[0]!.content).toContain('Restart=always');
    expect(sys.files[0]!.content).toContain('WantedBy=multi-user.target');
    expect(sys.install.map((c) => c.args.join(' '))).toEqual(['daemon-reload', 'enable monolith-server.service']);
    const user = svc.plan('user')!;
    expect(user.install.map((c) => [c.file, ...c.args].join(' '))).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable monolith-server.service', expect.stringMatching(/^loginctl enable-linger /)]);
    expect(user.install[2]!.optional).toBe(true);
    // Détection : unité activée côté système.
    const detect = new ServiceManager({ launch: { file: '/x', args: [] }, workDir: '/', dataDir, standalone: false, env: {}, platform: 'linux', run: async (c) => ({ ok: !c.args.includes('--user'), output: c.args.includes('is-active') ? 'active' : 'enabled' }) });
    const st = await detect.status();
    expect(st).toMatchObject({ installed: true, installedScope: 'system', state: 'active', name: 'monolith-server.service', standalone: false });
    expect(st.warnings[0]).toMatch(/exécutable autonome/);
  });

  it('au démarrage, un réglage HTTPS inutilisable donne un message clair, aussi dans le journal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-badtls-'));
    try {
      saveFileOptions(dir, { tlsPfx: 'loic.delaunay@exemple.fr', tlsPassphrase: 'secret' });
      const r = await new Promise<{ code: number | null; err: string }>((resolve) => {
        const p = spawn(process.execPath, [bundle, '--data', dir, '--port', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr!.on('data', (c: Buffer) => (err += c.toString()));
        p.on('exit', (code) => resolve({ code, err }));
      });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/Démarrage impossible : HTTPS : fichier introuvable ou illisible .*loic\.delaunay@exemple\.fr.*tlsPfx/);
      expect(readFileSync(join(dir, 'logs', 'server.log'), 'utf8')).toMatch(/Démarrage impossible : HTTPS/);
    } finally {
      await removeTempDir(dir);
    }
  });

  it('le superviseur relance le serveur après un arrêt inattendu et après un redémarrage demandé', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-supervise-'));
    const port = 6100 + Math.floor(Math.random() * 400);
    const sup: ChildProcess = spawn(process.execPath, [bundle, '--data', dir, '--port', String(port), '--supervise'], { stdio: 'ignore' });
    try {
      await waitInfo(port);
      expect(readFileSync(join(dir, 'service.pid'), 'utf8').trim()).toBe(String(sup.pid));
      // Redémarrage demandé par l'administration : le serveur sort avec le code 75, le superviseur le relance.
      await fetch(`http://127.0.0.1:${port}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.fr', password: 'motdepasse1' }) });
      const login = (await (await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.fr', password: 'motdepasse1' }) })).json()) as { token: string };
      const restart = await fetch(`http://127.0.0.1:${port}/api/admin/restart`, { method: 'POST', headers: { authorization: `Bearer ${login.token}` } });
      expect(restart.status).toBe(200);
      await sleep(1500);
      await waitInfo(port);
      const log = readFileSync(join(dir, 'logs', 'service.log'), 'utf8');
      expect(log).toMatch(/redémarrage demandé/);
      // Arrêt inattendu (processus tué) : relancé.
      if (process.platform !== 'win32') {
        const child = execFileSync('pgrep', ['-P', String(sup.pid)], { encoding: 'utf8' }).trim().split('\n')[0]!;
        process.kill(Number(child), 'SIGKILL');
        await sleep(500);
        await waitInfo(port);
        expect(readFileSync(join(dir, 'logs', 'service.log'), 'utf8')).toMatch(/signal SIGKILL/);
      }
    } finally {
      sup.kill('SIGTERM');
      await new Promise((r) => sup.once('exit', r));
      await removeTempDir(dir);
    }
  }, 60_000);

  // Réel, sous Windows en CI (compte administrateur jetable) : tâche planifiée créée, démarrée, serveur joignable, arrêt, retrait.
  it.runIf(process.platform === 'win32' && process.env.CI === 'true')('Windows (CI) : la tâche planifiée démarre le serveur, puis s’arrête et se retire', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-task-'));
    const port = 6600 + Math.floor(Math.random() * 300);
    saveFileOptions(dir, { port });
    const svc = new ServiceManager({ launch: { file: process.execPath, args: [bundle, '--data', dir] }, workDir: root, dataDir: dir, standalone: false, env: {} });
    try {
      expect(await svc.elevated()).toBe(true);
      const installed = await svc.act('install', 'system', false, false);
      expect(installed.output).toContain('✓');
      expect(installed.ok).toBe(true);
      expect(installed.status).toMatchObject({ installed: true, installedScope: 'system' });
      expect((await svc.act('start', 'system', false, false)).ok).toBe(true);
      await waitInfo(port, 45_000);
      expect(existsSync(join(dir, 'service.pid'))).toBe(true);
      expect((await svc.act('stop', 'system', false, false)).ok).toBe(true);
      await sleep(1500);
      await expect(fetch(`http://127.0.0.1:${port}/api/server/info`)).rejects.toThrow();
    } finally {
      const removed = await svc.act('uninstall', 'system', false, false);
      expect(removed.status.installed).toBe(false);
      await removeTempDir(dir);
    }
  }, 120_000);

  // Parcours de l'administration, réel sous Windows en CI : serveur lancé à la main, « Installer et démarrer », bascule
  // vers la tâche planifiée (même port, même session), puis retrait depuis le serveur lancé par le service.
  it.runIf(process.platform === 'win32' && process.env.CI === 'true')('Windows (CI) : l’administration installe le service et le serveur bascule dessus', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-handover-'));
    const port = 6900 + Math.floor(Math.random() * 300);
    const base = `http://127.0.0.1:${port}`;
    const manual = spawn(process.execPath, [bundle, '--data', dir, '--port', String(port)], { stdio: 'ignore' });
    const svc = new ServiceManager({ launch: { file: process.execPath, args: [bundle, '--data', dir] }, workDir: root, dataDir: dir, standalone: false, env: {} });
    try {
      await waitInfo(port);
      await fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.fr', password: 'motdepasse1' }) });
      const { token } = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.fr', password: 'motdepasse1' }) })).json()) as { token: string };
      const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const before = (await (await fetch(`${base}/api/admin/service`, { headers: auth })).json()) as { installed: boolean; supervised: boolean; elevated: boolean };
      expect(before).toMatchObject({ installed: false, supervised: false, elevated: true });
      const res = (await (await fetch(`${base}/api/admin/service`, { method: 'POST', headers: auth, body: JSON.stringify({ action: 'install', scope: 'system' }) })).json()) as { ok: boolean; handover: boolean; output: string };
      expect(res).toMatchObject({ ok: true, handover: true });
      // L'instance lancée à la main s'arrête ; le service reprend le même port (server.json) et la même session.
      await new Promise((r) => manual.once('exit', r));
      await waitInfo(port, 45_000);
      const after = (await (await fetch(`${base}/api/admin/service`, { headers: auth })).json()) as { installed: boolean; supervised: boolean; installedScope: string };
      expect(after).toMatchObject({ installed: true, supervised: true, installedScope: 'system' });
      // Retrait depuis le serveur sous service : la tâche disparaît, puis le serveur s'arrête.
      const removed = (await (await fetch(`${base}/api/admin/service`, { method: 'POST', headers: auth, body: JSON.stringify({ action: 'uninstall', scope: 'system' }) })).json()) as { handover: boolean };
      expect(removed.handover).toBe(true);
      await sleep(4000);
      await expect(fetch(`${base}/api/server/info`)).rejects.toThrow();
      expect((await svc.status()).installed).toBe(false);
    } finally {
      manual.kill();
      if ((await svc.status()).installed) await svc.act('uninstall', 'system', false, false);
      await removeTempDir(dir);
    }
  }, 150_000);
});
