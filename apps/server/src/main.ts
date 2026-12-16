// Point d'entrée du serveur Monolith (bundle CommonJS, base de l'exécutable autonome Node SEA).
import { APP_VERSION, SERVER_PROTOCOL } from '@monolith/contracts';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { ensureFile, isLoopback, loadOptions, parseArgs, tlsEnabled, type ServerOptions } from './config.ts';
import { ServerApp } from './app.ts';
import { isSea } from './services/updates.ts';
import { webAssets } from './web.ts';

declare const __dirname: string;

// node:sqlite est stable dans les faits mais encore signalé « expérimental » : avertissement masqué.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  if (/SQLite|ExperimentalWarning/i.test(text) || rest.includes('ExperimentalWarning')) return;
  (emitWarning as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const HELP = `Monolith Harness Server ${APP_VERSION}

Utilisation : MonolithHarness-Server [commande] [options]

Commandes :
  (aucune)                     démarre le serveur
  reset-password <e-mail>      nouveau mot de passe pour un compte (--password ou saisie)
  create-admin <e-mail>        crée un administrateur (--password, --name)
  install-service              installe le service (systemd sous Linux, tâche au démarrage sous Windows)
  uninstall-service            retire le service
  --version                    affiche la version
  --help                       affiche cette aide

Options (aussi dans data/server.json ou les variables MONOLITH_SERVER_*) :
  --data <dossier>             dossier des données (défaut : data à côté de l'exécutable)
  --host <adresse>             interface d'écoute (défaut 127.0.0.1 ; 0.0.0.0 pour le réseau)
  --port <port>                port de l'interface web et de l'API (défaut 5800)
  --cert <fichier> --key <fichier>   HTTPS avec certificat et clé PEM
  --pfx <fichier> --cert-password <mot de passe>   HTTPS avec un fichier PFX/P12
  --behind-proxy               derrière un proxy inverse qui termine HTTPS
  --update off|notify|auto     mises à jour : jamais, signaler, installer automatiquement
  --no-update-check            équivaut à --update off
  --name <nom>                 nom affiché aux postes
`;

function defaultDataDir(): string {
  return isSea() ? join(dirname(process.execPath), 'data') : resolve(process.cwd(), '.data', 'server');
}

function makeLogger(dataDir: string): (line: string) => void {
  const dir = join(dataDir, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'server.log');
  return (line: string) => {
    const stamped = `${new Date().toISOString()} ${line}`;
    console.log(line);
    try {
      if (existsSync(file) && statSync(file).size > 10 * 1024 * 1024) renameSync(file, `${file}.1`);
      appendFileSync(file, `${stamped}\n`);
    } catch {
      /* journal indisponible : la console suffit */
    }
  };
}

async function ask(question: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    const out = process.stdout.write.bind(process.stdout);
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.includes(question)) out(s);
    };
  }
  const answer = await new Promise<string>((ok) => rl.question(question, ok));
  rl.close();
  if (hidden) process.stdout.write('\n');
  return answer.trim();
}

/** Relance l'exécutable (après une mise à jour) : systemd s'en charge, sinon un nouveau processus détaché. */
function relaunch(): void {
  if (process.env.INVOCATION_ID) process.exit(75);
  const args = isSea() ? process.argv.slice(2) : process.argv.slice(1);
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', cwd: process.cwd(), env: { ...process.env, MONOLITH_SERVER_RELAUNCHED: '1' }, windowsHide: true });
  child.unref();
  process.exit(0);
}

