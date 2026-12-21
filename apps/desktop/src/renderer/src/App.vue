<script setup lang="ts">
import FileContextMenu from './components/FileContextMenu.vue';
import DiagramViewer from './components/DiagramViewer.vue';
import SubagentGraph from './components/swarm/SubagentGraph.vue';
import ServerNotices from './components/collab/ServerNotices.vue';
import FirstUseDialog from './components/FirstUseDialog.vue';
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Toast from 'primevue/toast';
import ConfirmDialog from 'primevue/confirmdialog';
import ProgressSpinner from 'primevue/progressspinner';
import Button from 'primevue/button';
import { useToast } from 'primevue/usetoast';
import { comboFromEvent, nextMode, nextReasoning, resolveLocale, selectableLevels, shortcutPatch, type Settings } from '@monolith/contracts';
import { api, host, errorMessage } from './api.ts';
import { activeConversation, initStore, store } from './stores/app.ts';
import { applyAppearance } from './theme/themes.ts';
import { setCodeTheme, setRenderOptions } from './lib/markdown.ts';
import WorkPanel from './components/panel/WorkPanel.vue';
import { brand } from './lib/brand.ts';
import StudioDialog from './components/studio/StudioDialog.vue';
import { uiState, type SettingsSectionId } from './ui-state.ts';
import TitleBar from './components/TitleBar.vue';
import Sidebar from './components/Sidebar.vue';
import ChatView from './components/ChatView.vue';
import QuickControlBar from './components/QuickControlBar.vue';
import SettingsDialog from './components/settings/SettingsDialog.vue';
import ChangelogDialog from './components/ChangelogDialog.vue';
import ProjectDialog from './components/ProjectDialog.vue';
import PermissionDialog from './components/tools/PermissionDialog.vue';
import LoopDialog from './components/tools/LoopDialog.vue';

const { locale, t } = useI18n();
const prefersDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches);
const media = window.matchMedia('(prefers-color-scheme: dark)');
const onMedia = (e: MediaQueryListEvent) => (prefersDark.value = e.matches);

/** Apparence affichée : brouillon des réglages pendant l'aperçu, sinon réglages enregistrés. */
const appearance = computed<Settings['appearance'] | null>(() => uiState.appearancePreview ?? store.settings?.appearance ?? null);

watch(
  [appearance, prefersDark],
  ([a, dark]) => {
    if (!a) return;
    const applied = applyAppearance(a, dark);
    setCodeTheme(applied.dark);
    host.setZoom(a.zoom);
    void host.setTitleBarColors({ background: applied.tokens.sidebar, symbols: applied.tokens.text });
  },
  { deep: true },
);

watch(
  () => store.settings?.general.language,
  (lang) => {
    if (!lang) return;
    locale.value = resolveLocale(lang, store.renderer?.locale ?? navigator.language);
    document.documentElement.lang = locale.value;
  },
);

const customTitleBar = computed(() => store.renderer?.customTitleBar ?? false);
/** Fenêtre d'un outil dédié (?tool=…) : l'outil seul, sans barre latérale ni conversation. */
const toolWindow = (() => {
  const tool = new URLSearchParams(location.search).get('tool');
  return tool && ['text', 'images', 'assets', 'benchmark', 'detect', 'dashboard'].includes(tool) ? (tool as typeof uiState.studio.tab) : null;
})();
if (toolWindow) uiState.studio.tab = toolWindow;
watch(
  () => [toolWindow, locale.value] as const,
  () => toolWindow && (document.title = `${t(`studio.tabs.${toolWindow}`)} — Monolith Harness`),
  { immediate: true },
);
watch(() => brand.value.name, (name) => (document.title = name), { immediate: true });
/** Barre flottante du Contrôle rapide (?quick=1). */
const quickWindow = new URLSearchParams(location.search).get('quick') === '1';
/** Fenêtre de la vue des sous-agents d'une conversation (?swarm=…) : le graphe seul. */
const swarmWindow = (() => {
  const id = Number(new URLSearchParams(location.search).get('swarm'));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
})();
watch(
  () => [swarmWindow, store.conversations.get(swarmWindow ?? -1)?.title, locale.value, brand.value.name] as const,
  ([id, title]) => id !== null && (document.title = `${t('swarm.title')}${title ? ` — ${title}` : ''}`),
  { immediate: true },
);

// ---------- Moteur arrêté trop souvent : relance à la demande ----------
const restarting = ref(false);
const restartFailed = ref(false);
async function restartEngine(restoreBackup = false) {
  restarting.value = true;
  restartFailed.value = false;
  const ok = await host.restartEngine(restoreBackup).catch(() => false);
  restarting.value = false;
  restartFailed.value = !ok;
}
const layout = computed(() => store.settings?.layout);
watch(() => store.settings?.render, (r) => r && setRenderOptions({ ...r }), { deep: true, immediate: true });

function toggleSidebar() {
  void api.call('settings.update', { layout: { sidebarCollapsed: !store.settings?.layout.sidebarCollapsed } });
}

