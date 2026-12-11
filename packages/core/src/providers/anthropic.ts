import { createHash, type Hash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { HarnessError, type CatalogModel, type ConnectionTestResult, type ReasoningLevel } from '@monolith/contracts';
import type { ChatMessage, ChatRequest, ProviderAdapter, ProviderConnection, StreamEvent, ToolCallRequest } from './adapter.ts';
import { classifyHttpError, HttpClient, ProviderError } from './http.ts';
import { failure } from './openai-compatible.ts';
import { describeTlsError, tlsErrorCode } from '../net/certificates.ts';

type Block = Anthropic.Beta.BetaContentBlockParam;
type Param = Anthropic.Beta.BetaMessageParam;
type ThinkingParam = Anthropic.Beta.BetaThinkingBlockParam | Anthropic.Beta.BetaRedactedThinkingBlockParam;
type ThinkingConfig = Anthropic.Beta.BetaThinkingConfigParam;
type ImageBlock = Anthropic.Beta.BetaImageBlockParam;

export const CLAUDE_DEFAULT_BASE_URL = 'https://api.anthropic.com';
/** Réflexion rejouée aux requêtes suivantes : rattachée à l'appel d'outil qui la suit. */
const THINKING_META = 'claudeThinking';
/**
 * Empreinte du préfixe (modèle, outils, système, messages précédents) qui a produit cette réflexion. L'API
 * lie chaque bloc à ce préfixe : un bloc dont le préfixe a changé (compactage, images retirées, outils ou
 * instructions modifiés) n'est plus rejoué.
 */
const PREFIX_META = 'claudePrefix';
/** Réflexion liée à un historique modifié (images retirées, outils changés) : écartée au lieu d'un refus 400. */
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
/** Cache longue durée : outils et système, puis fin des réponses terminées (relus après une pause). */
const LONG_CACHE = { type: 'ephemeral', ttl: '1h' } as const;
/** Sortie par défaut quand ni l'utilisateur ni le catalogue ne la fixent (requêtes en flux). */
const DEFAULT_MAX_TOKENS = 64_000;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;

/** Modes de réflexion d'un modèle Claude (catalogue `/v1/models`, sinon règles documentées). */
export interface ClaudeThinking {
  adaptive: boolean;
  enabled: boolean;
  disabled: boolean;
  betweenTools: boolean;
  efforts: Effort[];
}

const supported = (v: unknown): boolean => !!v && typeof v === 'object' && (v as { supported?: unknown }).supported === true;

export function claudeThinking(info: Anthropic.Models.ModelInfo | null, model: string): ClaudeThinking {
  const caps = info?.capabilities;
  if (caps) {
    const types = caps.thinking?.types;
    const effort = caps.effort as unknown as Record<string, unknown> | undefined;
    return {
      adaptive: supported(types?.adaptive),
      enabled: supported(types?.enabled),
      disabled: supported(types?.disabled),
      betweenTools: supported(types?.between_tools),
      efforts: supported(effort) ? EFFORTS.filter((e) => supported(effort?.[e])) : [],
    };
  }
  // Passerelle sans catalogue : mêmes règles que la table documentée (generation/reasoning.ts).
  const id = model.replace(/^[^/]+\//, '');
  if (/^claude-(3|haiku-4-5|opus-4-[015]\b|opus-4-\d{8}|sonnet-4-[05]\b|sonnet-4-\d{8})/.test(id)) {
    return { adaptive: false, enabled: true, disabled: true, betweenTools: false, efforts: [] };
  }
  const alwaysOn = /^claude-(opus-5-5|fable-|mythos-|sonnet-5-5)/.test(id);
  return {
    adaptive: true,
    enabled: false,
    disabled: !alwaysOn,
    betweenTools: /^claude-sonnet-5-5/.test(id),
    efforts: /^claude-(opus|sonnet)-4-6/.test(id) ? ['low', 'medium', 'high', 'max'] : [...EFFORTS],
  };
}

/** Niveaux proposés dans le sélecteur pour un modèle Claude. */
export function claudeLevels(t: ClaudeThinking): ReasoningLevel[] {
  const levels: ReasoningLevel[] = [];
  if (t.disabled || t.betweenTools) levels.push('none');
  if (t.efforts.length) levels.push(...t.efforts);
  else if (t.enabled) levels.push('low', 'medium', 'high');
  return levels;
}

const BUDGETS: Partial<Record<ReasoningLevel, number>> = { minimal: 1024, low: 2048, medium: 8192, high: 24576, xhigh: 32000, max: 32000, on: 8192 };

/**
 * Niveau demandé → `thinking` et `output_config.effort`. La réflexion est affichée (résumé) dès que le
 * modèle réfléchit ; « Sans réflexion » coupe la réflexion, ou la limite aux appels d'outils (Sonnet 5.5).
 */
export function claudeReasoning(level: ReasoningLevel | null, t: ClaudeThinking, maxTokens: number): { thinking?: ThinkingConfig; effort?: Effort } {
  const visible: ThinkingConfig = { type: 'adaptive', display: 'summarized' };
  const budget = (n: number): ThinkingConfig | undefined => (maxTokens > 2048 ? { type: 'enabled', budget_tokens: Math.max(1024, Math.min(n, maxTokens - 1024)), display: 'summarized' } : undefined);
  if (level === 'none') {
    if (t.disabled) return { thinking: { type: 'disabled' } };
    if (t.betweenTools) return { thinking: { type: 'between_tools' } };
    throw new HarnessError('unavailable', 'La réflexion ne peut pas être désactivée pour ce modèle Claude : choisissez Auto ou un niveau d’effort.');
  }
  if (level === null || level === 'auto') return t.adaptive ? { thinking: visible } : {};
  const effort = (level === 'minimal' ? 'low' : level) as Effort;
  if (level !== 'on' && t.efforts.includes(effort)) return { effort, ...(t.adaptive ? { thinking: visible } : {}) };
  if (t.adaptive) return { thinking: visible };
  const enabled = t.enabled ? budget(BUDGETS[level] ?? 8192) : undefined;
  return enabled ? { thinking: enabled } : {};
}

function text(content: ChatMessage['content']): string {
  return typeof content === 'string' ? content : content.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

function imageBlock(url: string): ImageBlock | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (m) {
    const media = m[1]!.toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1]!.toLowerCase();
    if (!(IMAGE_TYPES as readonly string[]).includes(media)) return null;
    return { type: 'image', source: { type: 'base64', media_type: media as (typeof IMAGE_TYPES)[number], data: m[2]! } };
  }
  return /^https?:\/\//i.test(url) ? { type: 'image', source: { type: 'url', url } } : null;
}

function blocks(content: ChatMessage['content']): Block[] {
  // Blocs texte vides ou faits d'espaces refusés par l'API.
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : [];
  const out: Block[] = [];
  for (const p of content) {
    if (p.type === 'text') {
      if (p.text.trim()) out.push({ type: 'text', text: p.text });
    } else out.push(imageBlock(p.image_url.url) ?? { type: 'text', text: '[Image dans un format non pris en charge par Claude, non transmise.]' });
  }
  return out;
}

/** Identifiant d'appel accepté par l'API (appels produits par un autre fournisseur). */
const toolId = (id: string) => id.replace(/[^\w-]/g, '_') || 'call';

function toolInput(args: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(args || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* arguments invalides : objet vide */
  }
  return {};
}

function readThinking(meta: Record<string, string> | undefined): ThinkingParam[] {
  const raw = meta?.[THINKING_META];
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (b): b is ThinkingParam =>
        !!b && typeof b === 'object' && ((b.type === 'thinking' && typeof b.thinking === 'string' && typeof b.signature === 'string') || (b.type === 'redacted_thinking' && typeof b.data === 'string')),
    );
  } catch {
    return [];
  }
}

