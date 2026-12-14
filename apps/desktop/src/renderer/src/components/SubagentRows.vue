<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Conversation } from '@monolith/contracts';
import { attentionOf, openConversation, store, subagentsOf } from '../stores/app.ts';
import { uiState } from '../ui-state.ts';
import ConversationStatus from './ConversationStatus.vue';

/**
 * Sous-conversations des agents délégués, sous leur conversation parente dans la barre latérale :
 * repliables, ouvertes d'office quand l'une d'elles est affichée. Pas quand elles se mettent à
 * travailler : les lignes insérées décalaient les conversations du dessous au moment du clic, qui
 * ouvrait alors un sous-agent (le message suivant lui était envoyé). L'activité reste signalée sur
 * la ligne repliée.
 */
const props = defineProps<{ parent: Conversation; depth?: number }>();
const { t } = useI18n();
const children = computed(() => subagentsOf(props.parent.id));
const busy = computed(() => children.value.some((c) => c.generating || attentionOf(c.id)));
const containsActive = computed(() => {
  const seek = (id: number): boolean => subagentsOf(id).some((c) => c.id === store.activeId || seek(c.id));
  return seek(props.parent.id);
});
const open = ref(false);
watch(containsActive, (a) => a && (open.value = true), { immediate: true });
const running = computed(() => children.value.filter((c) => c.generating).length);
</script>

<template>
  <div v-if="children.length" class="subagents" :style="{ '--level': depth ?? 0 }">
    <div class="head">
      <button type="button" class="toggle" :aria-expanded="open" @click="open = !open">
        <i class="pi chevron" :class="open ? 'pi-angle-down' : 'pi-angle-right'" />
        <i class="pi pi-sitemap" />
        <span class="count">{{ t('sidebar.subagents', { n: children.length }) }}</span>
        <ConversationStatus v-if="busy && !open" :conversations="children" />
      </button>
      <button v-if="!depth" type="button" class="view" :class="{ live: running > 0 }" :aria-label="t('swarm.openFor', { title: parent.title })" v-tooltip.right="t('swarm.open')" @click="uiState.subagentGraph = parent.id">
        <span v-if="running" class="pulse" aria-hidden="true" />
        {{ t('swarm.view') }}
      </button>
    </div>
    <ul v-if="open">
      <li v-for="c in children" :key="c.id">
        <button type="button" class="child" :class="{ active: store.activeId === c.id }" :aria-current="store.activeId === c.id ? 'page' : undefined" :title="c.title" @click="openConversation(c.id)">
          <i class="pi pi-user" />
          <span v-if="c.role" class="role">{{ c.role }}</span>
          <span class="title">{{ c.title }}</span>
          <ConversationStatus :conversations="[c]" />
        </button>
        <SubagentRows :parent="c" :depth="(depth ?? 0) + 1" />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.subagents {
  padding-left: calc(14px + var(--level) * 12px);
  font-size: 12.5px;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0 0 2px 10px;
  border-left: 1px solid var(--mh-border);
  margin-left: 6px;
}
.head {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.head .toggle {
  flex: 1;
}
.count {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.view {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  margin-right: 6px;
  padding: 1px 8px;
  border: 1px solid var(--mh-border);
  border-radius: 999px;
  background: var(--mh-surface);
  color: var(--mh-muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.view:hover,
.view:focus-visible {
  border-color: var(--mh-accent);
  color: var(--mh-accent);
}
.view.live {
  color: var(--mh-text);
}
.pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--mh-success);
  animation: pulse 1.6s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.3;
  }
}
@media (prefers-reduced-motion: reduce) {
  .pulse {
    animation: none;
  }
}
.toggle,
.child {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 3px 8px;
  border: 0;
  border-radius: var(--mh-radius-sm);
  background: transparent;
  color: var(--mh-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.toggle:hover,
.child:hover {
  background: var(--mh-hover);
  color: var(--mh-text);
}
.child.active {
  background: color-mix(in srgb, var(--mh-accent) 14%, transparent);
  color: var(--mh-text);
}
.chevron {
  font-size: 11px;
}
.role {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--mh-accent) 12%, transparent);
  color: var(--mh-accent);
  font-size: 11px;
}
.title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
