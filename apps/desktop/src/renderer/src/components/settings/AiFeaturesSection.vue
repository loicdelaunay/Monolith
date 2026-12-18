<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Select from 'primevue/select';
import InputText from 'primevue/inputtext';
import InputNumber from 'primevue/inputnumber';
import Password from 'primevue/password';
import Slider from 'primevue/slider';
import ToggleSwitch from 'primevue/toggleswitch';
import RadioButton from 'primevue/radiobutton';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { effectiveDecisionSource, effectiveValidator, POCKET_TTS_VOICES, type DecisionGpu, type DecisionSource, type DecisionStatus, type Id, type Settings, type SpeechStatus, type VoiceStatus, type WhisperSize } from '@monolith/contracts';
import { api, errorMessage, host } from '../../api.ts';
import { store } from '../../stores/app.ts';
import TargetPicker from '../studio/TargetPicker.vue';
import LocalAiInstall from '../LocalAiInstall.vue';
import { speak, speechState, stopSpeaking, voices } from '../../lib/voice.ts';

/**
 * Réglages › Fonctions IA : une carte par fonction confiée à un modèle d'appoint (vision de secours,
 * validateur, nommage, modèle de décision, reconnaissance vocale, Contrôle rapide).
 */
const props = defineProps<{ draft: Settings }>();
const { t } = useI18n();
const toast = useToast();
const d = computed(() => props.draft);

// ---------- Cartes simples (connexion + modèle) ----------
function setTarget(section: 'vision' | 'naming' | 'quick', v: { providerId: Id | null; model: string | null }) {
  if (section === 'vision') Object.assign(d.value.studio, { visionProviderId: v.providerId, visionModel: v.model });
  else if (section === 'naming') Object.assign(d.value.chat, { namingProviderId: v.providerId, namingModel: v.model });
  else Object.assign(d.value.quickControl, { helperProviderId: v.providerId, helperModel: v.model });
}
const chatKinds = (kind: string) => kind !== 'acp';

// ---------- Validateur ----------
const validatorKind = computed({
  get: () => effectiveValidator(d.value.permissions),
  set: (v) => (d.value.permissions.validator = v),
});
const validatorProviders = computed(() => store.providers.filter((p) => p.enabled && p.kind !== 'acp').map((p) => ({ label: p.name, value: p.id })));
const validatorModels = computed(() => (store.providers.find((p) => p.id === d.value.permissions.validatorProviderId)?.models ?? []).filter((m) => m.enabled).map((m) => ({ label: m.alias ?? m.label ?? m.id, value: m.id })));
function setValidatorProvider(id: number | null) {
  d.value.permissions.validatorProviderId = id;
  d.value.permissions.validatorModel = id === null ? null : (validatorModels.value[0]?.value ?? null);
}

