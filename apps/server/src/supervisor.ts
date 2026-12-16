import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_LOG = 5 * 1024 * 1024;
const STABLE_AFTER_MS = 60_000;
/** Code de sortie d'un redémarrage demandé (mise à jour installée, bouton Redémarrer) : relance immédiate. */
export const RESTART_EXIT_CODE = 75;

/**
 * Mode service (Windows) : lance le serveur dans un processus enfant et le relance s'il s'arrête (attente croissante
 * jusqu'à une minute, remise à zéro après une minute de fonctionnement ; immédiate après un redémarrage demandé).
 * Le chemin de l'exécutable est relu à chaque relance : un exécutable remplacé par une mise à jour est pris en compte.
 */
export function runSupervisor(launch: { file: string; args: string[] }, logFile: string, pidFile: string): void {
  mkdirSync(dirname(logFile), { recursive: true });
  try {
    writeFileSync(pidFile, String(process.pid));
  } catch {
    /* sans fichier PID, l'arrêt passe par le gestionnaire de tâches */
  }
  const log = (line: string) => {
    try {
      if (existsSync(logFile) && statSync(logFile).size > MAX_LOG) renameSync(logFile, `${logFile}.1`);
      appendFileSync(logFile, line.endsWith('\n') ? line : `${line}\n`);
    } catch {
      /* journal indisponible : le service continue */
    }
  };
  let delay = 1000;
  let child: ChildProcess | null = null;
  let stopping = false;
  const start = () => {
    const startedAt = Date.now();
    log(`[${new Date().toISOString()}] Démarrage du serveur : ${launch.file} ${launch.args.join(' ')}`);
    child = spawn(launch.file, launch.args, { env: { ...process.env, MONOLITH_SERVER_SUPERVISED: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout?.on('data', (c: Buffer) => log(c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => log(c.toString('utf8')));
    child.on('error', (e) => log(`[${new Date().toISOString()}] Lancement impossible : ${e.message}`));
    child.on('exit', (code, signal) => {
      child = null;
      if (stopping) return;
      if (Date.now() - startedAt > STABLE_AFTER_MS) delay = 1000;
      const requested = code === RESTART_EXIT_CODE;
      const wait = requested ? 300 : delay;
      log(`[${new Date().toISOString()}] Serveur arrêté (code ${code ?? '–'}${signal ? `, signal ${signal}` : ''})${requested ? ' : redémarrage demandé' : ''} ; relance dans ${Math.round(wait / 100) / 10} s`);
      setTimeout(start, wait);
      if (!requested) delay = Math.min(delay * 2, 60_000);
    });
  };
  const stop = () => {
    stopping = true;
    log(`[${new Date().toISOString()}] Arrêt du service demandé.`);
    if (!child) process.exit(0);
    child.once('exit', () => process.exit(0));
    child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  start();
}