/** Résultat de la conversion d'une requête vers l'API Claude. */
export interface ClaudeConversion {
  system: string;
  messages: Param[];
  /** Blocs de réflexion rejoués. */
  replayed: number;
  /** Empreinte de la requête entière, sans réflexion ni marqueurs de cache : liée à la réflexion produite. */
  prefixKey: string;
}

const digest = (hash: Hash) => hash.copy().digest('base64url').slice(0, 22);

/**
 * Messages normalisés → `system` + `messages` de l'API Claude :
 *  - résultats d'outils en blocs `tool_result`, images rendues par les outils placées dans leur résultat ;
 *  - réflexion rejouée telle quelle, y compris celle des tours précédents : retirer des blocs déjà envoyés
 *    modifierait le préfixe et ferait relire tout le tour suivant hors cache. Seule la suite la plus récente de
 *    blocs dont le préfixe est inchangé est rejouée (retirer des blocs en tête d'historique garde les suivants
 *    valides) ; la réflexion du tour en cours l'est toujours, l'API l'écartant au besoin ;
 *  - jamais de pré-remplissage : la requête se termine toujours par l'utilisateur.
 * `seed` : modèle et outils, qui font partie du préfixe lié à la réflexion.
 */
export function toClaude(messages: ChatMessage[], replayThinking: boolean, seed = ''): ClaudeConversion {
  const system: string[] = [];
  const results = new Map<string, Anthropic.Beta.BetaToolResultBlockParam>();
  const lastHuman = messages.findLastIndex((m) => m.role === 'user' && !m.toolImagesFor);
  // Rôles consécutifs identiques regroupés : les résultats d'outils ouvrent le message utilisateur suivant.
  const turns: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  const push = (role: 'user' | 'assistant', content: Block[]): { turn: number; merged: boolean } | null => {
    if (!content.length) return null;
    const last = turns.at(-1);
    if (last && last.role === role) {
      last.content.push(...content);
      return { turn: turns.length - 1, merged: true };
    }
    turns.push({ role, content });
    return { turn: turns.length - 1, merged: false };
  };
  /** Réflexion enregistrée : insérée avant son bloc d'ancrage si son préfixe est inchangé. */
  type Candidate = { anchor: Block; turn: number; startsTurn: boolean; current: boolean; key: string | null; thinking: ThinkingParam[] };
  const candidates: Candidate[] = [];
  for (const [i, m] of messages.entries()) {
    if (m.role === 'system') {
      const t = text(m.content);
      if (t.trim()) system.push(t);
      continue;
    }
    if (m.role === 'tool') {
      const t = text(m.content);
      const id = toolId(m.toolCallId ?? '');
      const block: Anthropic.Beta.BetaToolResultBlockParam = { type: 'tool_result', tool_use_id: id, content: t.trim() ? t : '(résultat vide)' };
      results.set(id, block);
      push('user', [block]);
      continue;
    }
    if (m.role === 'user' && m.toolImagesFor && Array.isArray(m.content)) {
      // Captures des outils : jointes au résultat de l'appel qui les a produites.
      const images = m.content.flatMap((p) => (p.type === 'image_url' ? [imageBlock(p.image_url.url)] : []));
      const targets = images.map((_, k) => results.get(toolId(m.toolImagesFor![k] ?? '')));
      if (images.length && images.every((img, k) => img && targets[k])) {
        images.forEach((img, k) => {
          const target = targets[k]!;
          const current: Anthropic.Beta.BetaToolResultBlockParam['content'] = typeof target.content === 'string' ? [{ type: 'text', text: target.content }] : (target.content ?? []);
          target.content = [...current, img!];
        });
        continue;
      }
    }
    if (m.role === 'assistant') {
      const content = blocks(m.content);
      const calls = m.toolCalls ?? [];
      const pending: Omit<Candidate, 'turn' | 'startsTurn'>[] = [];
      for (const [k, c] of calls.entries()) {
        const use: Block = { type: 'tool_use', id: toolId(c.id), name: c.name, input: toolInput(c.arguments) };
        content.push(use);
        const thinking = replayThinking ? readThinking(c.meta) : [];
        // Réflexion du premier appel : avant le texte qui précède les appels, comme dans la réponse d'origine.
        if (thinking.length) pending.push({ anchor: k === 0 ? content[0]! : use, current: i > lastHuman, key: c.meta?.[PREFIX_META] ?? null, thinking });
      }
      const at = push('assistant', content);
      if (at) for (const p of pending) candidates.push({ ...p, turn: at.turn, startsTurn: !at.merged });
      continue;
    }
    push('user', blocks(m.content));
  }
  if (turns[0]?.role === 'assistant') {
    turns.unshift({ role: 'user', content: [{ type: 'text', text: '(suite de la conversation)' }] });
    for (const c of candidates) c.turn++;
  }
  if (turns.at(-1)?.role === 'assistant') turns.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });

  // Empreinte du préfixe au début de chaque tour : modèle, outils, système, puis les tours précédents.
  const hash = createHash('sha256').update(seed).update('\0system\0').update(system.join('\n\n'));
  const keys: string[] = [];
  for (const t of turns) {
    keys.push(digest(hash));
    hash.update(`\0${t.role}\0`);
    for (const b of t.content) hash.update(JSON.stringify(b)).update('\0');
  }
  // Suite la plus récente de blocs au préfixe inchangé ; la réflexion du tour en cours toujours rejouée.
  let from = 0;
  candidates.forEach((c, k) => {
    if (!c.startsTurn || !c.key || c.key !== keys[c.turn]) from = k + 1;
  });
  const firstCurrent = candidates.findIndex((c) => c.current);
  if (firstCurrent !== -1) from = Math.min(from, firstCurrent);
  let replayed = 0;
  for (const c of candidates.slice(from)) {
    const content = turns[c.turn]!.content;
    content.splice(content.indexOf(c.anchor), 0, ...c.thinking);
    replayed += c.thinking.length;
  }
  const out = turns.map((t): Param => (t.role === 'user' ? { role: 'user', content: t.content } : { role: 'assistant', content: t.content }));
  return { system: system.join('\n\n'), messages: out, replayed, prefixKey: digest(hash) };
}

