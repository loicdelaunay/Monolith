import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { HarnessError } from '@monolith/contracts';
import { globToRegExp } from '../permissions/engine.ts';
import { SKIP_DIRS } from './files.ts';

/**
 * Parcours et recherche de fichiers dans un thread séparé : le moteur continue de répondre pendant la
 * recherche, et une expression régulière trop coûteuse (retour arrière exponentiel, impossible à
 * interrompre autrement) est arrêtée avec son thread au lieu de bloquer toute l'application.
 */

interface WalkTask {
  kind: 'walk';
  root: string;
  glob: RegExp | null;
  /** Dossiers habituellement ignorés, mais visés explicitement par le motif. */
  allow: string[];
  max: number;
  includeDirs: boolean;
  /** false : seulement le contenu direct du dossier. */
  recursive: boolean;
}
interface GrepTask extends Omit<WalkTask, 'kind' | 'includeDirs' | 'recursive'> {
  kind: 'grep';
  /** Expression régulière, ou texte à trouver sans tenir compte de la casse. */
  pattern: RegExp | string;
  maxHits: number;
  maxFileBytes: number;
  maxLineChars: number;
}
type Task = WalkTask | GrepTask;

export interface WalkResult {
  paths: string[];
  truncated: boolean;
}
export interface GrepResult {
  hits: { path: string; line: number; text: string }[];
  scanned: number;
}

/**
 * Corps du thread. Fonction autonome (rien de son module n'est utilisable) : son code source est passé
 * au Worker, ce qui marche à l'identique dans l'application, le CLI en un seul fichier et le serveur.
 */