// ---------- Modèle de décision ----------
const status = ref<DecisionStatus | null>(null);
const gpu = ref<DecisionGpu | null>(null);
const testing = ref(false);
const keyInput = ref('');
const sources: DecisionSource[] = ['conversation', 'provider', 'baseten', 'local'];
const source = computed({
  get: () => effectiveDecisionSource(d.value),
  set: (v: DecisionSource) => {
    d.value.decision.source = v;
    // « Modèle de la conversation » : plus de connexion dédiée (sinon elle resterait utilisée).
    if (v !== 'provider') Object.assign(d.value.chat, { smartReasoningProviderId: null, smartReasoningModel: null });
  },
});
/** Réglages de la décision modifiés et pas encore enregistrés : l'essai porterait sur les anciens. */
const decisionDirty = computed(() => {
  const saved = store.settings;
  if (!saved) return false;
  const pick = (s: Settings) => JSON.stringify([s.decision, s.chat.smartReasoningProviderId, s.chat.smartReasoningModel]);
  return pick(saved) !== pick(d.value);
});
async function refresh() {
  status.value = await api.call('decision.status').catch(() => null);
}
async function test() {
  testing.value = true;
  try {
    status.value = await api.call('decision.test');
  } finally {
    testing.value = false;
  }
}
async function saveKey(remove = false) {
  try {
    status.value = await api.call('decision.setKey', { key: remove ? null : keyInput.value });
    keyInput.value = '';
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 5000 });
  }
}
async function detectGpu() {
  gpu.value = await api.call('decision.gpu');
}
/** Ollama (v0.35 et suivantes) expose /v1/systemone au même format que Baseten. */
const OLLAMA_URL = 'http://127.0.0.1:11434';
/** Vérifiés avec Ollama 0.40 : tev1 sur le CPU ; nemotron (8,9 Go) trop lent sans carte graphique. d3.1-nano exige MLX (absent sous Windows). */
const ollamaModels = ['tev1:0.8b', 'tev1:4b', 'nemotron-3.5-decision'];
function useOllama(model?: string) {
  d.value.decision.localUrl = OLLAMA_URL;
  d.value.decision.localModel = model ?? (d.value.decision.localModel || ollamaModels[0]!);
}
async function exportScript() {
  const s = await api.call('decision.serverScript');
  const path = await host.saveTextFile(s.fileName, s.content, [{ name: 'Python', extensions: ['py'] }]);
  if (path) toast.add({ severity: 'success', summary: t('aiFeatures.decision.scriptExported'), detail: path, life: 5000 });
}
const checkText = computed(() => {
  const c = status.value?.check;
  if (!status.value?.dedicated) return null;
  if (!c) return t('aiFeatures.notTested');
  return c.ok ? t('aiFeatures.ok', { ms: c.latencyMs ?? '?' }) : t('aiFeatures.failed', { error: c.error ?? '?' });
});

// ---------- Reconnaissance vocale ----------
const voiceStatus = ref<VoiceStatus | null>(null);
const sizes: WhisperSize[] = ['tiny', 'base', 'small'];
const languages = ['auto', 'fr', 'en', 'es', 'de', 'it', 'pt', 'nl'];
const apiProviders = computed(() => store.providers.filter((p) => p.enabled && (p.kind === 'openai-compatible' || p.kind === 'deepseek')).map((p) => ({ label: p.name, value: p.id })));
const systemVoices = ref<{ label: string; value: string }[]>([]);
async function refreshVoice() {
  voiceStatus.value = await api.call('voice.status').catch(() => null);
}

// ---------- Synthèse vocale ----------
const speechStatus = ref<SpeechStatus | null>(null);
const speechEngines = ['system', 'local', 'api'] as const;
const pocketVoices = POCKET_TTS_VOICES.map((v) => ({ value: v, label: t(`aiFeatures.speech.voices.${v}`) }));
async function refreshSpeech() {
  speechStatus.value = await api.call('speech.status').catch(() => null);
}
/** Moteur modifié et pas encore enregistré : l'essai porterait sur l'ancien. */
const speechDirty = computed(() => {
  const saved = store.settings;
  return !!saved && d.value.speech.engine !== 'system' && JSON.stringify(saved.speech) !== JSON.stringify(d.value.speech);
});
const trying = computed(() => speechState.id === 'settings-sample');
function trySpeech(lang?: 'fr' | 'en') {
  if (trying.value) return stopSpeaking();
  const text = lang === 'en' ? t('aiFeatures.speech.sampleEn') : t('aiFeatures.speech.sample');
  void speak(text, {
    id: 'settings-sample',
    engine: d.value.speech.engine,
    voiceName: d.value.voice.voiceName,
    rate: d.value.voice.rate,
    lang: lang ?? (d.value.voice.language === 'auto' ? undefined : d.value.voice.language),
    onError: (message) => toast.add({ severity: 'warn', summary: t('aiFeatures.speech.failed'), detail: message, life: 7000 }),
  });
}