/**
 * Cache longue durée (1 h) sur la fin des deux dernières réponses terminées : après une pause de plus de
 * 5 minutes, la conversation jusqu'à la réponse précédente est relue au lieu d'être réécrite. Deux points
 * car un long tour d'outils éloigne la réponse précédente au-delà de la fenêtre de recherche de l'API.
 * Le marqueur automatique (5 minutes) reste en fin de requête, après ceux-ci comme l'API l'exige.
 * `existing` : requête dérivée (compactage), seuls les points déjà écrits par les requêtes de la
 * conversation sont marqués, pas la dernière réponse, qu'aucune n'a encore relue.
 */
export function markStablePrefix(messages: Param[], existing = false): number {
  const ends: Anthropic.Beta.BetaTextBlockParam[] = [];
  for (const [i, m] of messages.entries()) {
    const last = Array.isArray(m.content) ? m.content.at(-1) : undefined;
    if (m.role === 'assistant' && messages[i + 1]?.role === 'user' && last?.type === 'text') ends.push(last);
  }
  const marked = (existing ? ends.slice(0, -1) : ends).slice(-2);
  for (const b of marked) b.cache_control = LONG_CACHE;
  return marked.length;
}

function finishReason(raw: string | null | undefined): Extract<StreamEvent, { type: 'finish' }>['reason'] {
  switch (raw) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'length';
    case 'refusal':
      return 'content_filter';
    default:
      return 'other';
  }
}

