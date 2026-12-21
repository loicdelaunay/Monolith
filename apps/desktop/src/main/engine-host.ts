import { MessageChannelMain, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EngineProblem } from '../shared/bridge.ts';

interface ReadyMessage {
  type: 'ready';
  dataDir: string;
  titleBar: 'custom' | 'system';
  zoom: number;
  readOnly: boolean;
}

type EngineMessage =
  | ReadyMessage
  | { type: 'fatal'; message: string; backup?: { name: string; createdAt: string } | null; backupDir?: string | null }
  | { type: 'pong' }
  | { type: 'settings'; titleBar: 'custom' | 'system'; zoom: number }
  | { type: 'host-request'; id: number; method: string; params: Record<string, unknown> };

/** Démarrage refusé par le moteur (base illisible, verrouillée…) ou arrêt avant d'être prêt. */
export class EngineStartError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    /** Base illisible : dernière sauvegarde utilisable, et dossier où demander sa restauration. */
    readonly backup: { name: string; createdAt: string; dir: string } | null = null,
  ) {
    super(message);
  }
}

/** Nom lu au démarrage du moteur (`RESTORE_MARKER` de @monolith/core). */
const RESTORE_MARKER = 'restore-pending.json';
const PING_MS = 5_000;
/** Signes de vie manqués de suite avant de déclarer le moteur bloqué (15 s environ). */
const MISSED_PINGS = 3;

/**
 * Cycle de vie du processus moteur. En cas d'arrêt inattendu, il est relancé (au plus
 * 3 fois par minute) et les fenêtres reçoivent un nouveau port. Tout ce qui empêche l'application de
 * répondre est signalé par `problem` : arrêts répétés, relance impossible, ou moteur qui tourne mais ne
 * répond plus (null quand il répond de nouveau). Les fenêtres l'affichent et proposent de le relancer.
 */
export class EngineHost extends EventEmitter {
  private child: UtilityProcess | null = null;
  private stopping = false;
  private restarts: number[] = [];
  private backup: EngineStartError['backup'] = null;
  private missed = 0;
  private watchdog: NodeJS.Timeout | null = null;
  /** Problème en cours, affiché aussi par une fenêtre ouverte après coup. */
  problem: EngineProblem | null = null;
  private readonly clients = new Set<WebContents>();
  dataDir: string | null = null;
  titleBar: 'custom' | 'system' = 'custom';
  /** Services hôte demandés par le moteur (navigateur intégré, captures). */
  hostHandler: ((method: string, params: Record<string, unknown>) => Promise<unknown>) | null = null;