function serviceCommand(install: boolean, o: ServerOptions): void {
  const exe = process.execPath;
  const args = isSea() ? ['--data', o.dataDir] : [resolve(process.argv[1]!), '--data', o.dataDir];
  if (process.platform === 'linux') {
    const unit = '/etc/systemd/system/monolith-server.service';
    if (!install) {
      execFileSync('systemctl', ['disable', '--now', 'monolith-server'], { stdio: 'inherit' });
      rmSync(unit, { force: true });
      execFileSync('systemctl', ['daemon-reload'], { stdio: 'inherit' });
      console.log('Service monolith-server retiré.');
      return;
    }
    const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
    writeFileSync(
      unit,
      `[Unit]\nDescription=Monolith Harness Server\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nExecStart=${[exe, ...args].map(quote).join(' ')}\nWorkingDirectory=${dirname(exe)}\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=multi-user.target\n`,
    );
    execFileSync('systemctl', ['daemon-reload'], { stdio: 'inherit' });
    execFileSync('systemctl', ['enable', '--now', 'monolith-server'], { stdio: 'inherit' });
    console.log(`Service monolith-server installé et démarré (${unit}). Journal : journalctl -u monolith-server -f`);
    return;
  }
  if (process.platform === 'win32') {
    const name = 'Monolith Harness Server';
    if (!install) {
      execFileSync('schtasks', ['/End', '/TN', name], { stdio: 'ignore' });
      execFileSync('schtasks', ['/Delete', '/TN', name, '/F'], { stdio: 'inherit' });
      console.log('Tâche « Monolith Harness Server » retirée.');
      return;
    }
    const command = [exe, ...args].map((s) => `"${s}"`).join(' ');
    execFileSync('schtasks', ['/Create', '/TN', name, '/TR', command, '/SC', 'ONSTART', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/F'], { stdio: 'inherit' });
    execFileSync('schtasks', ['/Run', '/TN', name], { stdio: 'inherit' });
    console.log('Tâche « Monolith Harness Server » créée : le serveur démarre avec Windows (compte SYSTEM).');
    return;
  }
  throw new Error('Installation du service prise en charge sous Linux (systemd) et Windows seulement.');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(isSea() ? 2 : 2));
  if (args.flags.version || args.command === 'version') {
    console.log(`${APP_VERSION} (protocole ${SERVER_PROTOCOL})`);
    return;
  }
  if (args.flags.help || args.command === 'help') {
    console.log(HELP);
    return;
  }
  const dataDir = typeof args.flags.data === 'string' ? resolve(args.flags.data) : defaultDataDir();
  mkdirSync(dataDir, { recursive: true });
  const o = loadOptions(dataDir, args.flags);
  ensureFile(o);

  if (args.command === 'install-service' || args.command === 'uninstall-service') {
    serviceCommand(args.command === 'install-service', o);
    return;
  }

  if (args.command === 'reset-password' || args.command === 'create-admin') {
    const email = args.positional[0] ?? (typeof args.flags.email === 'string' ? args.flags.email : await ask('Adresse e-mail : '));
    const password = typeof args.flags.password === 'string' ? args.flags.password : await ask('Nouveau mot de passe : ', true);
    const app = new ServerApp({ options: { ...o, port: 0, host: '127.0.0.1', tlsCert: '', tlsKey: '', tlsPfx: '' }, log: () => undefined });
    try {
      if (args.command === 'reset-password') {
        const u = await app.accounts.resetPassword(email, password);
        console.log(`Mot de passe de ${u.email} changé ; ses sessions sont fermées.`);
      } else {
        const u = await app.accounts.create({ email, password, name: args.flags.name, role: 'admin' }, { id: null, name: 'Ligne de commande' });
        console.log(`Administrateur ${u.email} créé.`);
      }
    } finally {
      await app.close();
    }
    return;
  }

  if (args.command) {
    console.error(`Commande inconnue : ${args.command}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }

  const log = makeLogger(dataDir);
  let app: ServerApp;
  const restart = async (reason: string) => {
    log(`Redémarrage : ${reason}`);
    await new Promise((ok) => setTimeout(ok, 300));
    await app.close().catch(() => undefined);
    relaunch();
  };
  app = new ServerApp({ options: o, web: webAssets(isSea() ? null : join(__dirname, 'web')), log, restart });

  // Relance après mise à jour : l'ancien processus libère le port un instant après.
  let listening: { url: string; port: number } | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      listening = await app.listen();
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && process.env.MONOLITH_SERVER_RELAUNCHED && attempt < 30) {
        await new Promise((ok) => setTimeout(ok, 500));
        continue;
      }
      log(code === 'EADDRINUSE' ? `Le port ${o.port} est déjà utilisé : choisissez-en un autre (--port) ou arrêtez l'autre programme.` : `Démarrage impossible : ${(e as Error).message}`);
      await app.close().catch(() => undefined);
      process.exit(1);
    }
  }
  log(`Monolith Harness Server ${APP_VERSION} — ${listening.url} (données : ${dataDir})`);
  if (!isLoopback(o.host) && !tlsEnabled(o) && !o.behindProxy) {
    log('ATTENTION : serveur ouvert au réseau sans HTTPS. Les mots de passe et les échanges circulent en clair : configurez un certificat (--cert/--key ou --pfx) ou un proxy inverse HTTPS (--behind-proxy).');
  }
  if (isLoopback(o.host)) log('Accessible depuis ce poste seulement. Pour l’ouvrir au réseau : --host 0.0.0.0 (ou « host » dans data/server.json).');
  if (app.accounts.setupRequired()) {
    let code = app.db.setting('setup_token');
    if (!code) {
      code = randomBytes(9).toString('base64url');
      app.db.setSetting('setup_token', code);
    }
    writeFileSync(join(dataDir, 'setup-token.txt'), `${code}\n`, { mode: 0o600 });
    log(`Initialisation : ouvrez ${listening.url} pour créer le compte administrateur. Code demandé depuis un autre poste : ${code} (aussi dans ${join(dataDir, 'setup-token.txt')}).`);
  } else rmSync(join(dataDir, 'setup-token.txt'), { force: true });
  app.updates.start();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log('Arrêt du serveur…');
    await app.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  process.on('uncaughtException', (e) => log(`Erreur non gérée : ${e.stack ?? e.message}`));
  process.on('unhandledRejection', (e) => log(`Promesse rejetée non gérée : ${(e as Error)?.stack ?? String(e)}`));
}

void main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
