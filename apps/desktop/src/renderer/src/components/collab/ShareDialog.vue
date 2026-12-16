<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import MultiSelect from 'primevue/multiselect';
import SelectButton from 'primevue/selectbutton';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import type { CollabAiMode, Conversation, ServerPerson } from '@monolith/contracts';
import { api, errorMessage } from '../../api.ts';
import { store } from '../../stores/app.ts';

const props = defineProps<{ conversation: Conversation }>();
const visible = defineModel<boolean>('visible', { required: true });
const { t } = useI18n();
const toast = useToast();
const confirm = useConfirm();

const owned = computed(() => props.conversation.collab?.role === 'owner' && !props.conversation.collab.ended);
const people = ref<ServerPerson[]>([]);
const selected = ref<number[]>(owned.value ? props.conversation.collab!.participants.map((p) => p.userId) : []);
const aiMode = ref<CollabAiMode>(props.conversation.collab?.aiMode ?? 'every');
const title = ref(props.conversation.title);
const busy = ref(false);
const space = computed(() => store.server?.spaces.find((s) => s.id === store.server?.activeSpaceId)?.name ?? '');
const modes = computed(() => [
  { label: t('serverClient.collab.aiEvery'), value: 'every' },
  { label: t('serverClient.collab.aiMention'), value: 'mention' },
]);

onMounted(async () => {
  try {
    people.value = await api.call('server.people');
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 6000 });
  }
});

async function submit(): Promise<void> {
  busy.value = true;
  try {
    if (owned.value) await api.call('server.collab.update', { conversationId: props.conversation.id, participantIds: selected.value, aiMode: aiMode.value, title: title.value });
    else await api.call('server.collab.share', { conversationId: props.conversation.id, participantIds: selected.value, aiMode: aiMode.value, title: title.value });
    visible.value = false;
  } catch (e) {
    toast.add({ severity: 'error', summary: errorMessage(e), life: 7000 });
  } finally {
    busy.value = false;
  }
}

function stop(): void {
  confirm.require({
    header: t('serverClient.collab.stop'),
    message: t('serverClient.collab.stopConfirm'),
    acceptProps: { label: t('serverClient.collab.stop'), severity: 'danger' },
    rejectProps: { label: t('common.cancel'), severity: 'secondary', outlined: true },
    accept: async () => {
      await api.call('server.collab.stop', { conversationId: props.conversation.id }).catch((e) => toast.add({ severity: 'error', summary: errorMessage(e), life: 6000 }));
      visible.value = false;
    },
  });
}
</script>

<template>
  <Dialog v-model:visible="visible" modal :header="owned ? t('serverClient.collab.manage') : t('serverClient.collab.title')" :style="{ width: 'min(540px, 94vw)' }">
    <form class="share" @submit.prevent="submit">
      <p class="mh-hint intro">{{ t('serverClient.collab.hint') }}</p>
      <div class="mh-field">
        <label for="share-title">{{ t('serverClient.collab.name') }}</label>
        <InputText id="share-title" v-model="title" maxlength="200" fluid />
      </div>
      <div class="mh-field">
        <label for="share-people">{{ t('serverClient.collab.participants') }}</label>
        <MultiSelect input-id="share-people" v-model="selected" :options="people" option-label="name" option-value="userId" display="chip" filter :placeholder="t('serverClient.collab.participantsPlaceholder', { space })" fluid>
          <template #option="{ option }">
            <span class="person"><span class="avatar" :style="{ background: option.color }">{{ option.name.slice(0, 1).toUpperCase() }}</span>{{ option.name }} <span class="mh-hint">· {{ option.online ? t('serverClient.collab.online') : t('serverClient.collab.offline') }}</span></span>
          </template>
        </MultiSelect>
        <p v-if="!people.length" class="mh-hint">{{ t('serverClient.collab.noPeople') }}</p>
      </div>
      <div class="mh-field">
        <span class="mh-label">{{ t('serverClient.collab.aiMode') }}</span>
        <SelectButton v-model="aiMode" :options="modes" option-label="label" option-value="value" :allow-empty="false" />
      </div>
      <div class="mh-row between">
        <Button v-if="owned" :label="t('serverClient.collab.stop')" severity="danger" text @click="stop" />
        <span v-else />
        <div class="mh-row">
          <Button :label="t('common.cancel')" severity="secondary" text @click="visible = false" />
          <Button type="submit" :label="owned ? t('serverClient.collab.save') : t('serverClient.collab.start')" icon="pi pi-users" :loading="busy" />
        </div>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.intro {
  margin: 0 0 14px;
}
.person {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}
</style>