  constructor(private readonly options: { entry: string; env: Record<string, string> }) {
    super();
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(this.options.entry, [], {
        serviceName: 'Monolith Harness Engine',
        env: { ...process.env, ...this.options.env },
        stdio: 'inherit',
      });
      this.child = child;
      let ready = false;
      child.on('message', (msg: EngineMessage) => {
        if (this.child !== child) return;
        if (msg.type === 'ready') {
          ready = true;
          this.dataDir = msg.dataDir;
          this.titleBar = msg.titleBar;
          this.watch();
          resolve();
        } else if (msg.type === 'fatal') {
          reject(new EngineStartError(msg.message, null, msg.backup && msg.backupDir ? { ...msg.backup, dir: msg.backupDir } : null));
        } else if (msg.type === 'pong') {
          this.missed = 0;
          if (this.problem?.kind === 'unresponsive') this.setProblem(null);
        } else if (msg.type === 'settings') {
          this.titleBar = msg.titleBar;
        } else if (msg.type === 'host-request') {
          const reply = (body: { result?: unknown; error?: string }) => this.child?.postMessage({ type: 'host-response', id: msg.id, ...body });
          if (!this.hostHandler) reply({ error: 'Services hôte indisponibles.' });
          else
            this.hostHandler(msg.method, msg.params).then(
              (result) => reply({ result }),
              (e: unknown) => reply({ error: e instanceof Error ? e.message : String(e) }),
            );
        }
      });
      child.on('exit', (code) => {
        // Processus remplacé par une relance demandée : son arrêt était voulu.
        if (this.child !== child) return;
        this.child = null;
        this.unwatch();
        if (!ready) {
          reject(new EngineStartError(`Le moteur s’est arrêté au démarrage (code ${code}).`, code));
          return;
        }
        if (this.stopping) return;
        console.error(`Moteur arrêté de façon inattendue (code ${code}).`);
        const now = Date.now();
        this.restarts = this.restarts.filter((t) => now - t < 60_000);
        if (this.restarts.length >= 3) {
          this.setProblem({ kind: 'stopped', code, message: null, backup: null });
          return;
        }
        this.restarts.push(now);
        this.relaunch().catch((e: unknown) => console.error('Relance du moteur impossible :', e));
      });
    });
  }

  /** Démarre et reconnecte les fenêtres ; un échec est affiché au lieu de laisser l'application muette. */
  private async relaunch(): Promise<void> {
    try {
      await this.start();
    } catch (error) {
      const e = error instanceof EngineStartError ? error : new EngineStartError(error instanceof Error ? error.message : String(error));
      this.child = null;
      this.backup = e.backup;
      this.setProblem({ kind: 'start', code: e.code, message: e.message, backup: e.backup && { name: e.backup.name, createdAt: e.backup.createdAt } });
      throw e;
    }
    this.setProblem(null);
    for (const wc of this.clients) if (!wc.isDestroyed()) this.connect(wc);
    this.emit('restarted');
  }

  private setProblem(problem: EngineProblem | null): void {
    if (!problem && !this.problem) return;
    this.problem = problem;
    this.emit('problem', problem);
  }

  /** Surveillance : compte les signes de vie manqués (et non l'heure, faussée par une mise en veille). */
  private watch(): void {
    this.unwatch();
    this.watchdog = setInterval(() => {
      if (!this.child) return;
      if (this.missed++ >= MISSED_PINGS && !this.problem) {
        console.error('Le moteur ne répond plus.');
        this.setProblem({ kind: 'unresponsive', code: null, message: null, backup: null });
      }
      this.child.postMessage({ type: 'ping' });
    }, PING_MS);
  }

  private unwatch(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.missed = 0;
  }

  /** Crée un canal direct fenêtre ↔ moteur ; le processus principal ne relaie aucun message. */
  connect(wc: WebContents): void {
    if (this.child) {
      const { port1, port2 } = new MessageChannelMain();
      this.child.postMessage({ type: 'connect' }, [port1]);
      wc.postMessage('engine:port', null, [port2]);
    }
    if (!this.clients.has(wc)) {
      this.clients.add(wc);
      wc.once('destroyed', () => this.clients.delete(wc));
    }
  }

  /**
   * Relance demandée par l'utilisateur, moteur arrêté ou bloqué (alors arrêté de force). Avec
   * `restoreBackup`, la dernière sauvegarde utilisable remplace la base illisible au démarrage.
   */
  async restart(restoreBackup = false): Promise<void> {
    if (!this.problem) return;
    const stuck = this.child;
    if (stuck) {
      this.child = null;
      this.unwatch();
      await kill(stuck);
    }
    if (restoreBackup) this.requestRestore(this.backup);
    this.restarts = [];
    await this.relaunch();
  }

  /** Restauration appliquée par le moteur à son prochain démarrage, avant d'ouvrir la base. */
  requestRestore(backup: EngineStartError['backup']): void {
    if (!backup) throw new Error('Aucune sauvegarde utilisable.');
    writeFileSync(join(backup.dir, RESTORE_MARKER), JSON.stringify({ name: backup.name, requestedAt: new Date().toISOString() }), 'utf8');
    this.backup = null;
  }

  stop(): void {
    this.stopping = true;
    this.unwatch();
    this.child?.postMessage({ type: 'shutdown' });
    // Un moteur bloqué ne lit plus ce message : il ne doit pas survivre à l'application.
    if (this.problem?.kind === 'unresponsive' && this.child) void kill(this.child);
  }
}

/** Arrêt forcé (le processus bloqué ne traite plus aucun message), attendu au plus 5 secondes. */
function kill(child: UtilityProcess): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      if (child.pid) process.kill(child.pid, 'SIGKILL');
      else child.kill();
    } catch {
      child.kill();
    }
  });
}