/** Erreurs du SDK → erreurs du moteur (politique de nouvelles tentatives, messages lisibles). */
export function claudeError(e: unknown, signal: AbortSignal): unknown {
  if (signal.aborted || e instanceof Anthropic.APIUserAbortError) return new HarnessError('cancelled', 'Requête annulée');
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError('provider_timeout', 'Délai dépassé sans réponse de l’API Claude', null, true);
  if (e instanceof Anthropic.APIConnectionError) {
    const code = tlsErrorCode(e);
    const explained = code ? describeTlsError(code) : null;
    if (explained) return new ProviderError('provider_unreachable', `Fournisseur injoignable : ${explained}`, null, false);
    let cause = e.cause as { code?: unknown; message?: unknown; cause?: unknown } | undefined;
    while (cause?.cause && typeof cause.code !== 'string') cause = cause.cause as typeof cause;
    const detail = typeof cause?.code === 'string' ? cause.code : typeof cause?.message === 'string' ? cause.message : e.message;
    return new ProviderError('provider_unreachable', `Fournisseur injoignable (${detail})`, null, true);
  }
  if (e instanceof Anthropic.APIError) {
    const body = typeof e.error === 'string' ? e.error : JSON.stringify(e.error ?? {});
    if (typeof e.status === 'number') return classifyHttpError(e.status, body, e.headers?.get('retry-after') ?? null);
    // Erreur envoyée dans le flux (`event: error`) : surcharge ou erreur serveur passagère.
    const transient = e.type === 'overloaded_error' || e.type === 'api_error';
    return new ProviderError(transient ? 'provider_server' : 'provider_stream', e.apiMessage ?? e.message, null, transient, null, body);
  }
  if (e instanceof Anthropic.AnthropicError) return new ProviderError('provider_stream', e.message, null, false);
  return e;
}