// Raccourcis : Ctrl+B (barre latérale), Ctrl+J (panneau), intégrés (mode, réflexion) et personnalisés (fournisseur, modèle, mode, réflexion).
function onKey(e: KeyboardEvent) {
  const s = store.settings;
  if (!s || uiState.settingsOpen) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  if (combo === 'Ctrl+B') {
    e.preventDefault();
    toggleSidebar();
    return;
  }
  if (combo === 'Ctrl+J') {
    e.preventDefault();
    void api.call('settings.update', { layout: { panelOpen: !s.layout.panelOpen } });
    return;
  }
  const c = activeConversation.value;
  if (!c) return;
  const apply = (patch: Record<string, unknown>, label: string) => {
    e.preventDefault();
    api
      .call('conversations.update', { id: c.id, patch })
      .then(() => toast.add({ severity: 'info', summary: t('settings.shortcutsSettings.applied', { label }), life: 1800 }))
      .catch((err) => toast.add({ severity: 'error', summary: errorMessage(err), life: 5000 }));
  };
  if (s.shortcuts.builtin && combo === 'Ctrl+Shift+M') {
    const next = nextMode(c.mode, c.agentMode);
    apply(next, next.mode === 'chat' ? t('modes.chat') : t(`modes.${next.agentMode}`));
    return;
  }
  if (s.shortcuts.builtin && combo === 'Ctrl+Shift+R') {
    const p = store.providers.find((x) => x.id === (c.providerId ?? s.chat.defaultProviderId));
    const m = p?.models.find((x) => x.id === (c.providerId !== null ? c.model : s.chat.defaultModel));
    const levels = m ? selectableLevels(m.capabilities).filter((l) => l !== 'auto') : [];
    const level = nextReasoning(c.reasoningLevel, levels);
    apply({ reasoningLevel: level }, t(`reasoningLevels.${level}`));
    return;
  }
  const item = s.shortcuts.items.find((i) => i.keys === combo);
  if (item) apply(shortcutPatch(item), item.label || item.keys);
}

// Erreurs signalées par le moteur hors d'un appel (ex. élément de file non envoyé).
const toast = useToast();
watch(
  () => store.engineErrors.length,
  () => {
    for (const e of store.engineErrors.splice(0)) toast.add({ severity: 'error', summary: t(`errors.${e.code}`), detail: e.message, life: 8000 });
  },
);

function openSettings(section?: SettingsSectionId) {
  uiState.settingsSection = section ?? uiState.settingsSection;
  uiState.settingsOpen = true;
}
provide('openSettings', openSettings);

