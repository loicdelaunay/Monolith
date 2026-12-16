<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from 'primevue/button';
import type { Conversation } from '@monolith/contracts';
import { api } from '../../api.ts';
import ShareDialog from './ShareDialog.vue';

/** Conversation à plusieurs : participants et état du partage, au-dessus de la zone de saisie. */
const props = defineProps<{ conversation: Conversation }>();
const { t } = useI18n();
const c = computed(() => props.conversation.collab!);
const manage = ref(false);
const names = computed(() => c.value.participants.map((p) => p.name).join(', '));
</script>

<template>
  <div class="collab" :class="{ ended: c.ended }" role="status">
    <i class="pi pi-users" />
    <template v-if="c.ended">
      <span>{{ t('serverClient.collab.ended') }}</span>
    </template>
    <template v-else-if="c.role === 'owner'">
      <span class="people">
        <span v-for="p in c.participants" :key="p.userId" class="person" :title="`${p.name} · ${p.online ? t('serverClient.collab.online') : t('serverClient.collab.offline')}`">
          <span class="avatar" :style="{ background: p.color }">{{ p.name.slice(0, 1).toUpperCase() }}<span class="presence" :class="{ on: p.online }" /></span>
        </span>
      </span>
      <span class="text">{{ c.participants.length ? t('serverClient.collab.owner', { names }) : t('serverClient.collab.ownerNobody') }}<template v-if="c.aiMode === 'mention'"> · {{ t('serverClient.collab.mentionHint') }}</template></span>
      <Button :label="t('serverClient.collab.manage')" size="small" text @click="manage = true" />
    </template>
    <template v-else>
      <span class="text" :class="{ warn: !c.ownerOnline }">{{ c.ownerOnline ? t('serverClient.collab.guest', { owner: c.ownerName }) : t('serverClient.collab.ownerOffline', { owner: c.ownerName }) }}<template v-if="c.aiMode === 'mention' && c.ownerOnline"> {{ t('serverClient.collab.mentionHint') }}</template></span>
      <Button :label="t('serverClient.collab.leave')" size="small" text severity="secondary" @click="api.call('server.collab.stop', { conversationId: conversation.id })" />
    </template>
    <ShareDialog v-if="manage" v-model:visible="manage" :conversation="conversation" />
  </div>
</template>

<style scoped>
.collab {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  margin: 0 0 6px;
  border-radius: var(--mh-radius-sm);
  background: color-mix(in srgb, var(--mh-accent) 8%, var(--mh-surface));
  border: 1px solid color-mix(in srgb, var(--mh-accent) 25%, var(--mh-border));
  font-size: 12.5px;
}
.collab.ended {
  background: var(--mh-surface);
  border-color: var(--mh-border);
  color: var(--mh-muted);
}
.collab > .pi {
  color: var(--mh-accent);
}
.text {
  flex: 1;
  min-width: 0;
}
.text.warn {
  color: color-mix(in srgb, #d97706 80%, var(--mh-text));
}
.people {
  display: inline-flex;
}
.person + .person {
  margin-left: -6px;
}
.avatar {
  position: relative;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  border: 2px solid var(--mh-surface);
}
.presence {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--mh-muted);
  border: 1.5px solid var(--mh-surface);
}
.presence.on {
  background: #16a34a;
}
</style>
