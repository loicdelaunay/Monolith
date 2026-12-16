import {
  SHAREABLE_KINDS,
  modelAllowed,
  type EffectivePolicy,
  type ModelCapabilities,
  type ProviderKind,
  type ReasoningLevel,
  type SharedModel,
  type SharedProviderAdmin,
  type SharedProviderInfo,
  type SharedProviderInput,
} from '@monolith/contracts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { nowIso, parseJson, type Db } from '../db.ts';
import type { SecretBox } from '../crypto.ts';
import { HttpError, badRequest, notFound, readBody, securityHeaders } from '../http.ts';
import type { Actor, Audit } from './audit.ts';

interface ProviderRow {
  id: number;
  name: string;
  kind: string;
  preset: string;
  base_url: string;
  secret: string | null;
  key_hint: string | null;
  models_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

const LEVELS: ReasoningLevel[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'on'];
const EMPTY_CAPS: ModelCapabilities = { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null };

export function cleanModels(raw: unknown): SharedModel[] {
  if (!Array.isArray(raw)) return [];
  const out: SharedModel[] = [];
  const seen = new Set<string>();
  for (const m of raw.slice(0, 2000) as Partial<SharedModel>[]) {
    if (!m || typeof m.id !== 'string' || !m.id.trim() || m.id.length > 300 || seen.has(m.id.trim())) continue;
    const id = m.id.trim();
    seen.add(id);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
    const c = (m.capabilities ?? {}) as Partial<ModelCapabilities>;
    out.push({
      id,
      label: typeof m.label === 'string' && m.label.trim() ? m.label.trim().slice(0, 200) : id,
      contextWindow: num(m.contextWindow),
      maxOutputTokens: num(m.maxOutputTokens),
      capabilities: {
        reasoningLevels: Array.isArray(c.reasoningLevels) ? c.reasoningLevels.filter((l) => LEVELS.includes(l)) : [],
        reasoningSource: c.reasoningSource === 'catalog' || c.reasoningSource === 'documented' || c.reasoningSource === 'user' ? c.reasoningSource : 'unknown',
        rejectedLevels: [],
        vision: typeof c.vision === 'boolean' ? c.vision : null,
        tools: typeof c.tools === 'boolean' ? c.tools : null,
      },
    });
  }
  return out;
}

function cleanUrl(value: unknown, kind: ProviderKind): string {
  const s = typeof value === 'string' ? value.trim() : '';
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw badRequest('URL de base invalide');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw badRequest('Seules les URL http(s) sont acceptées');
  if (u.username || u.password) throw badRequest('Ne placez pas d’identifiants dans l’URL : utilisez le champ Clé');
  let base = s.replace(/\/+$/, '');
  // Claude : le SDK ajoute /v1 lui-même.
  if (kind === 'anthropic') base = base.replace(/\/v1$/, '');
  return base;
}

/** Usage cumulé relevé dans une réponse (flux SSE ou JSON) : valeurs maximales vues par compteur. */
export interface RelayUsage {
  input: number | null;
  output: number | null;
  cached: number | null;
  reasoning: number | null;
}

const take = (acc: RelayUsage, key: keyof RelayUsage, v: unknown) => {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) acc[key] = Math.max(acc[key] ?? 0, v);
};

/** Compteurs OpenAI (Chat, Responses), Claude et Gemini, où qu'ils soient dans l'objet. */
export function scanUsage(obj: unknown, acc: RelayUsage, depth = 0): void {
  if (!obj || typeof obj !== 'object' || depth > 4) return;
  const o = obj as Record<string, unknown>;
  const u = (o.usage ?? null) as Record<string, unknown> | null;
  if (u && typeof u === 'object') {
    take(acc, 'input', u.prompt_tokens ?? u.input_tokens);
    take(acc, 'output', u.completion_tokens ?? u.output_tokens);
    const pd = (u.prompt_tokens_details ?? u.input_tokens_details) as Record<string, unknown> | undefined;
    take(acc, 'cached', pd?.cached_tokens ?? u.cache_read_input_tokens ?? u.prompt_cache_hit_tokens);
    const cd = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
    take(acc, 'reasoning', cd?.reasoning_tokens);
  }
  const g = (o.usageMetadata ?? null) as Record<string, unknown> | null;
  if (g && typeof g === 'object') {
    take(acc, 'input', g.promptTokenCount);
    take(acc, 'output', g.candidatesTokenCount);
    take(acc, 'cached', g.cachedContentTokenCount);
    take(acc, 'reasoning', g.thoughtsTokenCount);
  }
  for (const key of ['message', 'response']) if (o[key] && typeof o[key] === 'object') scanUsage(o[key], acc, depth + 1);
}

