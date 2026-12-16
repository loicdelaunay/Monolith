<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from 'primevue/button';
import { useToast } from 'primevue/usetoast';
import { api, errorMessage } from '../../api.ts';
import { store } from '../../stores/app.ts';

/** Propositions de partage de mémoire (accord de l'utilisateur) et message de l'administrateur du serveur. */
const { t } = useI18n();
const toast = useToast();
const space = computed(() => store.server?.spaces.find((s) => s.id === store.server?.activeSpaceId)?.name ?? '');
const suggestion = computed(() => (store.server?.state === 'online' ? (store.server.suggestions.at(-1) ?? null) : null));
const more = computed(() => Math.max(0, (store.server?.suggestions.length ?? 0) - 1));
const busy = ref(false);

const DISMISSED = 'mh-dismissed-announcement';
const dismissed = ref<string | null>((() => {
  try {
    return localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
})());
const announcement = computed(() => {
  const text = store.server?.configured ? store.server.announcement : null;
  return text && text !== dismissed.value ? text : null;
});
function closeAnnouncement(): void {
  dismissed.value = announcement.value;
  try {
    localStorage.setItem(DISMISSED, announcement.value ?? '');
  } catch {
    /* stockage indisponible */
  }
}

async function share(): Promise<void> {
  if (!suggestion.value) return;
  busy.value = true;
  try {
    await api.call('server.memories.share', { suggestionId: suggestion.value.id });
    toast.add({ severity: 'success', summary: t('serverClient.sharedOk', { space: space.value }), life: 3500 });
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 6000 });
  } finally {
    busy.value = false;
  }
}
const dismiss = () => suggestion.value && void api.call('server.memories.dismiss', { suggestionId: suggestion.value.id });
</script>

<template>
  <div v-if="suggestion || announcement" class="notices">
    <div v-if="announcement" class="notice announce" role="status">
      <i class="pi pi-megaphone" />
      <div class="body">
        <strong>{{ t('serverClient.announcement') }}</strong>
        <div class="text">{{ announcement }}</div>
      </div>
      <button type="button" class="mh-icon-btn" :aria-label="t('common.close')" @click="closeAnnouncement"><i class="pi pi-times" /></button>
    </div>
    <div v-if="suggestion" class="notice" role="alertdialog" :aria-label="t('serverClient.suggestionToast', { space })">
      <i class="pi pi-share-alt" />
      <div class="body">
        <strong>{{ t('serverClient.suggestionToast', { space }) }}</strong>
        <div class="title">{{ suggestion.title }}</div>
        <div class="text">{{ suggestion.content }}</div>
        <div class="mh-row">
          <Button size="small" :label="t('serverClient.share')" icon="pi pi-check" :loading="busy" @click="share" />
          <Button size="small" :label="t('serverClient.dismiss')" severity="secondary" text @click="dismiss" />
          <span v-if="more" class="mh-hint">+{{ more }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.notices {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(380px, calc(100vw - 36px));
}
.notice {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: var(--mh-elevated);
  border: 1px solid color-mix(in srgb, var(--mh-accent) 35%, var(--mh-border));
  border-radius: var(--mh-radius);
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
  padding: 12px 14px;
}
.notice > .pi {
  color: var(--mh-accent);
  margin-top: 3px;
}
.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.title {
  font-weight: 600;
}
.text {
  white-space: pre-wrap;
  color: var(--mh-muted);
  font-size: 12.5px;
  max-height: 120px;
  overflow: auto;
}
</style>
