import type { KbEntry, KbRoot, KbRootId, KbSearchHit } from '@monolith/contracts';
import { createReadStream, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import type { ServerResponse } from 'node:http';
import { HttpError, badRequest, notFound, securityHeaders } from '../http.ts';

const MAX_ENTRIES = 5000;
const TEXT_EXT = new Set(
  'md markdown txt text csv tsv json jsonl yaml yml xml html htm js mjs cjs ts tsx jsx py java cs go rs sql sh bash ps1 bat ini toml cfg conf log rst adoc tex c cc cpp h hpp php rb kt kts swift vue css scss less svg env properties gradle dockerfile makefile'.split(' '),
);
const TYPES: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export const isTextFile = (path: string): boolean => {
  const ext = extname(path).slice(1).toLowerCase();
  return TEXT_EXT.has(ext) || TEXT_EXT.has(path.split('/').pop()!.toLowerCase());
};

/** Base de connaissance : dossiers et fichiers en lecture seule pour les postes, gérés depuis l'administration (ou directement sur le disque). */
export class Knowledge {
  constructor(private readonly base: string) {
    mkdirSync(join(base, 'global'), { recursive: true });
    mkdirSync(join(base, 'spaces'), { recursive: true });
  }

  rootDir(root: KbRootId): string {
    if (root === 'global') return join(this.base, 'global');
    const m = /^space:(\d+)$/.exec(root);
    if (!m) throw badRequest('Racine invalide');
    const dir = join(this.base, 'spaces', m[1]!);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  static parseRoot(value: unknown): KbRootId {
    if (value === 'global') return 'global';
    if (typeof value === 'string' && /^space:\d+$/.test(value)) return value as KbRootId;
    throw badRequest('Racine invalide (global ou space:<id>)');
  }

  /** Chemin relatif sûr : séparateurs normalisés, ni `..`, ni chemin absolu, ni fichier caché. */
  static cleanPath(value: unknown, allowEmpty = false): string {
    const raw = typeof value === 'string' ? value : '';
    if (raw.includes('\0') || raw.length > 1000) throw badRequest('Chemin invalide');
    const segs = raw.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
    if (segs.some((s) => s === '..' || s.startsWith('.') || /[<>:"|?*\u0000-\u001f]/.test(s) || s.length > 200)) throw badRequest('Chemin invalide');
    if (!segs.length && !allowEmpty) throw badRequest('Chemin requis');
    return segs.join('/');
  }

  /** Chemin absolu dans la racine ; un lien symbolique qui en sortirait est refusé. */
  resolve(root: KbRootId, rel: string): string {
    const dir = this.rootDir(root);
    const abs = rel ? join(dir, ...rel.split('/')) : dir;
    if (existsSync(abs)) {
      const real = realpathSync(abs);
      const realRoot = realpathSync(dir);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) throw badRequest('Chemin hors de la base de connaissance');
    }
    return abs;
  }

  async tree(root: KbRootId, label: string): Promise<KbRoot> {
    const dir = this.rootDir(root);
    const entries: KbEntry[] = [];
    let truncated = false;
    const walk = async (abs: string, depth: number): Promise<void> => {
      if (depth > 20) return;
      let items;
      try {
        items = await readdir(abs, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const it of items) {
        if (it.name.startsWith('.')) continue;
        if (entries.length >= MAX_ENTRIES) {
          truncated = true;
          return;
        }
        const full = join(abs, it.name);
        const rel = relative(dir, full).split(sep).join('/');
        if (it.isDirectory()) {
          entries.push({ path: rel, dir: true, size: 0, modifiedAt: (await stat(full).catch(() => null))?.mtime.toISOString() ?? '' });
          await walk(full, depth + 1);
        } else if (it.isFile()) {
          const st = await stat(full).catch(() => null);
          if (st) entries.push({ path: rel, dir: false, size: st.size, modifiedAt: st.mtime.toISOString() });
        }
      }
    };
    await walk(dir, 0);
    return { id: root, label, entries, truncated };
  }

  /** Lecture d'un fichier par un poste ou l'administration (jamais interprété par le navigateur). */
  send(root: KbRootId, rel: string, res: ServerResponse, download: boolean): void {
    const abs = this.resolve(root, Knowledge.cleanPath(rel));
    const st = existsSync(abs) ? statSync(abs) : null;
    if (!st?.isFile()) throw notFound('Fichier introuvable');
    const ext = extname(abs).toLowerCase();
    const type = TYPES[ext] ?? (isTextFile(abs) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
    const name = rel.split('/').pop()!;
    res.writeHead(200, {
      ...securityHeaders(),
      'content-type': type,
      'content-length': String(st.size),
      'content-security-policy': 'sandbox',
      'cache-control': 'no-store',
      'content-disposition': `${download || /\.(html?|svg|xml)$/i.test(name) ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
      'last-modified': st.mtime.toUTCString(),
    });
    createReadStream(abs).pipe(res);
  }

  async readText(root: KbRootId, rel: string, maxBytes = 2 * 1024 * 1024): Promise<string> {
    const abs = this.resolve(root, Knowledge.cleanPath(rel));
    const st = existsSync(abs) ? statSync(abs) : null;
    if (!st?.isFile()) throw notFound('Fichier introuvable');
    if (st.size > maxBytes) throw new HttpError(413, 'too_large', 'Fichier trop volumineux pour une lecture texte');
    return readFile(abs, 'utf8');
  }

  /** Recherche plein texte dans les fichiers texte (≤ 2 Mo) : lignes qui contiennent le plus de mots de la requête. */
  async search(roots: { id: KbRootId; label: string }[], query: string, limit = 40): Promise<KbSearchHit[]> {
    const terms = query
      .toLowerCase()
      .split(/[^\p{L}\p{N}_.-]+/u)
      .filter((w) => w.length > 1)
      .slice(0, 8);
    if (!terms.length) return [];
    const hits: (KbSearchHit & { score: number })[] = [];
    for (const r of roots) {
      const tree = await this.tree(r.id, r.label);
      for (const e of tree.entries) {
        if (e.dir || e.size > 2 * 1024 * 1024 || !isTextFile(e.path)) continue;
        const nameScore = terms.filter((t) => e.path.toLowerCase().includes(t)).length;
        let text: string;
        try {
          text = await readFile(join(this.rootDir(r.id), ...e.path.split('/')), 'utf8');
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        let best = 0;
        for (let i = 0; i < lines.length; i++) {
          const low = lines[i]!.toLowerCase();
          const score = terms.filter((t) => low.includes(t)).length;
          if (!score) continue;
          best = Math.max(best, score);
          hits.push({ root: r.id, path: e.path, line: i + 1, snippet: lines[i]!.trim().slice(0, 300), score: score * 10 + nameScore });
        }
        if (!best && nameScore) hits.push({ root: r.id, path: e.path, line: 0, snippet: '', score: nameScore * 5 });
      }
    }
    return hits
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ score: _s, ...h }) => h);
  }

  mkdir(root: KbRootId, rel: string): void {
    mkdirSync(this.resolve(root, Knowledge.cleanPath(rel)), { recursive: true });
  }

  write(root: KbRootId, rel: string, data: Buffer): void {
    const clean = Knowledge.cleanPath(rel);
    const parent = clean.split('/').slice(0, -1).join('/');
    if (parent) mkdirSync(this.resolve(root, parent), { recursive: true });
    const abs = this.resolve(root, clean);
    if (existsSync(abs) && statSync(abs).isDirectory()) throw badRequest('Un dossier porte déjà ce nom');
    writeFileSync(abs, data);
  }

  remove(root: KbRootId, rel: string): void {
    const abs = this.resolve(root, Knowledge.cleanPath(rel));
    if (!existsSync(abs)) throw notFound('Introuvable');
    rmSync(abs, { recursive: true, force: true });
  }

  move(root: KbRootId, from: string, to: string): void {
    const src = this.resolve(root, Knowledge.cleanPath(from));
    const destRel = Knowledge.cleanPath(to);
    if (!existsSync(src)) throw notFound('Introuvable');
    if (destRel === from || destRel.startsWith(`${Knowledge.cleanPath(from)}/`)) throw badRequest('Destination invalide');
    const parent = destRel.split('/').slice(0, -1).join('/');
    if (parent) mkdirSync(this.resolve(root, parent), { recursive: true });
    const dest = this.resolve(root, destRel);
    if (existsSync(dest)) throw badRequest('La destination existe déjà');
    renameSync(src, dest);
  }

  /** Suppression d'un espace : sa base part avec lui. */
  dropSpace(spaceId: number): void {
    rmSync(join(this.base, 'spaces', String(spaceId)), { recursive: true, force: true });
  }

  async stats(): Promise<{ files: number; bytes: number }> {
    let files = 0;
    let bytes = 0;
    const walk = async (abs: string, depth: number): Promise<void> => {
      if (depth > 22) return;
      const items = await readdir(abs, { withFileTypes: true }).catch(() => []);
      for (const it of items) {
        if (it.name.startsWith('.')) continue;
        const full = join(abs, it.name);
        if (it.isDirectory()) await walk(full, depth + 1);
        else if (it.isFile()) {
          files++;
          bytes += (await stat(full).catch(() => null))?.size ?? 0;
        }
      }
    };
    await walk(this.base, 0);
    return { files, bytes };
  }
}