const FORWARDED_REQUEST_HEADERS = /^(content-type|accept|anthropic-version|anthropic-beta|openai-beta|x-stainless-[a-z-]+|user-agent|http-referer|x-title)$/i;
const FORWARDED_RESPONSE_HEADERS = /^(content-type|retry-after|x-request-id|request-id|openai-[a-z-]+|anthropic-[a-z-]+|x-ratelimit-[a-z-]+)$/i;

export interface RelayResult {
  model: string | null;
  status: number;
  usage: RelayUsage;
}

/** Fournisseurs partagés : clés chiffrées sur le serveur, jamais transmises ; les postes passent par le relais. */
export class SharedProviders {
  constructor(
    private readonly db: Db,
    private readonly box: SecretBox,
    private readonly audit: Audit,
    private readonly onChanged: () => void = () => undefined,
  ) {}

  private row(id: number): ProviderRow {
    const r = this.db.get<ProviderRow>('SELECT * FROM shared_providers WHERE id = ?', id);
    if (!r) throw notFound('Fournisseur partagé introuvable');
    return r;
  }

  private map(r: ProviderRow): SharedProviderAdmin {
    return {
      id: r.id,
      name: r.name,
      kind: r.kind as ProviderKind,
      preset: r.preset,
      baseUrl: r.base_url,
      enabled: !!r.enabled,
      hasKey: !!r.secret,
      keyHint: r.key_hint,
      models: cleanModels(parseJson(r.models_json, [])),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  list(): SharedProviderAdmin[] {
    return this.db.all<ProviderRow>('SELECT * FROM shared_providers ORDER BY name COLLATE NOCASE').map((r) => this.map(r));
  }

  get(id: number): SharedProviderAdmin {
    return this.map(this.row(id));
  }

  /** Fournisseurs et modèles proposés à un utilisateur (clés partagées permises par sa politique). */
  forPolicy(policy: EffectivePolicy): SharedProviderInfo[] {
    if (policy.keyMode === 'own') return [];
    return this.list()
      .filter((p) => p.enabled)
      .map((p) => ({ id: p.id, name: p.name, kind: p.kind, preset: p.preset, models: p.models.filter((m) => modelAllowed(policy.models, p.id, m.id)) }))
      .filter((p) => p.models.length > 0);
  }

  create(input: SharedProviderInput, actor: Actor): SharedProviderAdmin {
    const kind = input.kind;
    if (!SHAREABLE_KINDS.includes(kind)) throw badRequest(`Type de connexion non partageable : ${String(kind)}`);
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : '';
    if (!name) throw badRequest('Nom requis');
    const at = nowIso();
    const key = typeof input.apiKey === 'string' && input.apiKey.trim() ? this.cleanKey(input.apiKey) : null;
    const { lastId } = this.db.run(
      'INSERT INTO shared_providers (name, kind, preset, base_url, secret, key_hint, models_json, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      name,
      kind,
      typeof input.preset === 'string' ? input.preset.slice(0, 40) : '',
      cleanUrl(input.baseUrl, kind),
      key ? this.box.seal(key) : null,
      key ? key.slice(-4) : null,
      JSON.stringify(cleanModels(input.models ?? [])),
      input.enabled === false ? 0 : 1,
      at,
      at,
    );
    this.audit.log(actor, 'provider.create', name, `${kind}${key ? ', clé enregistrée' : ''}`);
    this.onChanged();
    return this.get(lastId);
  }

  update(id: number, patch: Partial<SharedProviderInput>, actor: Actor): SharedProviderAdmin {
    const before = this.row(id);
    const kind = before.kind as ProviderKind;
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number | null)[] = [nowIso()];
    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim().slice(0, 80) : '';
      if (!name) throw badRequest('Nom requis');
      sets.push('name = ?');
      params.push(name);
    }
    if (patch.baseUrl !== undefined) {
      sets.push('base_url = ?');
      params.push(cleanUrl(patch.baseUrl, kind));
    }
    if (patch.preset !== undefined && typeof patch.preset === 'string') {
      sets.push('preset = ?');
      params.push(patch.preset.slice(0, 40));
    }
    if (patch.enabled !== undefined) {
      sets.push('enabled = ?');
      params.push(patch.enabled ? 1 : 0);
    }
    if (patch.models !== undefined) {
      sets.push('models_json = ?');
      params.push(JSON.stringify(cleanModels(patch.models)));
    }
    let keyNote = '';
    if (patch.apiKey !== undefined) {
      const key = typeof patch.apiKey === 'string' && patch.apiKey.trim() ? this.cleanKey(patch.apiKey) : null;
      sets.push('secret = ?', 'key_hint = ?');
      params.push(key ? this.box.seal(key) : null, key ? key.slice(-4) : null);
      keyNote = key ? 'clé remplacée' : 'clé retirée';
    }
    this.db.run(`UPDATE shared_providers SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    this.audit.log(actor, 'provider.update', before.name, keyNote);
    this.onChanged();
    return this.get(id);
  }

  delete(id: number, actor: Actor): void {
    const before = this.row(id);
    this.db.run('DELETE FROM shared_providers WHERE id = ?', id);
    this.audit.log(actor, 'provider.delete', before.name);
    this.onChanged();
  }

  private cleanKey(key: string): string {
    const k = key.trim();
    if (k.length > 8192 || /[\s\u0000-\u001f\u007f]/.test(k) || /[^ -~]/.test(k)) throw badRequest('Clé invalide (espaces, caractères de contrôle ou non ASCII)');
    return k;
  }

  /** Clé déchiffrée ; null pour un fournisseur sans clé (modèle local du réseau, passerelle interne). */
  private key(r: ProviderRow): string | null {
    if (!r.secret) return null;
    try {
      return this.box.open(r.secret);
    } catch {
      throw new HttpError(503, 'provider_auth', `La clé de « ${r.name} » ne peut pas être déchiffrée (fichier secret.key remplacé ?)`);
    }
  }

  private authHeaders(kind: ProviderKind, key: string | null): Record<string, string> {
    if (!key) return kind === 'anthropic' ? { 'anthropic-version': '2023-06-01' } : {};
    if (kind === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
    if (kind === 'gemini') return { 'x-goog-api-key': key };
    return { authorization: `Bearer ${key}` };
  }

  /** Catalogue du fournisseur (administration) : identifiants, libellés et limites. */
  async catalog(id: number, signal?: AbortSignal): Promise<SharedModel[]> {
    const r = this.row(id);
    const kind = r.kind as ProviderKind;
    const headers = this.authHeaders(kind, this.key(r));
    const url = kind === 'anthropic' ? `${r.base_url}/v1/models?limit=1000` : kind === 'gemini' ? `${r.base_url}/models?pageSize=1000` : `${r.base_url}/models`;
    const res = await fetch(url, { headers, signal: signal ?? AbortSignal.timeout(30_000) }).catch((e: Error) => {
      throw new HttpError(502, 'provider_unreachable', `Fournisseur injoignable : ${e.message}`);
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError(502, 'provider_error', `Le fournisseur a répondu HTTP ${res.status} : ${text.slice(0, 300)}`);
    const body = parseJson<Record<string, unknown>>(text, {});
    const out: SharedModel[] = [];
    if (kind === 'gemini') {
      for (const m of (body.models ?? []) as { name?: string; displayName?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[]; thinking?: boolean }[]) {
        if (!m.name || !(m.supportedGenerationMethods ?? []).includes('generateContent')) continue;
        out.push({ id: m.name.replace(/^models\//, ''), label: m.displayName ?? m.name, contextWindow: m.inputTokenLimit ?? null, maxOutputTokens: m.outputTokenLimit ?? null, capabilities: { ...EMPTY_CAPS } });
      }
    } else {
      for (const m of ((body.data ?? body.models ?? []) as { id?: string; display_name?: string; name?: string; context_length?: number; max_input_tokens?: number; max_tokens?: number; top_provider?: { max_completion_tokens?: number } }[])) {
        if (!m.id) continue;
        out.push({
          id: m.id,
          label: m.display_name ?? (m.name && m.name !== m.id ? m.name : m.id),
          contextWindow: m.max_input_tokens ?? m.context_length ?? null,
          maxOutputTokens: m.max_tokens ?? m.top_provider?.max_completion_tokens ?? null,
          capabilities: { ...EMPTY_CAPS },
        });
      }
    }
    return cleanModels(out.sort((a, b) => a.id.localeCompare(b.id)));
  }

  /**
   * Relais : la requête du poste part vers le fournisseur avec la clé du serveur. Le modèle demandé doit être
   * proposé par la politique de l'utilisateur ; le flux de réponse est retransmis tel quel et ses compteurs relevés.
   */
  async relay(id: number, rest: string, req: IncomingMessage, res: ServerResponse, search: string, policy: EffectivePolicy): Promise<RelayResult> {
    const r = this.row(id);
    const p = this.map(r);
    if (!p.enabled) throw new HttpError(403, 'forbidden', `Le fournisseur partagé « ${p.name} » est désactivé`);
    if (policy.keyMode === 'own') throw new HttpError(403, 'forbidden', 'Votre configuration n’autorise pas les clés partagées du serveur');
    if (rest.split('/').some((s) => s === '..' || s === '.')) throw badRequest('Chemin invalide');
    const method = req.method ?? 'GET';
    const body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readBody(req, 64 * 1024 * 1024);
    let model: string | null = null;
    if (p.kind === 'gemini') model = /(?:^|\/)models\/([^/:]+):/.exec(rest)?.[1] ?? null;
    else if (body.length) {
      const m = parseJson<{ model?: unknown }>(body.toString('utf8'), {}).model;
      model = typeof m === 'string' ? m : null;
    }
    if (method === 'GET') {
      if (!/(^|\/)models$/.test(rest)) throw new HttpError(403, 'forbidden', 'Requête non relayée');
    } else {
      if (!model) throw badRequest('Modèle absent de la requête');
      if (!p.models.some((m) => m.id === model) || !modelAllowed(policy.models, p.id, model)) throw new HttpError(403, 'forbidden', `Le modèle « ${model} » n’est pas proposé par votre configuration`);
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (FORWARDED_REQUEST_HEADERS.test(k) && typeof v === 'string') headers[k] = v;
    Object.assign(headers, this.authHeaders(p.kind, this.key(r)));
    if (p.kind === 'anthropic' && req.headers['anthropic-version']) headers['anthropic-version'] = String(req.headers['anthropic-version']);
    const target = `${p.baseUrl}/${rest}${search}`;
    const abort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', onClose);
    let upstream: Response;
    try {
      upstream = await fetch(target, { method, headers, body: body.length ? body : undefined, signal: abort.signal, redirect: 'manual' });
    } catch (e) {
      res.off('close', onClose);
      throw new HttpError(502, 'provider_unreachable', `Fournisseur injoignable depuis le serveur : ${(e as Error).message}`);
    }
    const out: Record<string, string> = { ...securityHeaders(), 'cache-control': 'no-store' };
    upstream.headers.forEach((v, k) => {
      if (FORWARDED_RESPONSE_HEADERS.test(k)) out[k] = v;
    });
    res.writeHead(upstream.status, out);
    const usage: RelayUsage = { input: null, output: null, cached: null, reasoning: null };
    const sse = (upstream.headers.get('content-type') ?? '').includes('event-stream');
    const decoder = new TextDecoder();
    let pending = '';
    let whole = '';
    try {
      if (upstream.body) {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          res.write(chunk);
          const text = decoder.decode(chunk, { stream: true });
          if (sse) {
            pending += text;
            const lines = pending.split('\n');
            pending = lines.pop() ?? '';
            for (const line of lines) {
              const data = line.startsWith('data:') ? line.slice(5).trim() : '';
              if (data && data !== '[DONE]' && data.includes('sage')) scanUsage(parseJson(data, null), usage);
            }
          } else if (whole.length < 8 * 1024 * 1024) whole += text;
        }
      }
      if (!sse && whole) scanUsage(parseJson(whole, null), usage);
    } catch {
      /* flux interrompu (poste déconnecté) : compteurs partiels */
    } finally {
      res.off('close', onClose);
      res.end();
    }
    return { model, status: upstream.status, usage };
  }
}
