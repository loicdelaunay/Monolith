import { SERVER_DEFAULT_PORT, type ServerUpdateMode } from '@monolith/contracts';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createSecureContext } from 'node:tls';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Configuration d'écoute et de maintenance. Priorité : valeurs par défaut, server.json, variables MONOLITH_SERVER_*, ligne de commande. */
export interface ServerOptions {
  /** Nom affiché aux postes et dans l'administration. */
  name: string;
  /** Interface d'écoute : boucle locale par défaut ; « 0.0.0.0 » ouvre le serveur au réseau. */
  host: string;
  /** Port de l'interface web et de l'API. */
  port: number;
  /** HTTPS : certificat et clé PEM, ou fichier PFX/P12 (avec son mot de passe). */
  tlsCert: string;
  tlsKey: string;
  tlsPfx: string;
  tlsPassphrase: string;
  /** Derrière un proxy inverse qui termine TLS : en-têtes X-Forwarded-* acceptés. */
  behindProxy: boolean;
  /** off : jamais ; notify : signaler dans l'administration ; auto : installer et redémarrer. */
  updateMode: ServerUpdateMode;
  /** Liste des versions publiées (API GitHub du projet). */
  updateFeed: string;
  /** Dossier des données (base, base de connaissance, journaux, clé de chiffrement). */
  dataDir: string;
}

/** Champs enregistrés dans server.json (le dossier des données n'y figure pas : c'est lui qui contient le fichier). */
export type FileOptions = Omit<ServerOptions, 'dataDir'>;

export const DEFAULT_FEED = 'https://api.github.com/repos/loicdelaunay/Monolith/releases?per_page=100';

export function defaults(dataDir: string): ServerOptions {
  return {
    name: 'Monolith Server',
    host: '127.0.0.1',
    port: SERVER_DEFAULT_PORT,
    tlsCert: '',
    tlsKey: '',
    tlsPfx: '',
    tlsPassphrase: '',
    behindProxy: false,
    updateMode: 'notify',
    updateFeed: DEFAULT_FEED,
    dataDir,
  };
}

const MODES: ServerUpdateMode[] = ['off', 'notify', 'auto'];

export interface ParsedArgs {
  command: string | null;
  positional: string[];
  flags: Record<string, string | true>;
}

/** `--port 5800`, `--port=5800`, `--behind-proxy` ; le premier mot sans tiret est la commande. */
export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | true> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[a.slice(2)] = next;
          i++;
        } else flags[a.slice(2)] = true;
      }
    } else positional.push(a);
  }
  return { command: positional.shift() ?? null, positional, flags };
}

function apply(o: ServerOptions, src: Record<string, unknown>, base: string): void {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : null);
  const path = (v: unknown) => {
    const s = str(v);
    return s ? (isAbsolute(s) ? s : resolve(base, s)) : s === '' ? '' : null;
  };
  const n = str(src.name);
  if (n) o.name = n.slice(0, 80);
  const h = str(src.host);
  if (h) o.host = h;
  const port = Number(src.port);
  if (src.port !== undefined && Number.isInteger(port) && port > 0 && port < 65536) o.port = port;
  for (const [k, key] of [
    ['tlsCert', 'tlsCert'],
    ['tlsKey', 'tlsKey'],
    ['tlsPfx', 'tlsPfx'],
  ] as const) {
    const v = path(src[k]);
    if (v !== null) o[key] = v;
  }
  if (typeof src.tlsPassphrase === 'string') o.tlsPassphrase = src.tlsPassphrase;
  if (src.behindProxy !== undefined) o.behindProxy = src.behindProxy === true || src.behindProxy === 'true' || src.behindProxy === '1';
  const mode = str(src.updateMode);
  if (mode && MODES.includes(mode as ServerUpdateMode)) o.updateMode = mode as ServerUpdateMode;
  const feed = str(src.updateFeed);
  if (feed) o.updateFeed = feed;
}

export function configFile(dataDir: string): string {
  return join(dataDir, 'server.json');
}

