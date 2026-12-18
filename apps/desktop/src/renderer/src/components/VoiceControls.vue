<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useToast } from 'primevue/usetoast';
import type { Conversation } from '@monolith/contracts';
import { api, errorMessage } from '../api.ts';
import { messagesOf, store } from '../stores/app.ts';
import { uiState } from '../ui-state.ts';
import { SAMPLE_RATE, speak, speakableText, startRecording, stopSpeaking, type Recorder } from '../lib/voice.ts';

/**
 * Micro de la zone de saisie, avec transcription en direct : chaque phrase est transcrite à la pause
 * qui la suit, et (Whisper local) la phrase en cours s'affiche pendant qu'on parle. Clic : dictée (le
 * texte s'écrit dans la saisie, à relire avant d'envoyer). Conversation vocale : envoi après un
 * silence, réponse lue à voix haute, puis nouvelle écoute, jusqu'à l'arrêt.
 */
const props = defineProps<{ conversation: Conversation }>();
const emit = defineEmits<{ start: []; live: [text: string]; dictated: [text: string]; send: [text: string] }>();
const { t } = useI18n();
const toast = useToast();

type State = 'idle' | 'recording' | 'transcribing' | 'waiting' | 'speaking';
const state = ref<State>('idle');
const conversationMode = ref(false);
const level = ref(0);
const seconds = ref(0);
let recorder: Recorder | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;

const voice = computed(() => store.settings?.voice);
/** Aperçu de la phrase en cours : seulement avec Whisper local (une API serait appelée en boucle). */
const livePreview = computed(() => voice.value?.engine === 'local');

// ---------- Transcription en direct ----------
let committed = '';
let partial = '';
let segmentStart = 0;
let language: string | null = null;
let chain: Promise<void> = Promise.resolve();
let partialBusy = false;
let session = 0;

const join = (a: string, b: string) => (a && b ? `${a}${/[\s-]$/.test(a) ? '' : ' '}${b}` : a || b);
function showLive() {
  emit('live', join(committed, partial).trim());
}
async function transcribe(rec: Recorder, from: number, to?: number, withContext = true): Promise<string> {
  const audio = rec.slice(from, to);
  // Moins d'un tiers de seconde : rien d'exploitable.
  if (audio.length < Math.ceil((SAMPLE_RATE * 4 * 0.3) / 3) * 4) return '';
  const prompt = withContext ? committed.slice(-240) || undefined : undefined;
  const out = await api.call('voice.transcribe', { audioBase64: audio, prompt, language: language ?? undefined });
  language ??= out.language;
  return out.text.trim();
}
/** Pause : la phrase est validée (transcription dans l'ordre des phrases). */
function commit(rec: Recorder, at: number) {
  const from = segmentStart;
  segmentStart = at;
  const mine = session;
  chain = chain.then(async () => {
    const text = await transcribe(rec, from, at).catch(() => '');
    if (mine !== session) return;
    committed = join(committed, text);
    partial = '';
    showLive();
  });
}
async function refreshPartial() {
  const rec = recorder;
  if (!rec || partialBusy || !livePreview.value || !rec.speaking()) return;
  if (rec.samples() - segmentStart < SAMPLE_RATE * 1) return;
  partialBusy = true;
  const mine = session;
  try {
    await chain;
    const text = await transcribe(rec, segmentStart).catch(() => null);
    if (mine === session && recorder === rec && text !== null) {
      partial = text;
      showLive();
    }
  } finally {
    partialBusy = false;
  }
}

async function ensureReady(): Promise<boolean> {
  const st = await api.call('voice.status').catch(() => null);
  if (st?.ready) return true;
  toast.add({ severity: 'warn', summary: t('voice.notReady'), detail: st?.detail ?? undefined, life: 6000 });
  uiState.settingsSection = 'ai';
  uiState.settingsOpen = true;
  return false;
}