/**
 * Adaptateur natif de l'API Claude (Anthropic), par le SDK officiel : réflexion adaptative affichée en
 * résumé, effort, outils en flux (`eager_input_streaming`), mise en cache automatique du préfixe.
 * Les nouvelles tentatives restent celles du moteur (`maxRetries: 0`).
 */
export class AnthropicAdapter implements ProviderAdapter {
  readonly kind = 'anthropic' as const;
  /** Capacités des modèles (catalogue) : modes de réflexion acceptés, pour ne jamais envoyer un paramètre refusé. */
  private readonly infos = new Map<string, Promise<Anthropic.Models.ModelInfo | null>>();

  constructor(private readonly http: HttpClient) {}

  private client(conn: ProviderConnection): Anthropic {
    if (!conn.apiKey) throw new HarnessError('provider_auth', 'Clé API Claude manquante (Réglages › Fournisseurs).');
    return new Anthropic({
      apiKey: conn.apiKey,
      // Le SDK ajoute lui-même /v1 : une URL saisie avec /v1 est ramenée à la racine.
      baseURL: (conn.baseUrl || CLAUDE_DEFAULT_BASE_URL).replace(/\/+$/, '').replace(/\/v1$/, ''),
      maxRetries: 0,
      timeout: conn.options.connectTimeoutSec * 1000,
      streamIdleTimeout: conn.options.idleTimeoutSec * 1000,
      fetch: this.http.fetch,
      defaultHeaders: conn.options.headers,
      openTelemetry: false,
      logLevel: 'off',
    });
  }

  private infoKey(conn: ProviderConnection, model: string): string {
    return `${conn.baseUrl}\n${model}`;
  }

  private modelInfo(conn: ProviderConnection, client: Anthropic, model: string, signal: AbortSignal): Promise<Anthropic.Models.ModelInfo | null> {
    const key = this.infoKey(conn, model);
    const known = this.infos.get(key);
    if (known) return known;
    // Catalogue indisponible (passerelle, modèle inconnu) : règles documentées, sans nouvel essai.
    const info = client.models.retrieve(model, null, { signal }).catch(() => {
      if (signal.aborted) this.infos.delete(key);
      return null;
    });
    this.infos.set(key, info);
    return info;
  }