/** Lit server.json, puis les variables d'environnement, puis la ligne de commande. */
export function loadOptions(dataDir: string, flags: Record<string, string | true>, env: NodeJS.ProcessEnv = process.env): ServerOptions {
  const o = defaults(dataDir);
  const file = configFile(dataDir);
  if (existsSync(file)) {
    try {
      apply(o, JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>, dataDir);
    } catch (e) {
      throw new Error(`server.json illisible (${(e as Error).message}) : corrigez ou supprimez ${file}`);
    }
  }
  const fromEnv: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith('MONOLITH_SERVER_') || v === undefined) continue;
    const key = k.slice(16).toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    fromEnv[key] = v;
  }
  apply(o, fromEnv, process.cwd());
  const fromArgs: Record<string, unknown> = {};
  const map: Record<string, string> = { cert: 'tlsCert', key: 'tlsKey', pfx: 'tlsPfx', 'cert-password': 'tlsPassphrase', 'behind-proxy': 'behindProxy', update: 'updateMode', 'update-feed': 'updateFeed' };
  for (const [k, v] of Object.entries(flags)) {
    const key = map[k] ?? k;
    fromArgs[key] = v === true ? 'true' : v;
  }
  if (flags['no-update-check'] === true) fromArgs.updateMode = 'off';
  apply(o, fromArgs, process.cwd());
  return o;
}

/** Écrit la configuration par défaut la première fois, pour que l'administrateur la trouve et la modifie. */
export function ensureFile(o: ServerOptions): void {
  const file = configFile(o.dataDir);
  if (existsSync(file)) return;
  mkdirSync(dirname(file), { recursive: true });
  const { dataDir: _ignored, ...rest } = o;
  writeFileSync(file, `${JSON.stringify(rest, null, 2)}\n`, { mode: 0o600 });
}

/** server.json après modification (sans l'écrire) : sert à vérifier les réglages avant de les enregistrer. */
export function previewFileOptions(dataDir: string, patch: Partial<FileOptions>): FileOptions {
  const file = configFile(dataDir);
  let current: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      current = {};
    }
  }
  const merged = defaults(dataDir);
  apply(merged, { ...current, ...patch }, dataDir);
  const { dataDir: _ignored, ...rest } = merged;
  return rest;
}

/** Modifie server.json (administration) : les changements d'écoute s'appliquent au redémarrage. */
export function saveFileOptions(dataDir: string, patch: Partial<FileOptions>): FileOptions {
  const rest = previewFileOptions(dataDir, patch);
  writeFileSync(configFile(dataDir), `${JSON.stringify(rest, null, 2)}\n`, { mode: 0o600 });
  return rest;
}

/**
 * Réglages HTTPS inutilisables (fichier absent, illisible, certificat ou mot de passe refusé) : message à afficher,
 * sinon null. Vérifié avant d'enregistrer les réglages et au démarrage.
 */
export function tlsProblem(o: Pick<ServerOptions, 'tlsCert' | 'tlsKey' | 'tlsPfx' | 'tlsPassphrase'>): string | null {
  const readable = (path: string, setting: string): string | null => {
    try {
      if (!statSync(path).isFile()) return `HTTPS : « ${path} » n’est pas un fichier (réglage ${setting} de data/server.json).`;
      readFileSync(path);
      return null;
    } catch {
      return `HTTPS : fichier introuvable ou illisible « ${path} » (réglage ${setting} de data/server.json). Corrigez le chemin, ou videz ${setting} pour démarrer sans HTTPS.`;
    }
  };
  const passphrase = o.tlsPassphrase || undefined;
  try {
    if (o.tlsPfx) {
      const p = readable(o.tlsPfx, 'tlsPfx');
      if (p) return p;
      createSecureContext({ pfx: readFileSync(o.tlsPfx), passphrase });
      return null;
    }
    if (!o.tlsCert && !o.tlsKey) return null;
    if (!o.tlsCert || !o.tlsKey) return 'HTTPS : indiquez à la fois le certificat (tlsCert) et la clé privée (tlsKey), ou un fichier PFX (tlsPfx).';
    const p = readable(o.tlsCert, 'tlsCert') ?? readable(o.tlsKey, 'tlsKey');
    if (p) return p;
    createSecureContext({ cert: readFileSync(o.tlsCert), key: readFileSync(o.tlsKey), passphrase });
    return null;
  } catch (e) {
    return `HTTPS : certificat refusé (${(e as Error).message}). Vérifiez le fichier et son mot de passe (tlsPassphrase).`;
  }
}

export const isLoopback = (host: string): boolean => host === '127.0.0.1' || host === 'localhost' || host === '::1';
export const tlsEnabled = (o: ServerOptions): boolean => !!(o.tlsPfx || (o.tlsCert && o.tlsKey));
