<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import { useConfirm } from 'primevue/useconfirm';
import type { CollabConversation } from '@monolith/contracts';
import { del, get, relative } from '../api.ts';

const confirm = useConfirm();
const list = ref<CollabConversation[]>([]);
async function load(): Promise<void> {
  list.value = await get<CollabConversation[]>('/api/admin/collab');
}
onMounted(load);

function remove(c: CollabConversation): void {
  confirm.require({
    header: 'Supprimer la conversation partagée',
    message: `Supprimer « ${c.title} » du serveur ? Les participants ne la verront plus ; la copie locale du propriétaire reste sur son poste.`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      await del(`/api/collab/${c.id}`);
      await load();
    },
  });
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Conversations à plusieurs</h1>
        <p>Conversations partagées entre utilisateurs. L’IA tourne sur le poste du propriétaire ; le serveur relaie et conserve les messages. Leur contenu n’est pas affiché ici.</p>
      </div>
    </div>
    <div v-if="!list.length" class="card empty">Aucune conversation partagée.</div>
    <div v-else class="card">
      <table class="plain">
        <thead>
          <tr><th>Titre</th><th>Propriétaire</th><th>Participants</th><th class="num">Messages</th><th>Dernier message</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="c in list" :key="c.id">
            <td>{{ c.title }} <Tag v-if="c.aiMode === 'mention'" value="@IA" severity="secondary" /></td>
            <td><span class="dot" :style="{ background: c.ownerOnline ? 'var(--ok)' : 'var(--border)' }" /> {{ c.ownerName }}</td>
            <td>{{ c.participants.map((p) => p.name).join(', ') || '—' }}</td>
            <td class="num">{{ c.messageCount }}</td>
            <td class="muted">{{ relative(c.lastMessageAt) }}</td>
            <td class="num"><Button icon="pi pi-trash" text severity="danger" aria-label="Supprimer" @click="remove(c)" /></td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
