<script setup lang="ts">
import { ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import { useToast } from 'primevue/usetoast';
import { patch } from '../api.ts';
import { refreshMe, state } from '../state.ts';

const toast = useToast();
const name = ref(state.me?.user.name ?? '');
const current = ref('');
const next = ref('');

async function save(): Promise<void> {
  try {
    await patch('/api/me', { name: name.value, ...(next.value ? { password: next.value, currentPassword: current.value } : {}) });
    toast.add({ severity: 'success', summary: next.value ? 'Mot de passe changé : reconnectez-vous' : 'Enregistré', life: 4000 });
    current.value = next.value = '';
    await refreshMe();
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Mon compte</h1>
        <p>{{ state.me?.user.email }}</p>
      </div>
    </div>
    <form class="card" style="max-width: 520px" @submit.prevent="save">
      <div class="field">
        <label for="ac-name">Nom</label>
        <InputText id="ac-name" v-model="name" />
      </div>
      <div class="field">
        <label for="ac-cur">Mot de passe actuel</label>
        <Password input-id="ac-cur" v-model="current" toggle-mask fluid :feedback="false" autocomplete="current-password" />
      </div>
      <div class="field">
        <label for="ac-new">Nouveau mot de passe</label>
        <Password input-id="ac-new" v-model="next" toggle-mask fluid autocomplete="new-password" />
        <span class="hint">Le changer ferme vos autres sessions, y compris celles de vos postes Monolith.</span>
      </div>
      <Button type="submit" label="Enregistrer" />
    </form>
  </div>
</template>
