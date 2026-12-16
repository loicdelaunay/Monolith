import type { IncomingMessage, ServerResponse } from 'node:http';

// Routage HTTP minimal (aucun cadre) : motifs `/api/spaces/:id`, réponses JSON, erreurs typées.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new HttpError(400, 'invalid_argument', message);
export const notFound = (message = 'Introuvable') => new HttpError(404, 'not_found', message);
export const forbidden = (message = 'Accès refusé') => new HttpError(403, 'forbidden', message);

/** Réponse déjà écrite par le gestionnaire (fichier, flux relayé). */
export const HANDLED = Symbol('handled');

export interface RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  ip: string;
}

export type Handler<C> = (ctx: C) => unknown | Promise<unknown>;

interface Route<C> {
  method: string;
  parts: string[];
  /** Le dernier segment `*` capture le reste du chemin (params.rest). */
  wildcard: boolean;
  handler: Handler<C>;
}

export class Router<C extends RequestContext> {
  private readonly routes: Route<C>[] = [];

  add(method: string, pattern: string, handler: Handler<C>): void {
    const parts = pattern.split('/').filter(Boolean);
    const wildcard = parts.at(-1) === '*';
    if (wildcard) parts.pop();
    this.routes.push({ method, parts, wildcard, handler });
  }

  match(method: string, path: string): { handler: Handler<C>; params: Record<string, string> } | 'method' | null {
    const segs = path.split('/').filter(Boolean).map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
    let methodMismatch = false;
    for (const r of this.routes) {
      if (r.wildcard ? segs.length < r.parts.length : segs.length !== r.parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < r.parts.length; i++) {
        const p = r.parts[i]!;
        if (p.startsWith(':')) params[p.slice(1)] = segs[i]!;
        else if (p !== segs[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (r.method !== method && r.method !== '*') {
        methodMismatch = true;
        continue;
      }
      if (r.wildcard) params.rest = segs.slice(r.parts.length).join('/');
      return { handler: r.handler, params };
    }
    return methodMismatch ? 'method' : null;
  }
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new HttpError(413, 'too_large', `Contenu trop volumineux (${Math.round(limit / 1024 / 1024)} Mo maximum)`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'too_large', `Contenu trop volumineux (${Math.round(limit / 1024 / 1024)} Mo maximum)`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson<T>(req: IncomingMessage, limit = 4 * 1024 * 1024): Promise<T> {
  const raw = await readBody(req, limit);
  if (!raw.length) return {} as T;
  try {
    return JSON.parse(raw.toString('utf8')) as T;
  } catch {
    throw badRequest('Corps JSON invalide');
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

export function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'cache-control': 'no-store', ...(text ? { 'content-type': 'application/json; charset=utf-8' } : {}), ...headers });
  res.end(text);
}

export function sendError(res: ServerResponse, e: unknown): void {
  if (e instanceof HttpError) sendJson(res, e.status, { error: { code: e.code, message: e.message } });
  else sendJson(res, 500, { error: { code: 'internal', message: 'Erreur interne du serveur' } });
}

export function securityHeaders(): Record<string, string> {
  return { ...SECURITY_HEADERS };
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k) out[k] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

/** Adresse du client : celle de la socket, ou X-Forwarded-For derrière un proxy de confiance. */
export function clientIp(req: IncomingMessage, behindProxy: boolean): string {
  if (behindProxy) {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
    if (fwd) return fwd;
  }
  return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

export const isLoopbackIp = (ip: string): boolean => ip === '127.0.0.1' || ip === '::1' || ip.startsWith('127.');

export function intParam(value: string | undefined, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`${name} invalide`);
  return n;
}

export function str(value: unknown, name: string, max = 200, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw badRequest(`${name} manquant`);
    return '';
  }
  if (typeof value !== 'string') throw badRequest(`${name} invalide`);
  const s = value.trim();
  if (required && !s) throw badRequest(`${name} manquant`);
  if (s.length > max) throw badRequest(`${name} trop long (${max} caractères maximum)`);
  return s;
}