async function record(): Promise<void> {
  session++;
  committed = '';
  partial = '';
  segmentStart = 0;
  chain = Promise.resolve();
  emit('start');
  void api.call('voice.prepare').catch(() => undefined);
  try {
    const rec = await startRecording({
      pauseMs: 600,
      silenceMs: voice.value?.silenceMs ?? 1200,
      onPause: (at) => commit(rec, at),
      ...(conversationMode.value ? { onSilence: () => void finish() } : {}),
      onNoInput: () => toast.add({ severity: 'warn', summary: t('voice.noInput'), detail: t('voice.noInputHint'), life: 8000 }),
    });
    recorder = rec;
  } catch (e) {
    state.value = 'idle';
    conversationMode.value = false;
    toast.add({ severity: 'error', summary: t('voice.micDenied'), detail: errorMessage(e), life: 7000 });
    return;
  }
  state.value = 'recording';
  seconds.value = 0;
  clearInterval(ticker);
  let tick = 0;
  ticker = setInterval(() => {
    seconds.value = Math.floor(recorder?.seconds() ?? 0);
    level.value = recorder?.level() ?? 0;
    if (++tick % 4 === 0) void refreshPartial();
  }, 250);
}

/** Fin d'enregistrement : dernière phrase transcrite, puis dictée ou envoi (conversation vocale). */
async function finish(): Promise<void> {
  const rec = recorder;
  recorder = null;
  clearInterval(ticker);
  if (!rec) return;
  rec.stop();
  level.value = 0;
  state.value = 'transcribing';
  const mine = session;
  try {
    await chain;
    // Whisper local, enregistrement court : une transcription de l'ensemble, plus juste que phrase par
    // phrase (contexte complet). Avec une API, les phrases déjà transcrites ne sont pas refacturées.
    if (livePreview.value && rec.samples() <= SAMPLE_RATE * 45 && rec.speech()) {
      const all = await transcribe(rec, 0, undefined, false).catch(() => null);
      if (mine !== session) return;
      if (all) committed = all;
      else committed = join(committed, await transcribe(rec, segmentStart)).trim();
    } else {
      const rest = await transcribe(rec, segmentStart);
      if (mine !== session) return;
      committed = join(committed, rest).trim();
    }
    partial = '';
    const text = committed;
    if (!conversationMode.value) {
      state.value = 'idle';
      emit('dictated', text);
      if (!text) toast.add({ severity: 'info', summary: rec.speech() ? t('voice.nothing') : t('voice.noSpeech'), life: 4000 });
      return;
    }
    if (!text) return void record();
    state.value = 'waiting';
    awaitingReply = true;
    sawGenerating = false;
    emit('send', text);
  } catch (e) {
    state.value = 'idle';
    conversationMode.value = false;
    toast.add({ severity: 'error', summary: t('voice.failed'), detail: errorMessage(e), life: 7000 });
  }
}

async function toggleDictation() {
  if (state.value === 'recording' && !conversationMode.value) return void finish();
  if (state.value !== 'idle') return stop();
  if (!(await ensureReady())) return;
  conversationMode.value = false;
  await record();
}

async function toggleConversation() {
  if (conversationMode.value) return stop();
  if (state.value !== 'idle') return;
  if (!(await ensureReady())) return;
  conversationMode.value = true;
  // Lecture des réponses par Pocket TTS : le modèle se charge pendant qu'on parle.
  if (voice.value?.readAloud) void api.call('speech.prepare').catch(() => undefined);
  await record();
}

function stop() {
  session++;
  conversationMode.value = false;
  awaitingReply = false;
  recorder?.stop();
  recorder = null;
  clearInterval(ticker);
  stopSpeaking();
  level.value = 0;
  state.value = 'idle';
}

