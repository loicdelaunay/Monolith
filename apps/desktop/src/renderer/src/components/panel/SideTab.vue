<script lang="ts">
import type { Id as ModuleId } from '@monolith/contracts';
/** Discussion latérale affichée pour chaque conversation principale (retrouvée en y revenant). */
const lastSide = new Map<ModuleId, ModuleId>();
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from 'primevue/button';
import Select from 'primevue/select';
import { useConfirm } from 'primevue/useconfirm';
import { useToast } from 'primevue/usetoast';
import type { Id } from '@monolith/contracts';
import { api, errorMessage } from '../../api.ts';
import { ensureMessages, messagesOf, retainMessages, sidesOf, store } from '../../stores/app.ts';
import { useFollowScroll } from '../../lib/follow-scroll.ts';
import MessageItem from '../MessageItem.vue';
import Composer from '../Composer.vue';

/**
 * Discussion latérale (panneau de travail) : conversation annexe de la conversation ouverte. Elle
 * tourne en parallèle de la principale, qui ne reçoit rien ; le moteur lui donne l'état de la
 * principale à chaque message.
 */
const props = defineProps<{ conversationId: Id }>();
const { t, locale } = useI18n();
const toast = useToast();
const confirm = useConfirm();

const main = computed(() => store.conversations.get(props.conversationId) ?? null);
const sides = computed(() => sidesOf(props.conversationId));
const currentId = ref<Id | null>(null);
watch(
  [() => props.conversationId, () => sides.value.map((s) => s.id).join(',')],
  () => {
    const remembered = lastSide.get(props.conversationId);
    if (currentId.value !== null && sides.value.some((s) => s.id === currentId.value) && store.conversations.get(currentId.value)?.sideOf === props.conversationId) return;
    currentId.value = remembered !== undefined && sides.value.some((s) => s.id === remembered) ? remembered : (sides.value[0]?.id ?? null);
  },
  { immediate: true },
);
watch(currentId, (id) => id !== null && lastSide.set(props.conversationId, id));
const side = computed(() => (currentId.value !== null ? (store.conversations.get(currentId.value) ?? null) : null));
const messages = computed(() => (side.value ? messagesOf(side.value.id).value : []));

// Messages chargés et tenus à jour tant que la discussion est affichée.
let release: (() => void) | null = null;
watch(
  () => side.value?.id ?? null,
  async (id) => {
    release?.();
    release = null;
    if (id === null) return;
    release = retainMessages(id);
    await ensureMessages(id).catch(() => undefined);
    await nextTick();
    scrollToBottom(true);
  },
  { immediate: true },
);
onBeforeUnmount(() => release?.());

const scroller = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const { following, scrollToBottom } = useFollowScroll(scroller, content);

const creating = ref(false);
async function create() {
  if (creating.value) return;
  creating.value = true;
  try {
    const c = await api.call('conversations.createSide', { id: props.conversationId });
    store.conversations.set(c.id, c);
    currentId.value = c.id;
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 5000 });
  } finally {
    creating.value = false;
  }
}
function remove() {
  const s = side.value;
  if (!s) return;
  confirm.require({
    header: t('panel.side.delete'),
    message: t('panel.side.deleteConfirm', { title: s.title }),
    icon: 'pi pi-trash',
    rejectProps: { label: t('common.cancel'), severity: 'secondary', outlined: true },
    acceptProps: { label: t('common.delete'), severity: 'danger' },
    accept: async () => {
      await api.call('conversations.delete', { id: s.id }).catch((e) => toast.add({ severity: 'error', summary: errorMessage(e), life: 5000 }));
      currentId.value = sides.value.find((x) => x.id !== s.id)?.id ?? null;
    },
  });
}
const when = (iso: string) => new Date(iso).toLocaleString(locale.value, { dateStyle: 'short', timeStyle: 'short' });
const options = computed(() => sides.value.map((s) => ({ value: s.id, label: `${when(s.createdAt)} — ${messagesLabel(s.id)}` })));
function messagesLabel(id: Id): string {
  const first = messagesOf(id).value.find((m) => m.role === 'user');
  const text = first?.parts.find((p) => p.type === 'text');
  return text && text.type === 'text' ? text.text.slice(0, 60) : t('panel.side.title');
}
</script>

<template>
  <div class="side">
    <p v-if="main?.sideOf != null || main?.parentId != null" class="mh-muted empty">{{ t('panel.side.unavailable') }}</p>
    <div v-else-if="!side" class="intro">
      <i class="pi pi-comments big" aria-hidden="true" />
      <h3>{{ t('panel.side.title') }}</h3>
      <p class="mh-muted">{{ t('panel.side.intro') }}</p>
      <Button :label="t('panel.side.start')" icon="pi pi-plus" :loading="creating" @click="create" />
      <p class="mh-hint">{{ t('panel.side.cost') }}</p>
    </div>
    <template v-else>
      <div class="bar">
        <Select v-if="sides.length > 1" v-model="currentId" :options="options" option-label="label" option-value="value" size="small" class="pick" :aria-label="t('panel.side.pick')" />
        <span v-else class="bar-title"><i class="pi pi-comments" /> {{ t('panel.side.title') }}</span>
        <button type="button" class="mh-icon-btn" :aria-label="t('panel.side.new')" v-tooltip.bottom="t('panel.side.new')" :disabled="creating" @click="create"><i class="pi pi-plus" /></button>
        <button type="button" class="mh-icon-btn" :aria-label="t('panel.side.delete')" v-tooltip.bottom="t('panel.side.delete')" @click="remove"><i class="pi pi-trash" /></button>
      </div>
      <div ref="scroller" class="scroller" tabindex="-1">
        <div ref="content" class="thread" role="log" aria-live="polite" :aria-busy="side.generating">
          <p v-if="messages.length === 0" class="mh-hint empty-thread">{{ t('panel.side.empty') }}</p>
          <MessageItem v-for="m in messages" :key="m.id" :message="m" :busy="side.generating" />
        </div>
      </div>
      <button v-if="!following" type="button" class="jump" :aria-label="t('chat.jumpToBottom')" @click="scrollToBottom(true)"><i class="pi pi-arrow-down" /></button>
      <Composer :conversation="side" class="side-composer" @sent="scrollToBottom(true)" />
    </template>
  </div>
</template>

<style scoped>
.side {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.empty {
  padding: 16px;
}
.intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  max-width: 420px;
  margin: auto;
  padding: 24px 16px;
}
.intro h3 {
  margin: 0;
}
.intro p {
  margin: 0;
}
.big {
  font-size: 28px;
  color: var(--mh-accent);
}
.bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--mh-border);
}
.bar-title {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 13px;
  color: var(--mh-muted);
}
.pick {
  flex: 1;
  min-width: 0;
}
.scroller {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
}
.thread {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.empty-thread {
  margin: 8px 4px;
}
.jump {
  position: absolute;
  right: 16px;
  bottom: 130px;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid var(--mh-border);
  background: var(--mh-elevated);
  cursor: pointer;
}
.side-composer :deep(.box) {
  max-width: none;
}
.side .side-composer {
  padding: 0 10px 10px;
}
</style>
