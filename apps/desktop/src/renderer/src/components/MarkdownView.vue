<script setup lang="ts">
import { fileMenu } from '../lib/file-menu.ts';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Id } from '@monolith/contracts';
import { api, host } from '../api.ts';
import { highlightVersion, renderBlock, splitBlocks } from '../lib/markdown.ts';
import { vBlockHtml } from '../lib/block-html.ts';
import { decorateFileBadges, reloadWidget, renderMermaid, renderWidgets } from '../lib/rich-render.ts';
import { store } from '../stores/app.ts';
import { uiState } from '../ui-state.ts';

/** interactive : blocs `widget` exécutés (réponses du modèle uniquement, jamais un fichier prévisualisé). */
const props = defineProps<{ text: string; conversationId?: Id; interactive?: boolean; streaming?: boolean }>();
const root = ref<HTMLElement | null>(null);

/**
 * Un élément par bloc : pendant le streaming, seul le dernier bloc change de HTML ;
 * les blocs terminés ne sont pas retouchés (sélection et position conservées).
 */
/**
 * Texte rendu : celui du message. Pendant l'écriture d'un très long bloc (code de plusieurs centaines
 * de lignes), le bloc entier est réinséré à chaque mise à jour : il n'est alors repris que quelques
 * fois par seconde, à une cadence proportionnelle à sa taille, pour que l'interface reste réactive.
 */
const shownText = shallowRef(props.text);
let tailLength = 0;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [props.text, props.streaming] as const,
  ([text, streaming]) => {
    const wait = streaming && tailLength > 4000 ? Math.min(500, Math.round(tailLength / 100)) : 0;
    if (!wait) {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = null;
      shownText.value = text;
    } else if (!syncTimer) {
      syncTimer = setTimeout(() => {
        syncTimer = null;
        shownText.value = props.text;
      }, wait);
    }
  },
);
onBeforeUnmount(() => {
  if (syncTimer) clearTimeout(syncTimer);
});

let rendered: string[] = [];
const blocks = computed(() => {
  void highlightVersion.value;
  const raw = splitBlocks(shownText.value);
  tailLength = raw.at(-1)?.length ?? 0;
  // Dernier bloc d'une réponse en cours : recalculé à chaque fragment, jamais gardé en mémoire.
  const next = raw.map((block, i) => renderBlock(block, !!props.streaming && i === raw.length - 1));
  // Rien n'a changé (coloration arrivée pour un autre message) : même liste, aucun rendu ni enrichissement relancé.
  if (next.length === rendered.length && next.every((html, i) => html === rendered[i])) return rendered;
  return (rendered = next);
});

// Enrichissements après rendu : diagrammes (différés pendant le streaming) et badges de fichiers.
let timer: ReturnType<typeof setTimeout> | null = null;
function enhance() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    if (!root.value) return;
    void renderMermaid(root.value);
    if (props.conversationId !== undefined) void decorateFileBadges(root.value, props.conversationId);
  }, 350);
}
/** Sans délai : un bloc terminé devient utilisable même si la réponse continue de s'écrire. */
function activateWidgets() {
  if (!props.interactive || !root.value) return;
  renderWidgets(root.value);
  syncLiveCode();
}

/**
 * Code d'un bloc en cours d'écriture, remplacé à chaque fragment reçu : suit la fin du code, sauf si
 * l'utilisateur est remonté le lire (sa position est alors rétablie).
 */
let liveTop: number | null = null;
function onLiveScroll(e: Event) {
  const el = e.target as HTMLElement;
  if (el.matches?.('.mh-widget.pending pre')) liveTop = el.scrollHeight - el.scrollTop - el.clientHeight <= 24 ? null : el.scrollTop;
}
function syncLiveCode() {
  root.value?.querySelector('[data-widget-live]')?.setAttribute('aria-expanded', String(uiState.liveCode));
  const pre = root.value?.querySelector<HTMLElement>('.mh-widget.pending pre');
  if (pre) pre.scrollTop = liveTop ?? pre.scrollHeight;
}
watch(
  () => uiState.liveCode,
  () => {
    liveTop = null;
    void nextTick(syncLiveCode);
  },
);
onMounted(() => {
  activateWidgets();
  enhance();
});
watch(blocks, () =>
  void nextTick(() => {
    activateWidgets();
    enhance();
  }),
);

