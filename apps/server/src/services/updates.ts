import { APP_VERSION, type ServerUpdateMode, type ServerUpdateState } from '@monolith/contracts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { HttpError } from '../http.ts';

/** Compare deux versions semver (préversions : alpha.2 < alpha.10 < version finale). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: (core ?? '').split('.').map((x) => Number(x) || 0), pre: pre ? pre.split('.') : [] };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre.length || !y.pre.length) return x.pre.length ? -1 : y.pre.length ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = Number(p);
    const qn = Number(q);
    const d = Number.isNaN(pn) || Number.isNaN(qn) ? p.localeCompare(q) : pn - qn;
    if (d) return Math.sign(d);
  }
  return 0;
}

export function isSea(): boolean {
  try {
    return (process.getBuiltinModule('node:sea') as { isSea(): boolean } | undefined)?.isSea() === true;
  } catch {
    return false;
  }
}

/** Nom du paquet publié pour cette plateforme. */
export function assetName(version: string, platform = process.platform): string | null {
  if (platform === 'win32') return `MonolithHarness-Server-v${version}-win-x64.exe`;
  if (platform === 'linux') return `MonolithHarness-Server-v${version}-linux-x64`;
  return null;
}

interface Release {
  version: string;
  url: string;
  notes: string;
  asset: string;
  downloadUrl: string;
  sha256: string;
  size: number;
}

const MAX_SIZE = 400 * 1024 * 1024;
const VERSION_RE = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/;

export interface UpdateHooks {
  mode(): ServerUpdateMode;
  feed(): string;
  dataDir: string;
  /** Prévenir les postes, fermer proprement et relancer le nouvel exécutable. */
  restart(reason: string): Promise<void>;
  log(message: string): void;
}

/**
 * Mises à jour du serveur : versions publiées (tags server-v*, vérifiées par empreinte SHA-256) et exécutable
 * déposé à côté du serveur (`<nom>.update`, pour les serveurs sans accès à Internet), installé sur action de
 * l'administrateur. L'ancien exécutable est gardé en `.previous` ; un exécutable qui ne démarre pas n'est jamais installé.
 */
export class Updates {
  private st: ServerUpdateState;
  private release: Release | null = null;
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private localCache: { key: string; version: string | null; error: string | null } | null = null;

  constructor(private readonly hooks: UpdateHooks) {
    const sea = isSea();
    this.st = {
      current: APP_VERSION,
      mode: hooks.mode(),
      checking: false,
      checkedAt: null,
      error: null,
      available: null,
      local: null,
      canApply: sea && !!assetName(APP_VERSION),
      reason: sea ? (assetName(APP_VERSION) ? null : 'Plateforme sans paquet publié') : 'Serveur lancé depuis les sources (node) : mise à jour automatique réservée à l’exécutable autonome',
      installing: false,
    };
  }

  /** Vérifications périodiques (toutes les 6 h ; la première 20 s après le démarrage). */
  start(): void {
    this.stop();
    if (this.hooks.mode() === 'off') return;
    this.first = setTimeout(() => void this.check().catch(() => undefined), 20_000);
    this.timer = setInterval(() => void this.check().catch(() => undefined), 6 * 3600_000);
    this.first.unref();
    this.timer.unref();
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = this.timer = null;
  }

  latestVersion(): string | null {
    return this.release?.version ?? null;
  }

  async state(): Promise<ServerUpdateState> {
    this.st.mode = this.hooks.mode();
    this.st.local = await this.detectLocal();
    return { ...this.st };
  }