function workerMain(): void {
  const fs = process.getBuiltinModule('node:fs');
  const path = process.getBuiltinModule('node:path');
  const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
  const skip = new Set(workerData as string[]);

  function walk(t: { root: string; glob: RegExp | null; allow: string[]; max: number; includeDirs?: boolean; recursive?: boolean }) {
    const out: string[] = [];
    let truncated = false;
    // Liens symboliques en boucle : chaque dossier réel n'est visité qu'une fois.
    const seen = new Set<string>();
    const visit = (dir: string, prefix: string): void => {
      let entries: string[];
      try {
        const real = fs.realpathSync(dir);
        if (seen.has(real)) return;
        seen.add(real);
        entries = fs.readdirSync(dir).sort();
      } catch {
        return;
      }
      for (const name of entries) {
        const full = path.join(dir, name);
        const rel = prefix + name;
        let isDir: boolean;
        try {
          isDir = fs.statSync(full).isDirectory();
        } catch {
          continue;
        }
        if (isDir) {
          if (skip.has(name) && !t.allow.includes(name)) continue;
          if (t.includeDirs && (!t.glob || t.glob.test(rel))) out.push(`${rel}/`);
          if (out.length < t.max && t.recursive !== false) visit(full, `${rel}/`);
        } else if (!t.glob || t.glob.test(rel) || t.glob.test(name)) out.push(rel);
        if (out.length >= t.max) {
          truncated = true;
          return;
        }
      }
    };
    visit(t.root, '');
    return { paths: out, truncated };
  }

  function grep(t: GrepTask) {
    const hits: { path: string; line: number; text: string }[] = [];
    let scanned = 0;
    const { pattern } = t;
    const matches = typeof pattern === 'string' ? (line: string) => line.toLowerCase().includes(pattern) : (line: string) => pattern.test(line);
    for (const rel of walk(t).paths) {
      if (hits.length >= t.maxHits) break;
      const full = path.join(t.root, rel);
      let buf: Buffer;
      try {
        if (fs.statSync(full).size > t.maxFileBytes) continue;
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      if (buf.subarray(0, 8000).includes(0)) continue;
      scanned++;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < t.maxHits; i++) {
        const line = lines[i]!;
        if (matches(line)) hits.push({ path: rel, line: i + 1, text: line.length > t.maxLineChars ? `${line.slice(0, t.maxLineChars)}…` : line });
      }
    }
    return { hits, scanned };
  }

  parentPort!.on('message', (t: Task) => {
    try {
      parentPort!.postMessage({ ok: true, value: t.kind === 'walk' ? walk(t) : grep(t) });
    } catch (e) {
      parentPort!.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
}

const MAX_WORKERS = Math.max(2, Math.min(4, availableParallelism() - 1));
const IDLE_MS = 30_000;
const TIMEOUT_MS = 30_000;

const idle: { worker: Worker; timer: NodeJS.Timeout }[] = [];
let running = 0;
const waiting: (() => void)[] = [];

function take(): Worker {
  const ready = idle.pop();
  if (ready) {
    clearTimeout(ready.timer);
    return ready.worker;
  }
  const worker = new Worker(`(${workerMain.toString()})()`, { eval: true, workerData: [...SKIP_DIRS] });
  // Un thread qui échoue hors d'une recherche est simplement remplacé.
  worker.on('error', () => undefined);
  worker.on('exit', () => {
    const i = idle.findIndex((e) => e.worker === worker);
    if (i >= 0) clearTimeout(idle.splice(i, 1)[0]!.timer);
  });
  return worker;
}

/** Thread gardé un moment pour la recherche suivante ; il n'empêche jamais le processus de se fermer. */
function release(worker: Worker): void {
  worker.unref();
  const entry = {
    worker,
    timer: setTimeout(() => {
      const i = idle.indexOf(entry);
      if (i >= 0) idle.splice(i, 1);
      void worker.terminate();
    }, IDLE_MS),
  };
  entry.timer.unref();
  idle.push(entry);
}

async function run<T>(task: Task, signal: AbortSignal | undefined, timeoutMs = TIMEOUT_MS): Promise<T> {
  // La place est transmise telle quelle à la recherche suivante : `running` ne change pas.
  if (running >= MAX_WORKERS) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    signal?.throwIfAborted();
    const worker = take();
    worker.ref();
    let reusable = false;
    // Écouteurs retirés un par un : removeAllListeners retirerait aussi ceux de Node, et le thread ne répondrait plus.
    const off: (() => void)[] = [];
    const listen = (event: string, listener: (...args: never[]) => void) => {
      worker.on(event, listener as () => void);
      off.push(() => worker.off(event, listener as () => void));
    };
    let onAbort: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        listen('message', (m: { ok: true; value: T } | { ok: false; error: string }) => {
          reusable = true;
          if (m.ok) resolve(m.value);
          else reject(new Error(m.error));
        });
        listen('error', reject);
        listen('exit', () => reject(new Error('Recherche interrompue.')));
        timer = setTimeout(
          () => reject(new HarnessError('cancelled', `Recherche arrêtée après ${Math.round(timeoutMs / 1000)} s : expression régulière trop coûteuse ou dossier trop grand. Simplifiez l’expression (pas de répétitions imbriquées comme « (a+)+ ») ou précisez « path » et « glob ».`)),
          timeoutMs,
        );
        onAbort = () => reject(signal!.reason instanceof Error ? signal!.reason : new Error('Recherche annulée.'));
        signal?.addEventListener('abort', onAbort, { once: true });
        worker.postMessage(task);
      });
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      for (const f of off) f();
      if (reusable) release(worker);
      else void worker.terminate();
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const globOf = (glob: string | undefined) => ({ glob: glob ? globToRegExp(glob.replace(/^\.\//, '')) : null, allow: glob ? [...SKIP_DIRS].filter((d) => glob.includes(d)) : [] });

/** Parcours récursif borné, dossiers lourds ignorés sauf s'ils sont explicitement visés. */
export function walkFiles(root: string, opts: { pattern?: string; max: number; includeDirs?: boolean; recursive?: boolean; signal?: AbortSignal; timeoutMs?: number }): Promise<WalkResult> {
  return run({ kind: 'walk', root, ...globOf(opts.pattern), max: opts.max, includeDirs: opts.includeDirs ?? false, recursive: opts.recursive ?? true }, opts.signal, opts.timeoutMs);
}

/** Lignes correspondant à une expression régulière (ou contenant un texte, casse ignorée). */
export function grepFiles(root: string, pattern: RegExp | string, opts: { glob?: string; maxHits: number; maxFileBytes?: number; maxLineChars?: number; signal?: AbortSignal; timeoutMs?: number }): Promise<GrepResult> {
  return run(
    { kind: 'grep', root, ...globOf(opts.glob), pattern: typeof pattern === 'string' ? pattern.toLowerCase() : pattern, max: 20_000, maxHits: opts.maxHits, maxFileBytes: opts.maxFileBytes ?? 2 * 1024 * 1024, maxLineChars: opts.maxLineChars ?? 300 },
    opts.signal,
    opts.timeoutMs,
  );
}