// ---------- Contrôle rapide ----------
const windows = computed(() => (store.renderer?.platform ?? navigator.platform).toLowerCase().startsWith('win'));

const offs: (() => void)[] = [];
onMounted(async () => {
  await Promise.all([refresh(), refreshVoice(), refreshSpeech()]);
  systemVoices.value = [{ label: t('aiFeatures.voice.voiceDefault'), value: '' }, ...(await voices()).map((v) => ({ label: `${v.name} (${v.lang})`, value: v.name }))];
  offs.push(
    api.on('decision.changed', (s) => (status.value = s)),
    api.on('localai.changed', () => void Promise.all([refreshVoice(), refreshSpeech()])),
    api.on('settings.changed', () => void Promise.all([refresh(), refreshVoice(), refreshSpeech()])),
  );
});
onBeforeUnmount(() => offs.forEach((f) => f()));
const pct = (v: number) => Math.round(v * 100);
</script>

<template>
  <p class="mh-hint intro">{{ t('aiFeatures.intro') }}</p>
  <div class="cards">
    <!-- Modèle de décision -->
    <section class="card" aria-labelledby="ai-decision">
      <header>
        <i class="pi pi-sitemap" />
        <h3 id="ai-decision">{{ t('aiFeatures.decision.title') }}</h3>
        <Tag v-if="status?.dedicated" :severity="status.ready ? 'success' : status.check ? 'danger' : 'secondary'" :value="status.ready ? t('aiFeatures.quick.ready') : status.check ? t('aiFeatures.voice.notReady') : t('aiFeatures.notTested')" />
      </header>
      <p class="mh-hint">{{ t('aiFeatures.decision.hint') }}</p>
      <div class="radios" role="radiogroup" :aria-label="t('aiFeatures.decision.title')">
        <div v-for="s in sources" :key="s" class="radio">
          <RadioButton v-model="source" :input-id="`dec-${s}`" :value="s" />
          <label :for="`dec-${s}`">{{ t(`aiFeatures.decision.sources.${s}`) }}</label>
        </div>
      </div>
      <div v-if="source === 'provider'" class="sub">
        <TargetPicker :provider-id="d.chat.smartReasoningProviderId" :model="d.chat.smartReasoningModel" :filter="chatKinds" :empty-label="t('aiFeatures.decision.sources.conversation')" @change="(v) => Object.assign(d.chat, { smartReasoningProviderId: v.providerId, smartReasoningModel: v.model })" />
      </div>
      <div v-else-if="source === 'baseten'" class="sub">
        <div class="mh-field">
          <label for="dec-key">{{ t('aiFeatures.decision.key') }}</label>
          <div class="mh-row wrap">
            <Password input-id="dec-key" v-model="keyInput" :feedback="false" toggle-mask :placeholder="status?.keySaved ? t('aiFeatures.decision.keySaved', { hint: status.keyHint ?? '' }) : 'sk-…'" :input-props="{ autocomplete: 'new-password' }" />
            <Button :label="t('aiFeatures.decision.keySave')" size="small" :disabled="!keyInput.trim()" @click="saveKey()" />
            <Button v-if="status?.keySaved" :label="t('aiFeatures.decision.keyRemove')" size="small" severity="secondary" text @click="saveKey(true)" />
          </div>
          <p class="mh-hint">{{ t('aiFeatures.decision.keyHint') }}</p>
        </div>
        <div class="mh-field">
          <label for="dec-model">{{ t('aiFeatures.decision.model') }}</label>
          <InputText id="dec-model" v-model="d.decision.basetenModel" spellcheck="false" class="wide" />
        </div>
      </div>
      <div v-else-if="source === 'local'" class="sub">
        <h4>{{ t('aiFeatures.decision.ollamaTitle') }}</h4>
        <p class="mh-hint">{{ t('aiFeatures.decision.ollamaHint') }}</p>
        <div class="mh-row wrap">
          <Button v-for="m in ollamaModels" :key="m" :label="t(`aiFeatures.decision.ollamaModels.${m.replace(/[.:-]/g, '_')}`)" size="small" :severity="d.decision.localUrl === OLLAMA_URL && d.decision.localModel === m ? undefined : 'secondary'" :outlined="!(d.decision.localUrl === OLLAMA_URL && d.decision.localModel === m)" @click="useOllama(m)" />
        </div>
        <pre class="cmd">ollama pull {{ d.decision.localModel || ollamaModels[0] }}</pre>
        <div class="mh-row wrap">
          <div class="mh-field">
            <label for="dec-url">{{ t('aiFeatures.decision.localUrl') }}</label>
            <InputText id="dec-url" v-model="d.decision.localUrl" spellcheck="false" class="wide" />
          </div>
          <div class="mh-field">
            <label for="dec-local-model">{{ t('aiFeatures.decision.localModel') }}</label>
            <InputText id="dec-local-model" v-model="d.decision.localModel" spellcheck="false" :placeholder="t('aiFeatures.decision.localModelPlaceholder')" />
          </div>
        </div>
        <h4>{{ t('aiFeatures.decision.elephantTitle') }}</h4>
        <div class="mh-row wrap">
          <Button :label="t('aiFeatures.decision.gpu')" icon="pi pi-microchip" size="small" severity="secondary" outlined @click="detectGpu" />
          <Button :label="t('aiFeatures.decision.exportScript')" icon="pi pi-download" size="small" severity="secondary" outlined @click="exportScript" />
        </div>
        <p v-if="gpu" class="mh-hint" :class="{ warn: !gpu.enough }">{{ gpu.available ? t('aiFeatures.decision.gpuFound', { name: gpu.name ?? '?', memory: Math.round((gpu.memoryMb ?? 0) / 1024), detail: gpu.detail }) : t('aiFeatures.decision.gpuNone') }}</p>
        <p class="mh-hint">{{ t('aiFeatures.decision.localGuide') }}</p>
        <pre class="cmd">hf download baselabs/elephant-1 --local-dir elephant-1 &amp;&amp; bash elephant-1/setup.sh