  async check(): Promise<ServerUpdateState> {
    if (this.st.checking) return this.state();
    this.st.checking = true;
    this.st.error = null;
    try {
      const res = await fetch(this.hooks.feed(), { headers: { accept: 'application/vnd.github+json', 'user-agent': 'MonolithHarness-Server/3' }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.release = this.pick((await res.json()) as unknown[]);
      this.st.available = this.release ? { version: this.release.version, url: this.release.url, notes: this.release.notes, asset: this.release.asset, size: this.release.size } : null;
      this.st.checkedAt = new Date().toISOString();
      if (this.release && this.hooks.mode() === 'auto' && this.st.canApply && !this.st.installing) {
        this.hooks.log(`Mise à jour automatique vers ${this.release.version}…`);
        void this.installRelease().catch((e: Error) => this.hooks.log(`Mise à jour automatique impossible : ${e.message}`));
      }
    } catch (e) {
      this.st.error = `Vérification impossible : ${(e as Error).message}`;
      this.st.checkedAt = new Date().toISOString();
    } finally {
      this.st.checking = false;
    }
    return this.state();
  }

  private pick(list: unknown[]): Release | null {
    const allowPre = APP_VERSION.includes('-');
    const found: Release[] = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const rel = raw as { draft?: boolean; prerelease?: boolean; tag_name?: string; html_url?: string; body?: string; assets?: { name?: string; browser_download_url?: string; digest?: string; size?: number }[] };
      if (rel.draft || !rel.tag_name?.startsWith('server-v') || (rel.prerelease && !allowPre)) continue;
      const version = rel.tag_name.slice('server-v'.length);
      if (compareVersions(version, APP_VERSION) <= 0) continue;
      const name = assetName(version);
      const asset = (rel.assets ?? []).find((a) => a.name === name && typeof a.browser_download_url === 'string' && /^https:\/\/github\.com\//.test(a.browser_download_url) && /^sha256:[0-9a-f]{64}$/i.test(a.digest ?? '') && (a.size ?? 0) > 0 && (a.size ?? 0) <= MAX_SIZE);
      if (!asset) continue;
      found.push({
        version,
        url: typeof rel.html_url === 'string' ? rel.html_url : '',
        notes: (rel.body ?? '').slice(0, 4000),
        asset: asset.name!,
        downloadUrl: asset.browser_download_url!,
        sha256: asset.digest!.slice(7).toLowerCase(),
        size: asset.size!,
      });
    }
    return found.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
  }

  private updatesDir(): string {
    const dir = join(this.hooks.dataDir, 'updates');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Exécutable `*.update` déposé dans le dossier du serveur (le plus récent), avec sa version. */
  private async detectLocal(): Promise<ServerUpdateState['local']> {
    if (!isSea()) return null;
    const dir = dirname(process.execPath);
    let best: { file: string; mtime: number; size: number } | null = null;
    try {
      for (const name of readdirSync(dir)) {
        if (!name.toLowerCase().endsWith('.update')) continue;
        const st = statSync(join(dir, name));
        if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { file: name, mtime: st.mtimeMs, size: st.size };
      }
    } catch {
      return null;
    }
    if (!best) {
      this.localCache = null;
      return null;
    }
    const key = `${best.file}|${best.mtime}|${best.size}`;
    if (this.localCache?.key !== key) {
      try {
        this.localCache = { key, version: await this.probe(join(dir, best.file)), error: null };
      } catch (e) {
        this.localCache = { key, version: null, error: (e as Error).message };
      }
    }
    return { file: best.file, version: this.localCache.version, error: this.localCache.error };
  }

  /** Lance une copie du candidat avec --version : il doit démarrer et annoncer sa version. */
  private probe(file: string): Promise<string> {
    const copy = join(this.updatesDir(), process.platform === 'win32' ? 'candidate.exe' : 'candidate');
    rmSync(copy, { force: true });
    copyFileSync(file, copy);
    if (process.platform !== 'win32') chmodSync(copy, 0o755);
    return new Promise((resolve, reject) => {
      execFile(copy, ['--version'], { timeout: 20_000, windowsHide: true }, (err, stdout) => {
        const v = VERSION_RE.exec(String(stdout))?.[1];
        if (v) resolve(v);
        else reject(new Error(err ? `ne démarre pas (${err.message.split('\n')[0]})` : 'version illisible'));
      });
    });
  }

  private async download(r: Release): Promise<string> {
    const dest = join(this.updatesDir(), r.asset);
    const part = `${dest}.part`;
    const res = await fetch(r.downloadUrl, { headers: { 'user-agent': 'MonolithHarness-Server/3' }, redirect: 'follow', signal: AbortSignal.timeout(30 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`Téléchargement : HTTP ${res.status}`);
    const hash = createHash('sha256');
    const out = createWriteStream(part);
    let size = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > r.size) throw new Error('Paquet plus grand qu’annoncé');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise<void>((ok) => out.once('drain', () => ok()));
      }
    } finally {
      await new Promise<void>((ok) => out.end(() => ok()));
    }
    if (hash.digest('hex') !== r.sha256) {
      rmSync(part, { force: true });
      throw new Error('Empreinte SHA-256 différente de celle publiée : paquet rejeté');
    }
    rmSync(dest, { force: true });
    renameSync(part, dest);
    return dest;
  }

  /** Remplace l'exécutable (l'ancien devient `.previous`) puis redémarre. */
  private async swap(file: string, version: string, reason: string): Promise<void> {
    const exe = process.execPath;
    const previous = `${exe}.previous`;
    const probed = await this.probe(file);
    if (probed !== version) throw new Error(`L’exécutable annonce la version ${probed} au lieu de ${version}`);
    rmSync(previous, { force: true });
    renameSync(exe, previous);
    try {
      copyFileSync(file, exe);
      if (process.platform !== 'win32') chmodSync(exe, 0o755);
    } catch (e) {
      rmSync(exe, { force: true });
      renameSync(previous, exe);
      throw e;
    }
    this.hooks.log(`Version ${version} installée (ancien exécutable : ${basename(previous)}). Redémarrage…`);
    await this.hooks.restart(reason);
  }

  private guard(): void {
    if (!this.st.canApply) throw new HttpError(409, 'unavailable', this.st.reason ?? 'Mise à jour impossible');
    if (this.st.installing) throw new HttpError(409, 'busy', 'Installation déjà en cours');
  }

  async installRelease(): Promise<void> {
    this.guard();
    const r = this.release;
    if (!r) throw new HttpError(409, 'invalid_argument', 'Aucune version plus récente connue : vérifiez d’abord.');
    this.st.installing = true;
    try {
      const file = await this.download(r);
      await this.swap(file, r.version, `mise à jour vers ${r.version}`);
    } catch (e) {
      this.st.error = `Installation impossible : ${(e as Error).message}`;
      throw new HttpError(500, 'update_failed', this.st.error);
    } finally {
      this.st.installing = false;
    }
  }

  /** Exécutable déposé à côté du serveur : vérifié (démarre, plus récent), installé, puis le fichier `.update` est retiré. */
  async installLocal(allowOlder = false): Promise<void> {
    this.guard();
    const local = await this.detectLocal();
    if (!local) throw new HttpError(404, 'not_found', 'Aucun fichier .update à côté de l’exécutable du serveur');
    if (!local.version) throw new HttpError(409, 'invalid_argument', `Le fichier ${local.file} n’est pas un exécutable du serveur valide (${local.error ?? 'version illisible'})`);
    if (!allowOlder && compareVersions(local.version, APP_VERSION) <= 0) throw new HttpError(409, 'invalid_argument', `Le fichier ${local.file} contient la version ${local.version}, qui n’est pas plus récente que ${APP_VERSION}`);
    this.st.installing = true;
    const src = join(dirname(process.execPath), local.file);
    const staged = join(this.updatesDir(), `local-${local.version}${process.platform === 'win32' ? '.exe' : ''}`);
    try {
      copyFileSync(src, staged);
      rmSync(src, { force: true });
      this.localCache = null;
      await this.swap(staged, local.version, `mise à jour locale vers ${local.version}`);
    } catch (e) {
      // Le fichier .update est remis en place si l'installation échoue.
      if (!existsSync(src) && existsSync(staged)) copyFileSync(staged, src);
      this.st.error = `Installation impossible : ${(e as Error).message}`;
      throw new HttpError(500, 'update_failed', this.st.error);
    } finally {
      this.st.installing = false;
    }
  }
}
