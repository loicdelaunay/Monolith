import { HarnessError, type Id, type Settings, type SpeechAudio, type SpeechStatus } from '@monolith/contracts';
import type { ProviderService } from './providers.ts';
import type { UsageService } from './usage.ts';
import type { LocalAiService } from '../local/ai-runtime.ts';

const FRENCH = /\b(le|la|les|des|une|est|et|je|vous|nous|pas|que|qui|pour|avec|dans|sur|ce|cette|mais|ou|où|il|elle|sont|être|avoir|fait)\b/gi;
const ENGLISH = /\b(the|is|are|and|you|we|not|that|which|for|with|in|on|this|but|or|it|she|he|be|have|was|were|of|to)\b/gi;

/** Français ou anglais (Pocket TTS) : accents et mots courants ; à égalité, la langue de l'interface. */
export function guessLanguage(text: string, fallback: 'fr' | 'en' = 'fr'): 'fr' | 'en' {
  const fr = (text.match(FRENCH)?.length ?? 0) + (text.match(/[éèêàçùâîôûœ]/gi)?.length ?? 0) * 0.5;
  const en = text.match(ENGLISH)?.length ?? 0;
  if (fr === en) return fallback;
  return fr > en ? 'fr' : 'en';
}

/**
 * Synthèse vocale : Kyutai Pocket TTS sur le poste (IA locale), ou API d'une connexion compatible OpenAI
 * (`/audio/speech`). Les voix du système sont jouées directement par l'interface.
 */
export class SpeechService {
  constructor(
    private readonly deps: {
      settings: () => Settings;
      providers: ProviderService;
      usage: UsageService;
      localAi: LocalAiService;
      fetch?: typeof fetch;
    },
  ) {}

  status(): SpeechStatus {
    const s = this.deps.settings().speech;
    if (s.engine === 'system') return { engine: 'system', ready: true, label: 'Voix du système', detail: null };
    if (s.engine === 'local') {
      const ready = this.deps.localAi.installed('pocket-tts');
      return { engine: 'local', ready, label: 'Kyutai Pocket TTS (local)', detail: ready ? null : 'Pocket TTS n’est pas installé.' };
    }
    const provider = s.apiProviderId !== null ? this.deps.providers.list().find((p) => p.id === s.apiProviderId) : null;
    if (!provider) return { engine: 'api', ready: false, label: null, detail: 'Choisissez une connexion pour la synthèse vocale.' };
    return { engine: 'api', ready: provider.enabled, label: `${provider.name} / ${s.apiModel}`, detail: provider.enabled ? null : `La connexion « ${provider.name} » est désactivée.` };
  }

  /** Pocket TTS : le processus démarre avant la première phrase (lecture d'une réponse). */
  prepare(): void {
    if (this.deps.settings().speech.engine === 'local') this.deps.localAi.prepare('pocket-tts');
  }

  async synthesize(text: string, signal: AbortSignal, language?: string): Promise<SpeechAudio> {
    const clean = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
    if (!clean) throw new HarnessError('invalid_argument', 'Texte vide.');
    const s = this.deps.settings();
    const started = performance.now();
    if (s.speech.engine === 'system') throw new HarnessError('invalid_argument', 'Les voix du système sont jouées par l’interface.');
    if (s.speech.engine === 'local') {
      const fallback = s.voice.language === 'en' ? 'en' : s.voice.language === 'fr' ? 'fr' : s.general.language === 'en' ? 'en' : 'fr';
      const lang = language === 'fr' || language === 'en' ? language : guessLanguage(clean, fallback);
      const r = await this.deps.localAi.synthesize(clean, lang, lang === 'fr' ? s.speech.localVoiceFr : s.speech.localVoiceEn, signal);
      return { audioBase64: r.audioBase64, format: 'pcm16', sampleRate: r.sampleRate, engine: 'local', ms: Math.round(performance.now() - started) };
    }
    if (s.speech.apiProviderId === null) throw new HarnessError('invalid_argument', 'Aucune connexion choisie pour la synthèse vocale (Réglages › Fonctions IA).');
    const { provider, conn } = await this.deps.providers.connection(s.speech.apiProviderId as Id);
    if (provider.kind === 'acp' || provider.kind === 'composite' || provider.kind === 'local') throw new HarnessError('invalid_argument', `« ${provider.name} » ne propose pas d’API de synthèse vocale.`);
    const usageId = this.deps.usage.start({ kind: 'speech', conversationId: null, projectId: null, providerId: provider.id, providerName: provider.name, model: s.speech.apiModel });
    try {
      const headers: Record<string, string> = { ...conn.options.headers, 'content-type': 'application/json' };
      if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;
      const body: Record<string, unknown> = { model: s.speech.apiModel, input: clean, response_format: 'mp3' };
      if (s.speech.apiVoice) body.voice = s.speech.apiVoice;
      const r = await (this.deps.fetch ?? fetch)(`${conn.baseUrl.replace(/\/+$/, '')}/audio/speech`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
      if (!r.ok) {
        const detail = (await r.text()).slice(0, 200);
        throw new HarnessError(r.status === 401 || r.status === 403 ? 'provider_auth' : 'provider_bad_request', `Synthèse vocale refusée (HTTP ${r.status}) : ${detail}`);
      }
      const audio = Buffer.from(await r.arrayBuffer());
      if (!audio.length) throw new HarnessError('provider_bad_request', 'Synthèse vocale : réponse vide.');
      this.deps.usage.finish(usageId, { firstTokenMs: null, inputTokens: null, outputTokens: null, cachedInputTokens: null, reasoningTokens: null, estimated: true, status: 'ok' });
      return { audioBase64: audio.toString('base64'), format: 'mp3', sampleRate: null, engine: 'api', ms: Math.round(performance.now() - started) };
    } catch (e) {
      this.deps.usage.finish(usageId, { firstTokenMs: null, inputTokens: null, outputTokens: null, cachedInputTokens: null, reasoningTokens: null, estimated: true, status: signal.aborted ? 'cancelled' : 'error' });
      throw e;
    }
  }
}
