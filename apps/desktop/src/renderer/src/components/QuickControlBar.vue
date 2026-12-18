<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from 'primevue/button';
import type { QuickControlStatus } from '@monolith/contracts';
import { api, errorMessage, host } from '../api.ts';
import { startRecording, type Recorder } from '../lib/voice.ts';

/**
 * Barre flottante du Contrôle rapide (fenêtre toujours au premier plan, en haut de l'écran) : demande
 * à la voix ou au clavier, action en cours, étapes, pause avant une action risquée, arrêt (bouton ou
 * Échap deux fois), consignes en cours de route.
 */
const { t } = useI18n();
const status = ref<QuickControlStatus | null>(null);
const input = ref('');
const field = ref<HTMLInputElement | null>(null);
const root = ref<HTMLElement | null>(null);
const error = ref<string | null>(null);
const state = computed(() => status.value?.state ?? null);
const running = computed(() => !!state.value?.running);
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;

async function submit() {
  const text = input.value.trim();
  if (!text) return;
  error.value = null;
  try {
    status.value = running.value || state.value?.phase === 'needs_help' ? await api.call('quick.guide', { text }) : await api.call('quick.start', { instruction: text });
    input.value = '';
  } catch (e) {
    error.value = errorMessage(e);
  }
}
async function stop() {
  status.value = await api.call('quick.stop');
}
async function close() {
  if (running.value) await stop();
  window.close();
}
async function confirm(proceed: boolean) {
  status.value = await api.call('quick.confirm', { proceed });
}

// ---------- Voix : dictée de la demande, envoyée à la fin ----------
const recorder = ref<Recorder | null>(null);
const transcribing = ref(false);
async function toggleMic() {
  if (recorder.value) {
    const r = recorder.value;
    recorder.value = null;
    r.stop();
    if (r.samples() < 16000 * 0.3) return;
    transcribing.value = true;
    try {
      const out = await api.call('voice.transcribe', { audioBase64: r.slice(0) });
      input.value = out.text.trim();
      if (input.value) await submit();
    } catch (e) {
      error.value = errorMessage(e);
    } finally {
      transcribing.value = false;
    }
    return;
  }
  try {
    recorder.value = await startRecording({ onSilence: () => void toggleMic(), silenceMs: 1400, onNoInput: () => (error.value = t('voice.noInput')) });
  } catch (e) {
    error.value = errorMessage(e);
  }
}

const confirmLeft = computed(() => {
  const until = state.value?.confirm?.until;
  return until ? Math.max(0, Math.ceil((Date.parse(until) - now.value) / 1000)) : 0;
});

// Hauteur de la fenêtre ajustée au contenu (étapes, questions).
async function fit() {
  await nextTick();
  const h = root.value?.scrollHeight;
  if (h) void host.resizeQuickBar(h + 2);
}
watch(() => [state.value?.steps.length, state.value?.phase, state.value?.message, error.value], fit);

const offs: (() => void)[] = [];
onMounted(async () => {
  document.title = t('quick.title');
  status.value = await api.call('quick.status');
  offs.push(
    api.on('quick.changed', (s) => (status.value = s)),
    host.onQuickStop(() => void stop()),
  );
  clock = setInterval(() => (now.value = Date.now()), 250);
  field.value?.focus();
  void fit();
});
onBeforeUnmount(() => {
  offs.forEach((f) => f());
  clearInterval(clock);
  recorder.value?.stop();
});
const pct = (p: number | null) => (p === null ? '' : ` · ${Math.round(p * 100)} %`);
</script>