// Conversation vocale : à la fin de la réponse, lecture à voix haute puis nouvelle écoute.
let awaitingReply = false;
let sawGenerating = false;
watch(
  () => props.conversation.generating,
  async (generating) => {
    if (!awaitingReply) return;
    if (generating) {
      sawGenerating = true;
      return;
    }
    if (!sawGenerating) return;
    awaitingReply = false;
    if (!conversationMode.value) return;
    const last = [...messagesOf(props.conversation.id).value].reverse().find((m) => m.role === 'assistant');
    const text = last ? speakableText(last.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n')) : '';
    if (text && voice.value?.readAloud) {
      state.value = 'speaking';
      await speak(text, {
        id: 'voice-conversation',
        engine: store.settings?.speech.engine ?? 'system',
        voiceName: voice.value.voiceName,
        rate: voice.value.rate,
        lang: voice.value.language === 'auto' ? (language ?? undefined) : voice.value.language,
        onError: (message) => toast.add({ severity: 'warn', summary: t('aiFeatures.speech.failed'), detail: message, life: 6000 }),
      });
    }
    if (conversationMode.value) await record();
  },
);
// Changement de conversation : la conversation vocale s'arrête.
watch(() => props.conversation.id, stop);
onBeforeUnmount(stop);

const status = computed(() => {
  if (state.value === 'recording') return conversationMode.value ? t('voice.listeningConversation', { s: seconds.value }) : t('voice.listening', { s: seconds.value });
  if (state.value === 'transcribing') return t('voice.transcribing');
  if (state.value === 'waiting') return t('voice.waiting');
  if (state.value === 'speaking') return t('voice.speaking');
  return null;
});
const meter = computed(() => Math.min(1, level.value * 10));
defineExpose({ status, stop });
</script>

<template>
  <button
    type="button"
    class="round-btn mic"
    :class="{ live: state === 'recording' && !conversationMode, busy: state === 'transcribing' && !conversationMode }"
    :style="state === 'recording' && !conversationMode ? { '--level': meter.toFixed(2) } : undefined"
    :aria-pressed="state === 'recording' && !conversationMode"
    :aria-label="state === 'recording' && !conversationMode ? t('voice.stopDictation') : t('voice.dictate')"
    v-tooltip.top="state === 'recording' && !conversationMode ? t('voice.stopDictation') : t('voice.dictate')"
    @click="toggleDictation"
  >
    <i class="pi" :class="state === 'transcribing' && !conversationMode ? 'pi-spin pi-spinner' : 'pi-microphone'" />
  </button>
  <button
    type="button"
    class="round-btn talk"
    :class="{ live: conversationMode }"
    :style="conversationMode && state === 'recording' ? { '--level': meter.toFixed(2) } : undefined"
    :aria-pressed="conversationMode"
    :aria-label="conversationMode ? t('voice.stopConversation') : t('voice.conversation')"
    v-tooltip.top="conversationMode ? t('voice.stopConversation') : t('voice.conversationHint')"
    @click="toggleConversation"
  >
    <i class="pi" :class="conversationMode ? 'pi-stop-circle' : 'pi-volume-up'" />
  </button>
  <span v-if="status" class="voice-status" role="status">
    <span class="dot" :class="state" :style="state === 'recording' ? { transform: `scale(${(1 + meter * 0.8).toFixed(2)})` } : undefined" />
    {{ status }}
  </span>
</template>

<style scoped>
.round-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--mh-text);
  cursor: pointer;
  transition: background var(--mh-transition);
}
.round-btn:hover {
  background: var(--mh-hover);
}
.mic.live,
.talk.live {
  color: #fff;
  background: var(--mh-danger);
  box-shadow: 0 0 0 calc(var(--level, 0) * 6px) color-mix(in srgb, var(--mh-danger) 35%, transparent);
  transition: box-shadow 80ms linear;
}
.talk.live {
  background: var(--mh-accent);
  color: var(--mh-accent-text);
  box-shadow: 0 0 0 calc(var(--level, 0) * 6px) color-mix(in srgb, var(--mh-accent) 35%, transparent);
}
.voice-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 4px;
  font-size: 12px;
  color: var(--mh-muted);
  white-space: nowrap;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--mh-muted);
  transition: transform 80ms linear;
}
.dot.recording {
  background: var(--mh-danger);
}
.dot.speaking,
.dot.waiting {
  background: var(--mh-accent);
}
</style>