python3 monolith-elephant-server.py --model ./elephant-1 --port 8765</pre>
        <p class="mh-hint">{{ t('aiFeatures.decision.localNote') }}</p>
      </div>
      <p v-else class="mh-hint">{{ t('aiFeatures.decision.noDedicated') }}</p>
      <div v-if="source !== 'conversation'" class="mh-row wrap test">
        <Button :label="testing ? t('aiFeatures.testing') : t('aiFeatures.test')" icon="pi pi-play" size="small" :loading="testing" :disabled="decisionDirty || !status?.dedicated" @click="test" />
        <span v-if="decisionDirty" class="mh-hint">{{ t('aiFeatures.saveFirst') }}</span>
        <span v-else-if="checkText" class="mh-hint" :class="{ ok: status?.check?.ok, warn: status?.check && !status.check.ok }">{{ checkText }}</span>
      </div>
      <p class="used"><strong>{{ t('aiFeatures.usedBy') }} :</strong> {{ t('aiFeatures.decision.usedBy') }}</p>
    </section>

    <!-- Reconnaissance vocale -->
    <section class="card" aria-labelledby="ai-voice">
      <header>
        <i class="pi pi-microphone" />
        <h3 id="ai-voice">{{ t('aiFeatures.voice.title') }}</h3>
        <Tag v-if="voiceStatus" :severity="voiceStatus.ready ? 'success' : 'secondary'" :value="voiceStatus.ready ? t('aiFeatures.voice.ready') : t('aiFeatures.voice.notReady')" />
      </header>
      <p class="mh-hint">{{ t('aiFeatures.voice.hint') }}</p>
      <div class="radios" role="radiogroup" :aria-label="t('aiFeatures.voice.title')">
        <div v-for="e in ['local', 'api'] as const" :key="e" class="radio">
          <RadioButton v-model="d.voice.engine" :input-id="`voice-${e}`" :value="e" />
          <label :for="`voice-${e}`">{{ t(`aiFeatures.voice.engines.${e}`) }}</label>
        </div>
      </div>
      <div v-if="d.voice.engine === 'local'" class="sub">
        <div class="mh-field">
          <label for="voice-size">{{ t('aiFeatures.voice.size') }}</label>
          <Select input-id="voice-size" v-model="d.voice.localModel" :options="sizes.map((s) => ({ value: s, label: t(`aiFeatures.voice.sizes.${s}`) }))" option-label="label" option-value="value" class="wide" />
        </div>
        <LocalAiInstall :key="d.voice.localModel" :component="`whisper-${d.voice.localModel}`" />
      </div>
      <div v-else class="sub mh-row wrap">
        <div class="mh-field">
          <label for="voice-prov">{{ t('aiFeatures.voice.provider') }}</label>
          <Select input-id="voice-prov" v-model="d.voice.apiProviderId" :options="apiProviders" option-label="label" option-value="value" class="wide" :aria-label="t('aiFeatures.voice.provider')" />
        </div>
        <div class="mh-field">
          <label for="voice-model">{{ t('aiFeatures.voice.apiModel') }}</label>
          <InputText id="voice-model" v-model="d.voice.apiModel" spellcheck="false" />
          <p class="mh-hint">{{ t('aiFeatures.voice.apiModelHint') }}</p>
        </div>
      </div>
      <div class="mh-field">
        <label for="voice-lang">{{ t('aiFeatures.voice.language') }}</label>
        <Select input-id="voice-lang" v-model="d.voice.language" :options="languages.map((l) => ({ value: l, label: t(`aiFeatures.voice.languages.${l}`) }))" option-label="label" option-value="value" class="wide" />
      </div>
      <h4>{{ t('aiFeatures.voice.conversation') }}</h4>
      <div class="mh-field">
        <label id="voice-silence">{{ t('aiFeatures.voice.silence', { value: (d.voice.silenceMs / 1000).toFixed(1) }) }}</label>
        <Slider v-model="d.voice.silenceMs" :min="500" :max="5000" :step="100" aria-labelledby="voice-silence" />
      </div>
      <div class="mh-switch-row">
        <label for="voice-read">{{ t('aiFeatures.voice.readAloud') }}</label>
        <ToggleSwitch input-id="voice-read" v-model="d.voice.readAloud" />
      </div>
      <p v-if="d.voice.readAloud" class="mh-hint">{{ t('aiFeatures.voice.readAloudHint') }}</p>
    </section>

    <!-- Synthèse vocale -->
    <section class="card" aria-labelledby="ai-speech">
      <header>
        <i class="pi pi-volume-up" />
        <h3 id="ai-speech">{{ t('aiFeatures.speech.title') }}</h3>
        <Tag v-if="speechStatus" :severity="speechStatus.ready ? 'success' : 'secondary'" :value="speechStatus.ready ? t('aiFeatures.voice.ready') : t('aiFeatures.voice.notReady')" />
      </header>
      <p class="mh-hint">{{ t('aiFeatures.speech.hint') }}</p>
      <div class="radios" role="radiogroup" :aria-label="t('aiFeatures.speech.title')">
        <div v-for="e in speechEngines" :key="e" class="radio">
          <RadioButton v-model="d.speech.engine" :input-id="`speech-${e}`" :value="e" />
          <label :for="`speech-${e}`">{{ t(`aiFeatures.speech.engines.${e}`) }}</label>
        </div>
      </div>
      <div v-if="d.speech.engine === 'system'" class="sub">
        <div class="mh-field">
          <label for="voice-name">{{ t('aiFeatures.voice.voiceName') }}</label>
          <Select input-id="voice-name" v-model="d.voice.voiceName" :options="systemVoices" option-label="label" option-value="value" filter class="wide" :aria-label="t('aiFeatures.voice.voiceName')" />
        </div>
        <p class="mh-hint">{{ t('aiFeatures.speech.systemHint') }}</p>
      </div>
      <div v-else-if="d.speech.engine === 'local'" class="sub">
        <p class="mh-hint">{{ t('aiFeatures.speech.localHint') }}</p>
        <div class="mh-row wrap">
          <div class="mh-field">
            <label for="speech-fr">{{ t('aiFeatures.speech.voiceFr') }}</label>
            <Select input-id="speech-fr" v-model="d.speech.localVoiceFr" :options="pocketVoices" option-label="label" option-value="value" class="wide" />
          </div>
          <div class="mh-field">
            <label for="speech-en">{{ t('aiFeatures.speech.voiceEn') }}</label>
            <Select input-id="speech-en" v-model="d.speech.localVoiceEn" :options="pocketVoices" option-label="label" option-value="value" class="wide" />
          </div>
        </div>
        <LocalAiInstall component="pocket-tts" />
        <p class="mh-hint">{{ t('aiFeatures.speech.localSize') }}</p>
        <p class="mh-hint">{{ t('aiFeatures.speech.credits') }}</p>
      </div>
      <div v-else class="sub">
        <div class="mh-row wrap">
          <div class="mh-field">
            <label for="speech-prov">{{ t('aiFeatures.voice.provider') }}</label>
            <Select input-id="speech-prov" v-model="d.speech.apiProviderId" :options="apiProviders" option-label="label" option-value="value" class="wide" :aria-label="t('aiFeatures.voice.provider')" />
          </div>
          <div class="mh-field">
            <label for="speech-model">{{ t('aiFeatures.speech.apiModel') }}</label>
            <InputText id="speech-model" v-model="d.speech.apiModel" spellcheck="false" />
          </div>
          <div class="mh-field">
            <label for="speech-voice">{{ t('aiFeatures.speech.apiVoice') }}</label>
            <InputText id="speech-voice" v-model="d.speech.apiVoice" spellcheck="false" :placeholder="t('aiFeatures.speech.apiVoicePlaceholder')" />
          </div>
        </div>
        <p class="mh-hint">{{ t('aiFeatures.speech.apiHint') }}</p>
      </div>
      <div class="mh-row wrap">
        <div class="mh-field grow">
          <label id="voice-rate">{{ t('aiFeatures.voice.rate', { value: d.voice.rate.toFixed(1) }) }}</label>
          <Slider v-model="d.voice.rate" :min="0.5" :max="2" :step="0.1" aria-labelledby="voice-rate" />
        </div>
        <Button :label="trying ? t('aiFeatures.speech.stop') : t('aiFeatures.speech.tryFr')" :icon="trying ? 'pi pi-stop' : 'pi pi-volume-up'" :loading="trying && speechState.loading" size="small" severity="secondary" outlined :disabled="speechDirty || (d.speech.engine !== 'system' && !speechStatus?.ready)" @click="trySpeech()" />
        <Button v-if="!trying" :label="t('aiFeatures.speech.tryEn')" icon="pi pi-volume-up" size="small" severity="secondary" text :disabled="speechDirty || (d.speech.engine !== 'system' && !speechStatus?.ready)" @click="trySpeech('en')" />
        <span v-if="speechDirty" class="mh-hint">{{ t('aiFeatures.saveFirst') }}</span>
      </div>
      <p class="used"><strong>{{ t('aiFeatures.usedBy') }} :</strong> {{ t('aiFeatures.speech.usedBy') }}</p>
    </section>

    <!-- Contrôle rapide -->
    <section class="card" aria-labelledby="ai-quick">
      <header>
        <i class="pi pi-bolt" />
        <h3 id="ai-quick">{{ t('aiFeatures.quick.title') }}</h3>
        <Tag :severity="windows && status?.ready ? 'success' : 'secondary'" :value="windows && status?.ready ? t('aiFeatures.quick.ready') : t('aiFeatures.voice.notReady')" />
      </header>
      <p class="mh-hint">{{ t('aiFeatures.quick.hint') }}</p>
      <p v-if="!windows" class="mh-hint warn">{{ t('aiFeatures.quick.notWindows') }}</p>
      <p v-else-if="!status?.ready" class="mh-hint warn">{{ t('aiFeatures.quick.noDecision') }}</p>
      <div class="mh-switch-row">
        <label for="quick-on">{{ t('aiFeatures.quick.enabled') }}</label>
        <ToggleSwitch input-id="quick-on" v-model="d.quickControl.enabled" />
      </div>
      <div class="mh-field">
        <span class="mh-label">{{ t('aiFeatures.quick.helper') }}</span>
        <TargetPicker :provider-id="d.quickControl.helperProviderId" :model="d.quickControl.helperModel" :filter="chatKinds" :empty-label="t('aiFeatures.quick.helperNone')" @change="(v) => setTarget('quick', v)" />
        <p class="mh-hint">{{ t('aiFeatures.quick.helperHint') }}</p>
      </div>
      <div class="mh-row wrap">
        <div class="mh-field grow">
          <label id="quick-conf">{{ t('aiFeatures.quick.confidence', { value: pct(d.quickControl.confidence) }) }}</label>
          <Slider v-model="d.quickControl.confidence" :min="0.3" :max="0.95" :step="0.05" aria-labelledby="quick-conf" />
        </div>
        <div class="mh-field grow">
          <label id="quick-delay">{{ t('aiFeatures.quick.confirm', { value: d.quickControl.confirmDelaySec }) }}</label>
          <Slider v-model="d.quickControl.confirmDelaySec" :min="0" :max="15" :step="1" aria-labelledby="quick-delay" />
        </div>
        <div class="mh-field">
          <label for="quick-steps">{{ t('aiFeatures.quick.maxSteps') }}</label>
          <InputNumber input-id="quick-steps" v-model="d.quickControl.maxSteps" :min="5" :max="200" show-buttons :allow-empty="false" />
        </div>
      </div>
      <p class="mh-hint">{{ t('aiFeatures.quick.confirmHint') }}</p>
    </section>

    <!-- Validateur du mode Automatique -->
    <section class="card" aria-labelledby="ai-validator">
      <header>
        <i class="pi pi-shield" />
        <h3 id="ai-validator">{{ t('aiFeatures.validator.title') }}</h3>
      </header>
      <p class="mh-hint">{{ t('aiFeatures.validator.hint') }}</p>
      <p class="mh-hint">{{ t('aiFeatures.validator.policy', { policy: t(`permissionsSettings.policies.${d.permissions.policy}`) }) }}</p>
      <div class="radios" role="radiogroup" :aria-label="t('aiFeatures.validator.title')">
        <div v-for="k in ['none', 'lancet', 'model', 'decision'] as const" :key="k" class="radio">
          <RadioButton v-model="validatorKind" :input-id="`val-${k}`" :value="k" />
          <label :for="`val-${k}`">{{ k === 'decision' ? t('aiFeatures.validator.decision') : t(`permissionsSettings.validatorKinds.${k}`) }}</label>
        </div>
      </div>
      <div v-if="validatorKind === 'lancet'" class="sub">
        <p class="mh-hint">{{ t('permissionsSettings.lancetHint') }}</p>
        <LocalAiInstall component="lancet" />
      </div>
      <div v-else-if="validatorKind === 'model'" class="sub mh-row wrap">
        <div class="mh-field">
          <label for="val-prov">{{ t('permissionsSettings.validatorProvider') }}</label>
          <Select input-id="val-prov" :model-value="d.permissions.validatorProviderId" :options="validatorProviders" option-label="label" option-value="value" :placeholder="t('firstUse.chooseProvider')" class="wide" @update:model-value="setValidatorProvider" />
        </div>
        <div v-if="d.permissions.validatorProviderId !== null" class="mh-field">
          <label for="val-model">{{ t('permissionsSettings.validatorModel') }}</label>
          <Select input-id="val-model" v-model="d.permissions.validatorModel" :options="validatorModels" option-label="label" option-value="value" class="wide" />
        </div>
      </div>
      <div v-else-if="validatorKind === 'decision'" class="sub mh-field">
        <label id="val-threshold">{{ t('aiFeatures.validator.threshold', { value: pct(d.decision.riskThreshold) }) }}</label>
        <Slider v-model="d.decision.riskThreshold" :min="0.05" :max="0.95" :step="0.05" aria-labelledby="val-threshold" />
        <p class="mh-hint">{{ t('aiFeatures.validator.thresholdHint') }}</p>
      </div>
    </section>

    <!-- Nommage automatique -->
    <section class="card" aria-labelledby="ai-naming">
      <header>
        <i class="pi pi-tag" />
        <h3 id="ai-naming">{{ t('aiFeatures.naming.title') }}</h3>
      </header>
      <p class="mh-hint">{{ t('aiFeatures.naming.hint') }}</p>
      <div class="mh-switch-row">
        <label for="naming-on">{{ t('settings.chat.autoNaming') }}</label>
        <ToggleSwitch input-id="naming-on" v-model="d.chat.autoNaming" />
      </div>
      <div v-if="d.chat.autoNaming" class="mh-field">
        <span class="mh-label">{{ t('settings.chat.namingModel') }}</span>
        <TargetPicker :provider-id="d.chat.namingProviderId" :model="d.chat.namingModel" :filter="chatKinds" :empty-label="t('settings.chat.namingSame')" @change="(v) => setTarget('naming', v)" />
      </div>
    </section>

    <!-- Vision de secours -->
    <section class="card" aria-labelledby="ai-vision">
      <header>
        <i class="pi pi-eye" />
        <h3 id="ai-vision">{{ t('aiFeatures.vision.title') }}</h3>
      </header>
      <p class="mh-hint">{{ t('aiFeatures.vision.hint') }}</p>
      <div class="mh-switch-row">
        <label for="vis-auto">{{ t('skills.config.visionAuto') }}</label>
        <ToggleSwitch input-id="vis-auto" v-model="d.studio.visionFallback" />
      </div>
      <div class="mh-field">
        <span class="mh-label">{{ t('skills.config.visionModel') }}</span>
        <TargetPicker :provider-id="d.studio.visionProviderId" :model="d.studio.visionModel" :empty-label="t('skills.config.visionModelNone')" @change="(v) => setTarget('vision', v)" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.intro {
  margin-top: -4px;
}
.cards {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.card {
  padding: 14px 16px;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  background: var(--mh-surface);
}
.card header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 4px;
}
.card header .pi {
  color: var(--mh-accent);
  font-size: 16px;
}
.card h3 {
  flex: 1;
  margin: 0;
  font-size: 15px;
}
.card h4 {
  margin: 14px 0 4px;
  font-size: 12.5px;
  color: var(--mh-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.radios {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin: 8px 0;
}
.radio {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sub {
  margin: 6px 0 4px 2px;
  padding-left: 12px;
  border-left: 2px solid color-mix(in srgb, var(--mh-accent) 40%, var(--mh-border));
}
.wide {
  min-width: 240px;
}
.grow {
  flex: 1 1 200px;
}
.cmd {
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: var(--mh-radius-sm);
  background: var(--mh-code-bg);
  border: 1px solid var(--mh-border);
  font-family: var(--mh-font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  user-select: all;
}
.test {
  align-items: center;
  margin-top: 8px;
}
.ok {
  color: var(--mh-success);
}
.warn {
  color: var(--mh-warning);
}
.used {
  margin: 10px 0 0;
  font-size: 12.5px;
  color: var(--mh-muted);
}
</style>