  async listModels(conn: ProviderConnection, signal: AbortSignal): Promise<CatalogModel[]> {
    const client = this.client(conn);
    const out: CatalogModel[] = [];
    try {
      for await (const m of client.models.list(null, { signal })) {
        if (m.lifecycle === 'retired') continue;
        this.infos.set(this.infoKey(conn, m.id), Promise.resolve(m));
        out.push({
          id: m.id,
          label: m.display_name || m.id,
          owner: 'anthropic',
          contextWindow: m.max_input_tokens,
          maxOutputTokens: m.max_tokens,
          capabilities: m.capabilities
            ? { reasoningLevels: claudeLevels(claudeThinking(m, m.id)), reasoningSource: 'catalog', rejectedLevels: [], vision: supported(m.capabilities.image_input), tools: true }
            : { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: true, tools: true },
        });
        if (out.length >= 500) break;
      }
    } catch (e) {
      throw claudeError(e, signal);
    }
    return out;
  }

  async test(conn: ProviderConnection, opts: { model?: string; allowCompletion?: boolean }, signal: AbortSignal): Promise<ConnectionTestResult> {
    const started = performance.now();
    try {
      const models = await this.listModels(conn, signal);
      return { ok: true, status: 200, latencyMs: Math.round(performance.now() - started), modelCount: models.length, code: 'ok', message: '', usedCompletion: false };
    } catch (error) {
      // Passerelle sans catalogue : comptage de tokens (gratuit) sur le modèle indiqué.
      if (error instanceof ProviderError && (error.status === 404 || error.status === 405) && opts.model) {
        try {
          await this.client(conn).messages.countTokens({ model: opts.model, messages: [{ role: 'user', content: 'ping' }] }, { signal });
          return { ok: true, status: 200, latencyMs: Math.round(performance.now() - started), modelCount: null, code: 'ok', message: '', usedCompletion: false };
        } catch (inner) {
          return failure(claudeError(inner, signal), started, false);
        }
      }
      return failure(error, started, false);
    }
  }

