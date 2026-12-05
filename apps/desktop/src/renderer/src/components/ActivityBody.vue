<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFollowScroll } from '../lib/follow-scroll.ts';

/**
 * Contenu du bloc réflexion et outils : hauteur bornée, même suivi du défilement que le chat
 * (suit tant qu'on est en bas, suspendu dès qu'on remonte, repris en revenant en bas).
 * Les étapes sont affichées par blocs : les dernières d'abord, les précédentes à la demande.
 * Un tour d'agent de plusieurs centaines d'outils ne crée ainsi que quelques dizaines de cartes.
 */
const props = defineProps<{ count: number }>();
const { t } = useI18n();
const BLOCK = 40;
const scroller = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const { following, scrollToBottom } = useFollowScroll(scroller, content);

/**
 * Les cartes ne sont créées qu'à l'approche de l'écran : avec la réflexion affichée dépliée, les blocs
 * des messages plus anciens existent déjà mais n'ont rien à montrer tant qu'on ne remonte pas jusqu'à eux.
 */
const near = ref(false);
let watcher: IntersectionObserver | null = null;
onMounted(() => {
  if (!scroller.value) return;
  watcher = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      near.value = true;
      watcher?.disconnect();
      watcher = null;
    },
    // Marge appliquée aussi au défilement du chat (conteneur parent), pas seulement à la fenêtre.
    { rootMargin: '800px 0px', scrollMargin: '800px 0px' } as IntersectionObserverInit,
  );
  watcher.observe(scroller.value);
});
onBeforeUnmount(() => watcher?.disconnect());

/** Première étape affichée. Elle n'avance que si l'utilisateur suit la fin : rien ne bouge sous sa lecture. */
const start = ref(Math.max(0, props.count - BLOCK));
watch(
  () => props.count,
  async (n) => {
    if (!following.value || n - start.value <= BLOCK * 2) return;
    start.value = n - BLOCK;
    await nextTick();
    scrollToBottom();
  },
);
const from = computed(() => Math.min(start.value, Math.max(0, props.count - BLOCK)));
async function showEarlier() {
  const el = scroller.value;
  const before = el?.scrollHeight ?? 0;
  start.value = Math.max(0, from.value - BLOCK * 3);
  following.value = false;
  await nextTick();
  // Position conservée : les étapes ajoutées au-dessus ne font pas sauter la lecture.
  if (el) el.scrollTop += el.scrollHeight - before;
}
</script>

<template>
  <div ref="scroller" class="activity-body" tabindex="-1">
    <div ref="content" class="activity-content">
      <template v-if="near">
        <button v-if="from > 0" type="button" class="earlier" @click="showEarlier">{{ t('chat.showEarlierSteps', { count: from }) }}</button>
        <slot :from="from" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.activity-body {
  /* Hauteur bornée : l'en-tête reste à portée, le bloc défile. */
  max-height: min(420px, 50vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  outline: none;
}
.activity-content {
  min-height: 38px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px 10px;
}
.earlier {
  align-self: center;
  border: 1px solid var(--mh-border);
  border-radius: 999px;
  background: transparent;
  color: var(--mh-muted);
  font: inherit;
  font-size: 12px;
  padding: 3px 12px;
  cursor: pointer;
}
.earlier:hover {
  color: var(--mh-text);
  background: var(--mh-hover);
}
</style>
