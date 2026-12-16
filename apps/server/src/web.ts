import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { isSea } from './services/updates.ts';

export interface WebFile {
  type: string;
  body: Buffer;
}

export interface WebAssets {
  get(path: string): WebFile | null;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
};

const typeOf = (path: string) => TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';

/** Interface d'administration : fichiers intégrés à l'exécutable autonome (assets SEA « web/… »), ou dossier construit. */
export function webAssets(dir: string | null): WebAssets | null {
  if (isSea()) {
    const sea = process.getBuiltinModule('node:sea') as { getAsset(key: string): ArrayBuffer };
    const cache = new Map<string, WebFile | null>();
    return {
      get(path) {
        const key = `web${path === '/' ? '/index.html' : path}`;
        if (cache.has(key)) return cache.get(key)!;
        let file: WebFile | null = null;
        try {
          file = { type: typeOf(key), body: Buffer.from(sea.getAsset(key)) };
        } catch {
          file = null;
        }
        cache.set(key, file);
        return file;
      },
    };
  }
  if (!dir || !existsSync(join(dir, 'index.html'))) return null;
  return {
    get(path) {
      const rel = normalize(path === '/' ? '/index.html' : path).replace(/^[/\\]+/, '');
      const abs = join(dir, rel);
      if (!abs.startsWith(dir + sep) || !existsSync(abs) || !statSync(abs).isFile()) return null;
      return { type: typeOf(abs), body: readFileSync(abs) };
    },
  };
}