  async *stream(conn: ProviderConnection, request: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const client = this.client(conn);
    const info = await this.modelInfo(conn, client, request.model, signal);
    const maxTokens = request.maxOutputTokens ?? Math.min(info?.max_tokens ?? DEFAULT_MAX_TOKENS, DEFAULT_MAX_TOKENS);
    const level = (request.extraBody?.claude_reasoning as ReasoningLevel | undefined) ?? null;
    const { thinking, effort } = claudeReasoning(level, claudeThinking(info, request.model), maxTokens);
    const tools = request.tools?.map((t): Anthropic.Beta.BetaTool => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true }));
    // Préfixe lié à la réflexion : modèle et outils (ensemble trié par nom), puis système et messages.
    const seed = JSON.stringify([request.model, [...(tools ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))]);
    const { system, messages, prefixKey } = toClaude(request.messages, !!thinking && thinking.type !== 'disabled', seed);
    // Requête ponctuelle (titre, vérification…) : rien ne la relira, écrire en cache coûterait 25 % de plus.
    const cached = !request.oneShot;
    // Requête dérivée (compactage) : le résumé change les instructions, tout ce qu'elle écrirait serait perdu.
    // Elle relit les points déjà écrits ; la fin de la requête précédente seulement si elle est récente.
    if (cached) markStablePrefix(messages, !!request.fork);
    const tail = cached && (!request.fork || request.fork.recent);
    // Réflexion rejouée : si l'historique a changé depuis (images retirées, outils modifiés), l'API l'écarte au
    // lieu de refuser la requête. Toujours envoyé en réflexion adaptative : un réglage `thinking` qui varie
    // d'une requête à l'autre invaliderait le cache de l'historique.
    const bound = thinking?.type === 'adaptive';
    const params: Anthropic.Beta.Messages.MessageCreateParamsStreaming = {
      model: request.model,
      max_tokens: maxTokens,
      messages,
      stream: true,
      // Cache automatique (5 minutes) en fin de requête : chaque requête relit le préfixe de la précédente.
      ...(tail ? { cache_control: { type: 'ephemeral' as const } } : {}),
      // Outils et système en cache longue durée : relus après une pause et par les nouvelles conversations.
      ...(system ? { system: [{ type: 'text' as const, text: system, ...(cached ? { cache_control: LONG_CACHE } : {}) }] } : {}),
      ...(thinking ? { thinking: bound ? { ...thinking, block_binding: { prefix_mismatch_behavior: 'drop_block' } } : thinking } : {}),
      ...(effort ? { output_config: { effort } } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(bound ? { betas: [BINDING_BETA] } : {}),
    };

    const stream = client.beta.messages.stream(params, { signal });
    /** JSON brut des appels d'outils, par index de bloc (le SDK le relit avec un analyseur tolérant). */
    const rawInputs = new Map<number, string>();
    const slots = new Map<number, { slot: number; name: string }>();
    let final: Anthropic.Beta.BetaMessage;
    try {
      for await (const ev of stream) {
        if (ev.type === 'content_block_start') {
          const b = ev.content_block;
          if (b.type === 'tool_use') {
            slots.set(ev.index, { slot: slots.size, name: b.name });
            rawInputs.set(ev.index, '');
            yield { type: 'tool_call_delta', index: slots.get(ev.index)!.slot, name: b.name, arguments: '' };
          } else if (b.type === 'text' && b.text) yield { type: 'text', text: b.text };
          else if (b.type === 'thinking' && b.thinking) yield { type: 'reasoning', text: b.thinking };
        } else if (ev.type === 'content_block_delta') {
          const d = ev.delta;
          if (d.type === 'text_delta') yield { type: 'text', text: d.text };
          else if (d.type === 'thinking_delta') yield { type: 'reasoning', text: d.thinking };
          else if (d.type === 'input_json_delta') {
            const raw = (rawInputs.get(ev.index) ?? '') + d.partial_json;
            rawInputs.set(ev.index, raw);
            const call = slots.get(ev.index);
            yield { type: 'tool_call_delta', index: call?.slot ?? 0, name: call?.name ?? '', arguments: raw };
          }
        }
      }
      final = await stream.finalMessage();
    } catch (e) {
      throw claudeError(e, signal);
    }

    // Appels d'outils dans l'ordre, chacun avec la réflexion qui le précède (rejouée au tour suivant).
    const calls: ToolCallRequest[] = [];
    let thinkingRun: ThinkingParam[] = [];
    for (const [index, b] of final.content.entries()) {
      if (b.type === 'thinking') thinkingRun.push({ type: 'thinking', thinking: b.thinking, signature: b.signature });
      else if (b.type === 'redacted_thinking') thinkingRun.push({ type: 'redacted_thinking', data: b.data });
      else if (b.type === 'tool_use') {
        const raw = rawInputs.get(index);
        const meta = thinkingRun.length ? { meta: { [THINKING_META]: JSON.stringify(thinkingRun), [PREFIX_META]: prefixKey } } : {};
        calls.push({ id: b.id, name: b.name, arguments: raw?.trim() ? raw : JSON.stringify(b.input ?? {}), ...meta });
        thinkingRun = [];
      }
    }
    for (const call of calls) yield { type: 'tool_call', call };
    if (final.stop_reason === 'refusal') {
      const d = final.stop_details;
      const why = [d?.category ? `catégorie : ${d.category}` : '', d?.explanation ?? ''].filter(Boolean).join(' — ');
      yield { type: 'notice', level: 'warning', code: 'claude_refusal', text: `Claude a refusé de répondre${why ? ` (${why})` : ''}. Reformulez la demande ou choisissez un autre modèle Claude.` };
    } else if (final.stop_reason === 'model_context_window_exceeded') {
      yield { type: 'notice', level: 'warning', code: 'context_exceeded', text: 'Réponse interrompue : la fenêtre de contexte du modèle est pleine.' };
    }
    if (final.stop_reason) yield { type: 'finish', reason: finishReason(final.stop_reason), raw: final.stop_reason };
    const u = final.usage;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    yield {
      type: 'usage',
      inputTokens: u.input_tokens + cacheRead + (u.cache_creation_input_tokens ?? 0),
      outputTokens: u.output_tokens,
      cachedInputTokens: u.cache_read_input_tokens ?? null,
      reasoningTokens: u.output_tokens_details?.thinking_tokens ?? null,
    };
  }
}
