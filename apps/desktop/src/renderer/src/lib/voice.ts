/**
 * Voix dans l'interface : enregistrement du micro en PCM float32 mono 16 kHz (format attendu par
 * Whisper et par voice.transcribe), niveau sonore, détection de fin de phrase (silence) pour la
 * conversation vocale, et lecture à voix haute par la synthèse vocale du système.
 */

export interface Recorder {
  /** Niveau RMS courant (0 à 1), pour l'indicateur. */
  readonly level: () => number;
  /** Durée enregistrée (s). */
  readonly seconds: () => number;
  /** Arrête et rend l'audio (base64, float32 little-endian, 16 kHz) ; null si rien n'a été dit. */
  stop(): Promise<{ base64: string; seconds: number; speech: boolean } | null>;
  cancel(): void;
}

export interface RecordOptions {
  /** Conversation vocale : appelé après `silenceMs` de silence suivant de la parole. */
  onSilence?: () => void;
  silenceMs?: number;
  onLevel?: (rms: number) => void;
}

const SAMPLE_RATE = 16000;

function toBase64(chunks: Float32Array[]): string {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  const bytes = new Uint8Array(all.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Démarre l'enregistrement du micro (demande l'accès au premier appel). */
export async function startRecording(options: RecordOptions = {}): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  // Le navigateur rééchantillonne l'entrée à 16 kHz.
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let level = 0;
  // Détection de la parole : seuil au-dessus du bruit de fond mesuré au début.
  let noise = 0.01;
  let calibrating = 6;
  let speech = false;
  let lastVoice = performance.now();
  let silenceFired = false;
  processor.onaudioprocess = (e) => {
    const data = new Float32Array(e.inputBuffer.getChannelData(0));
    chunks.push(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i]! * data[i]!;
    level = Math.sqrt(sum / data.length);
    options.onLevel?.(level);
    if (calibrating > 0) {
      calibrating--;
      noise = Math.max(0.004, (noise + level) / 2);
      return;
    }
    const threshold = Math.max(0.015, noise * 3);
    if (level > threshold) {
      speech = true;
      lastVoice = performance.now();
    } else if (speech && !silenceFired && options.onSilence && performance.now() - lastVoice > (options.silenceMs ?? 1200)) {
      silenceFired = true;
      options.onSilence();
    }
  };
  source.connect(processor);
  processor.connect(ctx.destination);
  const close = () => {
    processor.disconnect();
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
  const seconds = () => chunks.reduce((n, c) => n + c.length, 0) / SAMPLE_RATE;
  return {
    level: () => level,
    seconds,
    async stop() {
      close();
      if (chunks.length === 0) return null;
      return { base64: toBase64(chunks), seconds: seconds(), speech };
    },
    cancel: close,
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

/** Lit un texte ; se résout à la fin de la lecture (ou à son arrêt). */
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
