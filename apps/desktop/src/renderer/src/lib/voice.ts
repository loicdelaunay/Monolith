/**
 * Voix dans l'interface : enregistrement du micro en PCM float32 mono 16 kHz (format attendu par
 * Whisper et par voice.transcribe), niveau sonore, détection de la parole (pauses pour la transcription
 * en direct, silence final pour la conversation vocale), et lecture à voix haute.
 */
import { reactive } from 'vue';
import { api } from '../api.ts';

export interface Recorder {
  /** Niveau RMS courant (0 à 1), pour l'indicateur. */
  level(): number;
  /** Temps écoulé depuis le début (s), même si le micro n'envoie rien. */
  seconds(): number;
  /** Échantillons reçus (16 kHz). */
  samples(): number;
  /** De la parole a été entendue (sinon : micro muet, ou silence). */
  speech(): boolean;
  /** La parole est en cours (pas en pause). */
  speaking(): boolean;
  /** Audio entre deux positions (échantillons), en base64 float32 little-endian. */
  slice(from: number, to?: number): string;
  /** Arrête l'enregistrement (l'audio reste lisible avec `slice`). */
  stop(): void;
}

export interface RecordOptions {
  /** Pause dans la parole (fin de phrase) : position de début du silence, pour valider un segment. */
  onPause?: (atSample: number) => void;
  pauseMs?: number;
  /** Conversation vocale : silence prolongé après de la parole (envoi). */
  onSilence?: () => void;
  silenceMs?: number;
  /** Aucun son reçu du micro après 2 secondes (micro coupé, autorisation Windows). */
  onNoInput?: () => void;
}

export const SAMPLE_RATE = 16000;
const FRAME = 2048;

function toBase64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Démarre l'enregistrement du micro (demande l'accès au premier appel). */
export async function startRecording(options: RecordOptions = {}): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  // Le navigateur rééchantillonne l'entrée à 16 kHz.
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  // Contexte créé après l'attente du micro : il peut démarrer suspendu.
  if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(FRAME, 1, 1);
  const started = performance.now();
  let buffer = new Float32Array(SAMPLE_RATE * 30);
  let length = 0;
  let level = 0;
  // Bruit de fond : niveau le plus bas des 3 dernières secondes. La parole a toujours de courts creux
  // entre les mots, et un bruit qui monte (gain automatique du micro) est suivi au lieu d'être pris
  // pour de la parole sans fin, ce qui empêchait l'envoi après un silence.
  const recent: number[] = [];
  const span = Math.ceil((SAMPLE_RATE * 3) / FRAME);
  let voiced = 0;
  let speech = false;
  let speaking = false;
  let silenceSince: number | null = null;
  let pauseFired = false;
  let silenceFired = false;
  processor.onaudioprocess = (e) => {
    const data = e.inputBuffer.getChannelData(0);
    if (length + data.length > buffer.length) {
      const grown = new Float32Array(buffer.length * 2);
      grown.set(buffer.subarray(0, length));
      buffer = grown;
    }
    buffer.set(data, length);
    length += data.length;
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i]! * data[i]!;
    level = Math.sqrt(sum / data.length);
    recent.push(level);
    if (recent.length > span) recent.shift();
    const floor = Math.min(...recent);
    const threshold = Math.max(0.006, floor * 2.5);
    if (level > threshold) {
      voiced++;
      // Deux trames de suite (≈ 250 ms) : de la parole, pas un clic.
      if (voiced >= 2) {
        speech = true;
        speaking = true;
        silenceSince = null;
        pauseFired = false;
        silenceFired = false;
      }
    } else {
      voiced = 0;
      if (speech) {
        silenceSince ??= length - data.length;
        const ms = ((length - silenceSince) / SAMPLE_RATE) * 1000;
        if (ms > (options.pauseMs ?? 600) && !pauseFired) {
          pauseFired = true;
          speaking = false;
          options.onPause?.(silenceSince);
        }
        if (ms > (options.silenceMs ?? 1200) && !silenceFired) {
          silenceFired = true;
          options.onSilence?.();
        }
      }
    }
  };
  source.connect(processor);
  processor.connect(ctx.destination);
  const noInput = setTimeout(() => {
    if (length === 0) options.onNoInput?.();
  }, 2000);
  let stopped = false;
  return {
    level: () => level,
    seconds: () => (performance.now() - started) / 1000,
    samples: () => length,
    speech: () => speech,
    speaking: () => speaking,
    slice: (from, to) => toBase64(buffer.slice(Math.max(0, from), Math.min(length, to ?? length))),
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(noInput);
      processor.onaudioprocess = null;
      processor.disconnect();
      source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}

/** Texte d'une réponse lisible à voix haute : sans blocs de code, liens réduits à leur texte, sans balisage. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' (bloc de code) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Voix disponibles (chargées de façon asynchrone par le navigateur). */
export function voices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof speechSynthesis === 'undefined') return Promise.resolve([]);
  const now = speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

/** Lecture en cours (bouton « Écouter » des réponses) : identifiant de la lecture et préparation du premier passage. */
export const speechState = reactive({ id: null as string | null, loading: false });