onMounted(async () => {
  media.addEventListener('change', onMedia);
  window.addEventListener('keydown', onKey);
  try {
    await initStore();
  } catch (error) {
    store.fatal = errorMessage(error);
  }
});
onBeforeUnmount(() => {
  media.removeEventListener('change', onMedia);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div class="mh-app" :class="{ 'custom-titlebar': customTitleBar }">
    <div v-if="appearance && appearance.backgroundAnimation !== 'none'" class="mh-bg-anim" :class="`anim-${appearance.backgroundAnimation}`" aria-hidden="true">
      <span v-for="i in appearance.backgroundAnimation === 'particles' ? 18 : 0" :key="i" class="dot" :style="{ left: `${(i * 53) % 100}%`, animationDelay: `${-(i * 1.7) % 14}s`, animationDuration: `${12 + (i % 5) * 3}s` }" />
    </div>
    <TitleBar v-if="customTitleBar" @open-settings="openSettings()" />
    <div v-if="!store.ready" class="mh-boot" role="status" aria-live="polite">
      <template v-if="store.fatal">
        <i class="pi pi-exclamation-triangle" />
        <strong>{{ t('app.fatalTitle') }}</strong>
        <span class="mh-muted">{{ store.fatal }}</span>
      </template>
      <template v-else>
        <ProgressSpinner style="width: 28px; height: 28px" stroke-width="5" />
        <span class="mh-muted">{{ t('app.loading') }}</span>
      </template>
    </div>
    <div v-else-if="toolWindow" class="mh-tool-window">
      <StudioDialog />
    </div>
    <div v-else-if="quickWindow" class="mh-tool-window">
      <QuickControlBar />
    </div>
    <div v-else-if="swarmWindow !== null" class="mh-tool-window">
      <SubagentGraph :root-id="swarmWindow" mode="window" />
    </div>
    <div v-else class="mh-main">
      <button v-if="!customTitleBar" type="button" class="mh-burger-floating" :aria-label="layout?.sidebarCollapsed ? t('titlebar.showSidebar') : t('titlebar.hideSidebar')" :aria-expanded="!layout?.sidebarCollapsed" @click="toggleSidebar"><i class="pi pi-bars" /></button>
      <Sidebar v-show="!layout?.sidebarCollapsed" @open-settings="openSettings" />
      <ChatView v-show="!(layout?.panelOpen && layout.panelMaximized)" @open-settings="openSettings" />
      <WorkPanel v-if="layout?.panelOpen" />
    </div>
    <SettingsDialog v-if="store.ready" />
    <ChangelogDialog v-if="store.ready" />
    <ProjectDialog v-if="store.ready" />
    <PermissionDialog v-if="store.ready" />
    <LoopDialog v-if="store.ready" />
    <Toast position="bottom-right" />
    <ServerNotices v-if="store.ready && !toolWindow && !quickWindow && swarmWindow === null" />
    <ConfirmDialog />
    <FirstUseDialog />
    <FileContextMenu />
    <DiagramViewer />
    <SubagentGraph v-if="store.ready && swarmWindow === null && uiState.subagentGraph !== null" :root-id="uiState.subagentGraph" mode="dialog" />
    <div v-if="store.engineProblem" class="mh-engine-failed" role="alertdialog" aria-modal="true" aria-labelledby="engine-failed-title" aria-describedby="engine-failed-body">
      <div class="box">
        <i class="pi pi-exclamation-triangle" />
        <strong id="engine-failed-title">{{ t(`app.engineProblem.${store.engineProblem.kind}.title`) }}</strong>
        <p id="engine-failed-body">{{ t(`app.engineProblem.${store.engineProblem.kind}.body`, { code: store.engineProblem.code ?? '?' }) }}</p>
        <p v-if="store.engineProblem.message" class="mh-hint">{{ store.engineProblem.message }}</p>
        <template v-if="store.engineProblem.backup">
          <p>{{ t('app.engineProblem.backup', { date: new Date(store.engineProblem.backup.createdAt).toLocaleString() }) }}</p>
          <Button :label="t('app.engineProblem.restore')" icon="pi pi-history" :loading="restarting" autofocus @click="restartEngine(true)" />
          <Button :label="t('app.engineRestart')" icon="pi pi-refresh" severity="secondary" outlined :disabled="restarting" @click="restartEngine()" />
        </template>
        <Button v-else :label="t('app.engineRestart')" icon="pi pi-refresh" :loading="restarting" autofocus @click="restartEngine()" />
        <p v-if="restartFailed && !store.engineProblem.backup" class="mh-hint" role="alert">{{ t('app.engineRestartFailed') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mh-tool-window {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.mh-burger-floating {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 5;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: var(--mh-radius-sm);
  background: transparent;
  color: var(--mh-muted);
  cursor: pointer;
}
.mh-burger-floating:hover {
  background: var(--mh-hover);
  color: var(--mh-text);
}
.mh-app {
  position: relative;
  isolation: isolate;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--mh-bg);
}
.mh-main {
  flex: 1;
  min-height: 0;
  display: flex;
}
.mh-engine-failed {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: color-mix(in srgb, var(--mh-bg) 70%, transparent);
  backdrop-filter: blur(2px);
}
.mh-engine-failed .box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 460px;
  padding: 24px;
  border: 1px solid var(--mh-border);
  border-radius: 14px;
  background: var(--mh-surface);
  box-shadow: 0 12px 40px rgb(0 0 0 / 25%);
  text-align: center;
}
.mh-engine-failed .box > .pi {
  font-size: 28px;
  color: var(--mh-danger);
}
.mh-engine-failed p {
  margin: 0;
}
.mh-boot {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  text-align: center;
}
.mh-boot .pi {
  font-size: 28px;
  color: var(--mh-danger);
}
.mh-bg-anim {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}
.anim-gradient {
  background: linear-gradient(120deg, color-mix(in srgb, var(--mh-accent) 10%, var(--mh-bg)), var(--mh-bg), color-mix(in srgb, var(--mh-accent) 6%, var(--mh-bg)));
  background-size: 300% 300%;
  animation: mh-gradient 30s ease-in-out infinite;
}
.anim-aurora::before,
.anim-aurora::after {
  content: '';
  position: absolute;
  width: 60vmax;
  height: 60vmax;
  border-radius: 50%;
  filter: blur(80px);
  opacity: 0.14;
  background: var(--mh-accent);
  animation: mh-drift 40s ease-in-out infinite alternate;
}
.anim-aurora::after {
  background: #2fb3a0;
  right: -20vmax;
  bottom: -20vmax;
  animation-duration: 55s;
}
.dot {
  position: absolute;
  bottom: -10px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--mh-accent) 50%, transparent);
  animation: mh-rise linear infinite;
}
@keyframes mh-gradient {
  0%,
  100% {
    background-position: 0% 50%;
  }
  50% {
    background-position: 100% 50%;
  }
}
@keyframes mh-drift {
  from {
    transform: translate(-10vmax, -10vmax);
  }
  to {
    transform: translate(30vmax, 20vmax);
  }
}
@keyframes mh-rise {
  from {
    transform: translateY(0);
    opacity: 0;
  }
  10% {
    opacity: 0.8;
  }
  to {
    transform: translateY(-105vh);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mh-bg-anim {
    display: none;
  }
}
</style>
