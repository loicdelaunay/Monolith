import { HarnessError, type Id, type Settings, type VoiceStatus, type VoiceTranscript } from '@monolith/contracts';
import type { ProviderService } from './providers.ts';
import type { UsageService } from './usage.ts';
import type { LocalAiService } from '../local/ai-runtime.ts';

/** PCM float32 mono 16 kHz (base64) → WAV 16 bits, pour les API de transcription. */
export function wavFromFloat32(base64: string): Buffer {
  const raw = Buffer.from(base64, 'base64');
  const samples = Math.floor(raw.length / 4);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24);
  out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const v = Math.max(-1, Math.min(1, raw.readFloatLE(i * 4)));
    out.writeInt16LE(Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), 44 + i * 2);
  }
  return out;
}

/**
 * Reconnaissance vocale : Whisper sur le poste (IA locale), ou API de transcription d'une connexion
 * compatible OpenAI (`/audio/transcriptions`). L'audio arrive déjà décodé par l'interface (PCM 16 kHz).
 */
export class VoiceService {
  constructor(
    private readonly deps: {
      settings: () => Settings;
      providers: ProviderService;
      usage: UsageService;
      localAi: LocalAiService;
      fetch?: typeof fetch;
    },
  ) {}

  status(): VoiceStatus {
    const v = this.deps.settings().voice;
    if (v.engine === 'local') {
      const ready = this.deps.localAi.installed(`whisper-${v.localModel}`);
      return { engine: 'local', ready, label: `Whisper ${v.localModel} (local)`, detail: ready ? null : `Whisper ${v.localModel} n’est pas installé.` };
    }
    const provider = v.apiProviderId !== null ? this.deps.providers.list().find((p) => p.id === v.apiProviderId) : null;
    if (!provider) return { engine: 'api', ready: false, label: null, detail: 'Choisissez une connexion pour la transcription.' };
    return { engine: 'api', ready: provider.enabled, label: `${provider.name} / ${v.apiModel}`, detail: provider.enabled ? null : `La connexion « ${provider.name} » est désactivée.` };
  }

  /** Whisper local : le modèle se charge pendant qu'on parle, pas à la première phrase. */
  prepare(): void {
    const v = this.deps.settings().voice;
    if (v.engine === 'local') this.deps.localAi.prepare(`whisper-${v.localModel}`);
  }

  async transcribe(audioBase64: string, signal: AbortSignal, hints: { prompt?: string; language?: string } = {}): Promise<VoiceTranscript> {
    if (typeof audioBase64 !== 'string' || audioBase64.length < 100) throw new HarnessError('invalid_argument', 'Enregistrement vide.');
    const v = this.deps.settings().voice;
    // Langue réglée, sinon celle détectée au premier segment (une phrase courte se détecte mal).
    const hinted = typeof hints.language === 'string' && /^[a-z]{2,3}$/.test(hints.language) ? hints.language : null;
    const language = v.language === 'auto' ? hinted : v.language;
    const prompt = typeof hints.prompt === 'string' && hints.prompt.trim() ? hints.prompt.slice(-400) : null;
    const started = performance.now();
    const seconds = Math.round((Buffer.byteLength(audioBase64, 'base64') / 4 / 16000) * 10) / 10;
    if (v.engine === 'local') {
      const r = await this.deps.localAi.transcribe(v.localModel, audioBase64, language, signal, prompt);
      return { text: r.text, language: r.language, engine: 'local', model: `whisper-${v.localModel}`, seconds, ms: Math.round(performance.now() - started) };
    }
    if (v.apiProviderId === null) throw new HarnessError('invalid_argument', 'Aucune connexion choisie pour la transcription (Réglages › Fonctions IA).');
    const { provider, conn } = await this.deps.providers.connection(v.apiProviderId as Id);
    if (provider.kind === 'acp' || provider.kind === 'composite' || provider.kind === 'local') throw new HarnessError('invalid_argument', `« ${provider.name} » ne propose pas d’API de transcription.`);
    const usageId = this.deps.usage.start({ kind: 'transcription', conversationId: null, projectId: null, providerId: provider.id, providerName: provider.name, model: v.apiModel });
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wavFromFloat32(audioBase64))], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', v.apiModel);
      form.append('response_format', 'json');
      if (language) form.append('language', language);
      if (prompt) form.append('prompt', prompt);
      const headers: Record<string, string> = { ...conn.options.headers };
      if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;
      const r = await (this.deps.fetch ?? fetch)(`${conn.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`, { method: 'POST', headers, body: form, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
      const body = await r.text();
      if (!r.ok) throw new HarnessError(r.status === 401 || r.status === 403 ? 'provider_auth' : 'provider_bad_request', `Transcription refusée (HTTP ${r.status}) : ${body.slice(0, 200)}`);
      let text = '';
      try {
        const json = JSON.parse(body) as { text?: unknown; language?: unknown };
        text = typeof json.text === 'string' ? json.text : '';
      } catch {
        text = body;
      }
      this.deps.usage.finish(usageId, { firstTokenMs: null, inputTokens: null, outputTokens: null, cachedInputTokens: null, reasoningTokens: null, estimated: true, status: 'ok' });
      return { text: text.trim(), language, engine: 'api', model: v.apiModel, seconds, ms: Math.round(performance.now() - started) };
    } catch (e) {
      this.deps.usage.finish(usageId, { firstTokenMs: null, inputTokens: null, outputTokens: null, cachedInputTokens: null, reasoningTokens: null, estimated: true, status: signal.aborted ? 'cancelled' : 'error' });
      throw e;
    }
  }
}
