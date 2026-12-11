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
/** Réflexion rejouée au tour suivant : rattachée au premier appel d'outil qui la suit. */
const THINKING_META = 'claudeThinking';
/** Réflexion liée à un historique modifié (images retirées, outils changés) : écartée au lieu d'un refus 400. */
const BINDING_BETA = 'thinking-binding-controls-2026-08-01';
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

/**
 * Messages normalisés → `system` + `messages` de l'API Claude :
 *  - résultats d'outils en blocs `tool_result`, images rendues par les outils placées dans leur résultat ;
 *  - réflexion rejouée seulement pour le tour en cours (après le dernier message de l'utilisateur) :
 *    retirer celle des tours précédents, en tête d'historique, garde valide celle qui suit ;
 *  - jamais de pré-remplissage : la requête se termine toujours par l'utilisateur.
 */
export function toClaude(messages: ChatMessage[], replayThinking: boolean): { system: string; messages: Param[]; replayed: number } {
  const system: string[] = [];
  const results = new Map<string, Anthropic.Beta.BetaToolResultBlockParam>();
  const lastHuman = messages.findLastIndex((m) => m.role === 'user' && !m.toolImagesFor);
  let replayed = 0;
  // Rôles consécutifs identiques regroupés : les résultats d'outils ouvrent le message utilisateur suivant.
  const turns: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  const push = (role: 'user' | 'assistant', content: Block[]) => {
    if (!content.length) return;
    const last = turns.at(-1);
    if (last && last.role === role) last.content.push(...content);
    else turns.push({ role, content });
  };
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
      const own = blocks(m.content);
      const calls = m.toolCalls ?? [];
      if (!calls.length) {
        push('assistant', own);
        continue;
      }
      const replay = replayThinking && i > lastHuman;
      const content: Block[] = [];
      calls.forEach((c, k) => {
        if (replay) {
          const thinking = readThinking(c.meta);
          replayed += thinking.length;
          content.push(...thinking);
        }
        if (k === 0) content.push(...own);
        content.push({ type: 'tool_use', id: toolId(c.id), name: c.name, input: toolInput(c.arguments) });
      });
      push('assistant', content);
      continue;
    }
    push('user', blocks(m.content));
  }
  if (turns[0]?.role === 'assistant') turns.unshift({ role: 'user', content: [{ type: 'text', text: '(suite de la conversation)' }] });
  if (turns.at(-1)?.role === 'assistant') turns.push({ role: 'user', content: [{ type: 'text', text: 'Continue.' }] });
  const out = turns.map((t): Param => (t.role === 'user' ? { role: 'user', content: t.content } : { role: 'assistant', content: t.content }));
  return { system: system.join('\n\n'), messages: out, replayed };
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
    const { system, messages, replayed } = toClaude(request.messages, !!thinking && thinking.type !== 'disabled');
    // Réflexion rejouée : si l'historique a changé depuis (images retirées, outils modifiés), l'API
    // l'écarte au lieu de refuser la requête.
    const bound = replayed > 0 && thinking?.type === 'adaptive';
    const params: Anthropic.Beta.Messages.MessageCreateParamsStreaming = {
      model: request.model,
      max_tokens: maxTokens,
      messages,
      stream: true,
      // Mise en cache automatique du préfixe (outils, système, historique) : les tours suivants le relisent.
      cache_control: { type: 'ephemeral' },
      ...(system ? { system } : {}),
      ...(thinking ? { thinking: bound ? { ...thinking, block_binding: { prefix_mismatch_behavior: 'drop_block' } } : thinking } : {}),
      ...(effort ? { output_config: { effort } } : {}),
      ...(request.tools?.length
        ? { tools: request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })) }
        : {}),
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
        calls.push({ id: b.id, name: b.name, arguments: raw?.trim() ? raw : JSON.stringify(b.input ?? {}), ...(thinkingRun.length ? { meta: { [THINKING_META]: JSON.stringify(thinkingRun) } } : {}) });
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