/** Diagramme agrandi dans la visionneuse (bouton loupe ou double-clic sur le diagramme). */
function openDiagram(from: HTMLElement) {
  const svg = from.closest('.mh-mermaid')?.querySelector('.mh-mermaid-svg svg');
  if (svg) uiState.diagram = svg.outerHTML;
}
function onDblClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.closest('.mh-mermaid-svg') && !target.closest('button')) openDiagram(target);
}

function togglePreview(button: HTMLElement) {
  const block = button.closest<HTMLElement>('.mh-code');
  if (!block) return;
  const existing = block.querySelector('.mh-html-preview');
  if (existing) {
    existing.remove();
    return;
  }
  const code = block.querySelector('pre')?.innerText ?? '';
  const holder = document.createElement('div');
  holder.className = 'mh-html-preview';
  if (button.dataset.preview === 'svg') {
    const img = document.createElement('img');
    img.alt = 'SVG';
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(code)))}`;
    holder.append(img);
  } else {
    // Isolation complète : sandbox vide (aucun script, formulaire, navigation ni accès à l'application).
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = 'Aperçu HTML';
    frame.srcdoc = code;
    holder.append(frame);
  }
  block.append(holder);
}

/** Clic droit sur un fichier cité : menu des actions sur le fichier (aperçu, ouvrir, dossier, copier). */
function onContextMenu(e: MouseEvent | KeyboardEvent) {
  const badge = (e.target as HTMLElement).closest<HTMLElement>('.mh-file-badge');
  if (!badge?.dataset.file || props.conversationId === undefined) return;
  e.preventDefault();
  const event = e instanceof MouseEvent ? e : new MouseEvent('contextmenu', { clientX: badge.getBoundingClientRect().left, clientY: badge.getBoundingClientRect().bottom });
  fileMenu.show(event, { conversationId: props.conversationId, path: badge.dataset.file, type: badge.dataset.type === 'directory' ? 'directory' : 'file', line: badge.dataset.line ? Number(badge.dataset.line) : null });
}

async function onClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const copy = target.closest<HTMLElement>('[data-copy]');
  if (copy) {
    const code = copy.closest('.mh-code')?.querySelector('pre')?.innerText ?? '';
    await navigator.clipboard.writeText(code);
    const icon = copy.querySelector('i');
    if (icon) {
      icon.className = 'pi pi-check';
      setTimeout(() => (icon.className = 'pi pi-copy'), 1200);
    }
    return;
  }
  const preview = target.closest<HTMLElement>('[data-preview]');
  if (preview) {
    togglePreview(preview);
    return;
  }
  const zoom = target.closest<HTMLElement>('[data-mermaid-zoom]');
  if (zoom) {
    openDiagram(zoom);
    return;
  }
  const toggle = target.closest<HTMLElement>('[data-mermaid-toggle]');
  if (toggle) {
    toggle.closest('.mh-mermaid')?.classList.toggle('show-code');
    return;
  }
  if (target.closest('[data-widget-live]')) {
    uiState.liveCode = !uiState.liveCode;
    return;
  }
  const reload = target.closest<HTMLElement>('[data-widget-reload]');
  if (reload) {
    reloadWidget(reload);
    return;
  }
  const widgetCode = target.closest<HTMLElement>('[data-widget-toggle]');
  if (widgetCode) {
    widgetCode.closest('.mh-widget')?.classList.toggle('show-code');
    return;
  }
  const badge = target.closest<HTMLElement>('.mh-file-badge');
  if (badge?.dataset.file && badge.dataset.type === 'directory') {
    await host.showItemInFolder(badge.dataset.file);
    return;
  }
  if (badge?.dataset.file && props.conversationId !== undefined) {
    uiState.preview = { conversationId: props.conversationId, path: badge.dataset.file, line: badge.dataset.line ? Number(badge.dataset.line) : null, endLine: badge.dataset.endLine ? Number(badge.dataset.endLine) : null };
    await api.call('settings.update', { layout: { panelOpen: true, panelTab: 'preview' } });
    return;
  }
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (link) {
    e.preventDefault();
    const href = link.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) await host.openExternal(href);
  }
}
</script>

<template>
  <div ref="root" class="mh-md" :class="{ 'mh-code-lines': store.settings?.chat.codeLineNumbers, streaming, 'widget-live': uiState.liveCode }" @scroll.capture="onLiveScroll" @click="onClick" @contextmenu="onContextMenu" @keydown.shift.f10="onContextMenu" @dblclick="onDblClick">
    <div v-for="(html, i) in blocks" :key="i" v-block-html="html" class="mh-md-block" />
  </div>
</template>

<style scoped>
.mh-md-block {
  display: contents;
}
</style>