<template>
  <div ref="root" class="qc" :class="{ running }">
    <header class="drag">
      <i class="pi pi-bolt logo" />
      <strong>{{ t('quick.title') }}</strong>
      <span v-if="state?.window" class="win">{{ t('quick.window', { title: state.window }) }}</span>
      <span class="spacer" />
      <button type="button" class="icon no-drag" :aria-label="t('quick.openMain')" v-tooltip.bottom="t('quick.openMain')" @click="host.showMainWindow()"><i class="pi pi-window-maximize" /></button>
      <button type="button" class="icon no-drag" :aria-label="t('common.close')" v-tooltip.bottom="t('common.close')" @click="close"><i class="pi pi-times" /></button>
    </header>

    <p v-if="!status?.available && !running" class="mh-hint warn">{{ status?.reason }}</p>

    <form class="ask no-drag" @submit.prevent="submit">
      <input
        ref="field"
        v-model="input"
        class="field"
        :placeholder="running ? t('quick.guidePlaceholder') : state?.phase === 'needs_help' ? t('quick.answerPlaceholder') : t('quick.placeholder')"
        :aria-label="t('quick.placeholder')"
        :disabled="!status?.available && !running"
      />
      <button type="button" class="round" :class="{ live: recorder }" :aria-label="recorder ? t('voice.stopDictation') : t('voice.dictate')" v-tooltip.bottom="recorder ? t('voice.stopDictation') : t('voice.dictate')" :disabled="transcribing" @click="toggleMic">
        <i class="pi" :class="transcribing ? 'pi-spin pi-spinner' : 'pi-microphone'" />
      </button>
      <Button v-if="running" type="button" :label="t('quick.stop')" icon="pi pi-stop" severity="danger" size="small" @click="stop" />
      <Button v-else type="submit" :label="t('quick.go')" icon="pi pi-play" size="small" :disabled="!input.trim() || !status?.available" />
    </form>

    <div v-if="state?.confirm" class="confirm" role="alert">
      <i class="pi pi-exclamation-triangle" />
      <span>{{ t('quick.confirm', { label: state.confirm.label, s: confirmLeft }) }}</span>
      <Button :label="t('quick.confirmNow')" size="small" @click="confirm(true)" />
      <Button :label="t('quick.confirmCancel')" size="small" severity="secondary" outlined @click="confirm(false)" />
    </div>
    <p v-else-if="running && state?.current" class="now" role="status"><i class="pi pi-spin pi-spinner" /> {{ state.current }}</p>
    <p v-if="state?.message" class="message" :class="state.phase">{{ state.message }}</p>
    <p v-if="error" class="message error" role="alert">{{ error }}</p>

    <ol v-if="state?.steps.length" class="steps">
      <li v-for="(s, i) in state.steps" :key="i" :class="{ failed: !s.ok }">
        <i class="pi" :class="s.ok ? 'pi-check' : 'pi-times'" />
        <span class="label">{{ s.label }}</span>
        <span class="by">{{ t(`quick.by.${s.by}`) }}{{ pct(s.probability) }}</span>
      </li>
    </ol>
    <p v-if="running" class="hint">{{ t('quick.stopHint') }}</p>
  </div>
</template>

<style scoped>
.qc {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px 10px;
  background: var(--mh-elevated);
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  box-sizing: border-box;
}
.qc.running {
  border-color: var(--mh-accent);
  box-shadow: inset 0 0 0 1px var(--mh-accent);
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.drag {
  -webkit-app-region: drag;
}
.no-drag,
.drag button {
  -webkit-app-region: no-drag;
}
.logo {
  color: var(--mh-accent);
}
.win {
  color: var(--mh-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 50%;
}
.spacer {
  flex: 1;
}
.icon {
  border: 0;
  background: transparent;
  color: var(--mh-muted);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;
}
.icon:hover {
  background: var(--mh-hover);
  color: var(--mh-text);
}
.ask {
  display: flex;
  align-items: center;
  gap: 6px;
}
.field {
  flex: 1;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--mh-border);
  border-radius: 999px;
  background: var(--mh-surface);
  color: var(--mh-text);
  font: inherit;
  outline: none;
}
.field:focus {
  border-color: var(--mh-accent);
}
.round {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid var(--mh-border);
  background: var(--mh-surface);
  color: var(--mh-text);
  cursor: pointer;
}
.round.live {
  background: var(--mh-danger);
  border-color: var(--mh-danger);
  color: #fff;
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--mh-radius-sm);
  background: color-mix(in srgb, var(--mh-warning) 16%, transparent);
  font-size: 13px;
}
.confirm .pi {
  color: var(--mh-warning);
}
.confirm span {
  flex: 1 1 220px;
}
.now,
.message,
.hint {
  margin: 0;
  font-size: 13px;
}
.now {
  color: var(--mh-accent);
}
.message.done {
  color: var(--mh-success);
}
.message.error,
.message.stopped {
  color: var(--mh-danger);
}
.message.needs_help {
  color: var(--mh-warning);
}
.hint {
  color: var(--mh-muted);
  font-size: 12px;
}
.steps {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 300px;
  overflow-y: auto;
  font-size: 12.5px;
}
.steps li {
  display: flex;
  align-items: center;
  gap: 6px;
}
.steps .pi-check {
  color: var(--mh-success);
}
.steps .failed .pi {
  color: var(--mh-danger);
}
.steps .label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.steps .by {
  color: var(--mh-muted);
  font-size: 11.5px;
}
.warn {
  color: var(--mh-warning);
  margin: 0;
}
</style>
