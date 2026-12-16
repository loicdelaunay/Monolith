<script setup lang="ts">
import { onMounted, ref } from 'vue';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import Button from 'primevue/button';
import { get, post } from '../api.ts';
import './AuthCard.css';

const emit = defineEmits<{ done: [] }>();
const email = ref('');
const name = ref('');
const password = ref('');
const confirm = ref('');
const code = ref('');
const local = ref(true);
const error = ref('');
const busy = ref(false);

onMounted(async () => {
  local.value = (await get<{ local: boolean }>('/api/setup').catch(() => ({ local: false }))).local;
});

async function submit(): Promise<void> {
  error.value = '';
  if (password.value !== confirm.value) {
    error.value = 'Les deux mots de passe sont différents.';
    return;
  }
  busy.value = true;
  try {
    await post('/api/setup', { email: email.value, name: name.value, password: password.value, setupToken: code.value || undefined });
    emit('done');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="auth">
    <form class="card" @submit.prevent="submit">
      <div class="logo">
        <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect x="9" y="3" width="14" height="26" rx="3" fill="#5b5bd6" /></svg>
        <h1>Initialisation du serveur</h1>
      </div>
      <p>Créez le compte administrateur. Vous pourrez ensuite créer les espaces et les comptes des utilisateurs.</p>
      <div v-if="!local" class="field">
        <label for="code">Code d’initialisation</label>
        <InputText id="code" v-model="code" autocomplete="off" required />
        <span class="hint">Affiché dans la console du serveur et dans le fichier data/setup-token.txt.</span>
      </div>
      <div class="field">
        <label for="name">Nom</label>
        <InputText id="name" v-model="name" autocomplete="name" />
      </div>
      <div class="field">
        <label for="email">Adresse e-mail</label>
        <InputText id="email" v-model="email" type="email" autocomplete="username" required />
      </div>
      <div class="field">
        <label for="pw">Mot de passe (8 caractères au moins)</label>
        <Password input-id="pw" v-model="password" toggle-mask autocomplete="new-password" fluid required />
      </div>
      <div class="field">
        <label for="pw2">Confirmation</label>
        <Password input-id="pw2" v-model="confirm" :feedback="false" toggle-mask autocomplete="new-password" fluid required />
      </div>
      <div v-if="error" class="error" role="alert">{{ error }}</div>
      <Button type="submit" label="Créer le compte administrateur" :loading="busy" />
    </form>
  </div>
</template>
