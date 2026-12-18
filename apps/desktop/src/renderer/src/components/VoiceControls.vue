<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useToast } from 'primevue/usetoast';
import type { Conversation } from '@monolith/contracts';
import { api, errorMessage } from '../api.ts';
import { messagesOf, store } from '../stores/app.ts';
import { uiState } from '../ui-state.ts';
import { speak, speakableText, startRecording, stopSpeaking, type Recorder } from '../lib/voice.ts';

/**
 * Micro de la zone de saisie. Clic : dictée (le texte reconnu va dans la saisie, à relire avant
 * d'envoyer). Conversation vocale : envoi automatique après un silence, réponse lue à voix haute,
 * puis nouvelle écoute, jusqu'à l'arrêt.
 */
const props = defineProps<{ conversation: Conversation }>();
const emit = defineEmits<{ dictated: [text: string]; send: [text: string] }>();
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

async function ensureReady(): Promise<boolean> {
  const st = await api.call('voice.status').catch(() => null);
  if (st?.ready) return true;
  toast.add({ severity: 'warn', summary: t('voice.notReady'), detail: st?.detail ?? undefined, life: 6000 });
  uiState.settingsSection = 'ai';
  uiState.settingsOpen = true;
  return false;
}

async function record(): Promise<void> {
  try {
    recorder = await startRecording({
      silenceMs: voice.value?.silenceMs ?? 1200,
      onLevel: (v) => (level.value = v),
      ...(conversationMode.value ? { onSilence: () => void finish() } : {}),
    });
  } catch (e) {
    state.value = 'idle';
    conversationMode.value = false;
    toast.add({ severity: 'error', summary: t('voice.micDenied'), detail: errorMessage(e), life: 7000 });
    return;
  }
  state.value = 'recording';
  seconds.value = 0;
  clearInterval(ticker);
  ticker = setInterval(() => (seconds.value = Math.floor(recorder?.seconds() ?? 0)), 250);
}

/** Fin d'enregistrement : transcription puis dictée ou envoi (conversation vocale). */
async function finish(): Promise<void> {
  const r = recorder;
  recorder = null;
  clearInterval(ticker);
  if (!r) return;
  const audio = await r.stop();
  level.value = 0;
  if (!audio || audio.seconds < 0.3) {
    if (conversationMode.value) return void record();
    state.value = 'idle';
    return;
  }
  state.value = 'transcribing';
  try {
    const out = await api.call('voice.transcribe', { audioBase64: audio.base64 });
    const text = out.text.trim();
    if (!conversationMode.value) {
      state.value = 'idle';
      if (text) emit('dictated', text);
      else toast.add({ severity: 'info', summary: t('voice.nothing'), life: 3000 });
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
  await record();
}

function stop() {
  conversationMode.value = false;
  awaitingReply = false;
  recorder?.cancel();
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
      await speak(text, { voiceName: voice.value.voiceName, rate: voice.value.rate, lang: voice.value.language === 'auto' ? undefined : voice.value.language });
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
defineExpose({ status, stop });
</script>

<template>
  <button
    type="button"
    class="round-btn mic"
    :class="{ live: state === 'recording' && !conversationMode, busy: state === 'transcribing' && !conversationMode }"
    :style="state === 'recording' && !conversationMode ? { '--level': Math.min(1, level * 8).toFixed(2) } : undefined"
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
    :style="conversationMode && state === 'recording' ? { '--level': Math.min(1, level * 8).toFixed(2) } : undefined"
    :aria-pressed="conversationMode"
    :aria-label="conversationMode ? t('voice.stopConversation') : t('voice.conversation')"
    v-tooltip.top="conversationMode ? t('voice.stopConversation') : t('voice.conversationHint')"
    @click="toggleConversation"
  >
    <i class="pi" :class="conversationMode ? 'pi-stop-circle' : 'pi-volume-up'" />
  </button>
  <span v-if="status" class="voice-status" role="status">
    <span class="dot" :class="state" />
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
}
.dot.recording {
  background: var(--mh-danger);
  animation: pulse 1s ease-in-out infinite;
}
.dot.speaking,
.dot.waiting {
  background: var(--mh-accent);
}
@keyframes pulse {
  50% {
    opacity: 0.35;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dot.recording {
    animation: none;
  }
}
</style>
