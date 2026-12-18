/**
 * Voix dans l'interface : enregistrement du micro en PCM float32 mono 16 kHz (format attendu par
 * Whisper et par voice.transcribe), niveau sonore, détection de la parole (pauses pour la transcription
 * en direct, silence final pour la conversation vocale), et lecture à voix haute.
 */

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

/** Lit un texte avec une voix du système ; se résout à la fin de la lecture (ou à son arrêt). */
export async function speak(text: string, opts: { voiceName?: string; rate?: number; lang?: string } = {}): Promise<void> {
  if (typeof speechSynthesis === 'undefined' || !text.trim()) return;
  speechSynthesis.cancel();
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
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}
