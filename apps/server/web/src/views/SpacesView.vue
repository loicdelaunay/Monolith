<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputText from 'primevue/inputtext';
import Textarea from 'primevue/textarea';
import { useToast } from 'primevue/usetoast';
import type { Space } from '@monolith/contracts';
import { get, post } from '../api.ts';
import { go, isAdmin } from '../state.ts';

const toast = useToast();
const spaces = ref<Space[]>([]);
const open = ref(false);
const draft = ref({ name: '', description: '' });

async function load(): Promise<void> {
  spaces.value = await get<Space[]>('/api/admin/spaces');
}
onMounted(load);

async function create(): Promise<void> {
  try {
    const s = await post<Space>('/api/admin/spaces', draft.value);
    open.value = false;
    go(`/spaces/${s.id}`);
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Création impossible', detail: (e as Error).message, life: 6000 });
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Espaces</h1>
        <p>Un espace regroupe des utilisateurs : leur configuration (skills, autorisations, modèles, clés), leur base de connaissance et leur mémoire partagée.</p>
      </div>
      <Button v-if="isAdmin()" label="Nouvel espace" icon="pi pi-plus" @click="(draft = { name: '', description: '' }), (open = true)" />
    </div>
    <div v-if="!spaces.length" class="card empty">
      {{ isAdmin() ? 'Aucun espace. Créez-en un pour y ranger des utilisateurs.' : 'Vous ne gérez aucun espace.' }}
    </div>
    <div class="spaces">
      <a v-for="s in spaces" :key="s.id" class="card space" :href="`#/spaces/${s.id}`">
        <div class="row" style="flex-wrap: nowrap">
          <span class="swatch" :style="{ background: s.color }" />
          <h2>{{ s.name }}</h2>
        </div>
        <p class="muted">{{ s.description || 'Sans description' }}</p>
        <div class="muted small"><i class="pi pi-users" /> {{ s.memberCount }} membre{{ s.memberCount > 1 ? 's' : '' }}</div>
      </a>
    </div>
    <Dialog v-model:visible="open" header="Nouvel espace" modal :style="{ width: 'min(480px, 95vw)' }">
      <form @submit.prevent="create">
        <div class="field">
          <label for="sp-name">Nom</label>
          <InputText id="sp-name" v-model="draft.name" required autofocus />
        </div>
        <div class="field">
          <label for="sp-desc">Description</label>
          <Textarea id="sp-desc" v-model="draft.description" rows="3" auto-resize />
        </div>
        <div class="row" style="justify-content: flex-end">
          <Button label="Annuler" severity="secondary" outlined @click="open = false" />
          <Button type="submit" label="Créer" />
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.spaces {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 14px;
}
.space {
  color: var(--text);
  text-decoration: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 0.12s ease;
}
.space:hover {
  border-color: var(--accent);
}
.space p {
  margin: 0;
}
.swatch {
  width: 12px;
  height: 12px;
  border-radius: 4px;
  flex: none;
}
</style>