export interface SpeakOptions {
  /** Moteur réglé (Réglages › Fonctions IA › Synthèse vocale). */
  engine?: 'system' | 'local' | 'api';
  voiceName?: string;
  rate?: number;
  lang?: string;
  /** Identifiant de la lecture (message lu), exposé par `speechState`. */
  id?: string;
  /** Erreur du moteur : la lecture continue avec la voix du système. */
  onError?: (message: string) => void;
}

let session = 0;
let current: HTMLAudioElement | null = null;

/**
 * Lit un texte à voix haute ; se résout à la fin de la lecture (ou à son arrêt). Pocket TTS et les API
 * lisent passage par passage : le suivant se prépare pendant que le précédent est joué.
 */
export async function speak(text: string, opts: SpeakOptions = {}): Promise<void> {
  stopSpeaking();
  const mine = ++session;
  if (!text.trim()) return;
  speechState.id = opts.id ?? null;
  try {
    if (opts.engine === 'local' || opts.engine === 'api') {
      try {
        await speakModel(text, opts, mine);
        return;
      } catch (e) {
        if (mine !== session) return;
        opts.onError?.(e instanceof Error ? e.message : String(e));
      }
    }
    if (mine === session) await speakSystem(text, opts);
  } finally {
    if (mine === session) {
      speechState.id = null;
      speechState.loading = false;
    }
  }
}

/** Passages d'une à quelques phrases ; le premier est court pour que la lecture démarre vite. */
export function speechChunks(text: string, first = 140, max = 280): string[] {
  const sentences = (text.match(/[^.!?…\n]+(?:[.!?…]+["»)\]]*|\n|$)/g) ?? [text]).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const sentence of sentences) {
    const limit = out.length === 0 ? first : max;
    if (cur && cur.length + 1 + sentence.length > limit) {
      out.push(cur);
      cur = sentence;
    } else cur = cur ? `${cur} ${sentence}` : sentence;
  }
  if (cur) out.push(cur);
  // Phrase très longue : coupée aux virgules, puis aux espaces.
  return out.flatMap((c) => {
    if (c.length <= max * 1.5) return [c];
    const parts: string[] = [];
    let rest = c;
    while (rest.length > max) {
      const cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf(' ', max));
      const at = cut > max / 3 ? cut + 1 : max;
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    return parts;
  });
}

async function synthesize(text: string, lang: string | undefined): Promise<Blob> {
  const out = await api.call('speech.synthesize', { text, language: lang === 'fr' || lang === 'en' ? lang : undefined });
  const bytes = Uint8Array.from(atob(out.audioBase64), (c) => c.charCodeAt(0));
  if (out.format === 'mp3') return new Blob([bytes], { type: 'audio/mpeg' });
  return new Blob([wavHeader(bytes.length, out.sampleRate ?? 24000), bytes], { type: 'audio/wav' });
}

function wavHeader(dataBytes: number, rate: number): ArrayBuffer {
  const h = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) => [...s].forEach((c, i) => h.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  h.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVEfmt ');
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true);
  h.setUint16(22, 1, true);
  h.setUint32(24, rate, true);
  h.setUint32(28, rate * 2, true);
  h.setUint16(32, 2, true);
  h.setUint16(34, 16, true);
  text(36, 'data');
  h.setUint32(40, dataBytes, true);
  return h.buffer;
}

async function speakModel(text: string, opts: SpeakOptions, mine: number): Promise<void> {
  const chunks = speechChunks(text);
  speechState.loading = true;
  let next = synthesize(chunks[0]!, opts.lang);
  for (let i = 0; i < chunks.length; i++) {
    const blob = await next;
    if (mine !== session) return;
    speechState.loading = false;
    // Passage suivant préparé pendant la lecture de celui-ci.
    if (i + 1 < chunks.length) {
      next = synthesize(chunks[i + 1]!, opts.lang);
      next.catch(() => undefined);
    }
    await play(blob, opts.rate ?? 1, mine);
    if (mine !== session) return;
  }
}

function play(blob: Blob, rate: number, mine: number): Promise<void> {
  if (mine !== session) return Promise.resolve();
  const url = URL.createObjectURL(blob);
  const el = new Audio(url);
  // Vitesse sans changer la hauteur de la voix.
  el.preservesPitch = true;
  el.playbackRate = rate;
  current = el;
  return new Promise<void>((resolve) => {
    const done = () => {
      URL.revokeObjectURL(url);
      if (current === el) current = null;
      resolve();
    };
    el.onended = done;
    el.onerror = done;
    el.onpause = () => {
      if (!el.ended) done();
    };
    el.play().catch(done);
  });
}

/** Voix du système (synthèse du navigateur). */
async function speakSystem(text: string, opts: SpeakOptions): Promise<void> {
  if (typeof speechSynthesis === 'undefined') return;
  const list = await voices();
  const u = new SpeechSynthesisUtterance(text.slice(0, 8000));
  const voice = (opts.voiceName && list.find((v) => v.name === opts.voiceName)) || (opts.lang ? list.find((v) => v.lang.toLowerCase().startsWith(opts.lang!.toLowerCase())) : undefined);
  if (voice) u.voice = voice;
  if (opts.lang && !voice) u.lang = opts.lang;
  u.rate = opts.rate ?? 1;
  await new Promise<void>((resolve) => {
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking(): void {
  session++;
  speechState.id = null;
  speechState.loading = false;
  current?.pause();
  current = null;
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}
