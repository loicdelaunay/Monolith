<script setup lang="ts">
import { ref } from 'vue';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import Button from 'primevue/button';
import { post } from '../api.ts';
import { state } from '../state.ts';
import './AuthCard.css';

const emit = defineEmits<{ done: [] }>();
const email = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit(): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    await post('/api/auth/login', { email: email.value, password: password.value, web: true });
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
        <h1>{{ state.info?.name ?? 'Monolith Server' }}</h1>
      </div>
      <p>Administration du serveur. Les utilisateurs se connectent depuis Monolith (Réglages › Serveur).</p>
      <div class="field">
        <label for="email">Adresse e-mail</label>
        <InputText id="email" v-model="email" type="email" autocomplete="username" required autofocus />
      </div>
      <div class="field">
        <label for="password">Mot de passe</label>
        <Password input-id="password" v-model="password" :feedback="false" toggle-mask autocomplete="current-password" fluid required />
      </div>
      <div v-if="error" class="error" role="alert">{{ error }}</div>
      <Button type="submit" label="Se connecter" :loading="busy" />
      <p class="small" style="margin-top: 14px">Mot de passe oublié : sur le serveur, lancez <span class="mono">MonolithHarness-Server reset-password &lt;e-mail&gt;</span>.</p>
    </form>
  </div>
</template>
