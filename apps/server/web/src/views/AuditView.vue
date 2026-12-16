<script setup lang="ts">
import { onMounted, ref } from 'vue';
import Button from 'primevue/button';
import type { AuditEntry } from '@monolith/contracts';
import { formatDate, get } from '../api.ts';

const entries = ref<AuditEntry[]>([]);
const more = ref(true);
async function load(before?: number): Promise<void> {
  const page = await get<AuditEntry[]>(`/api/admin/audit${before ? `?before=${before}` : ''}`);
  entries.value = before ? [...entries.value, ...page] : page;
  more.value = page.length === 200;
}
onMounted(() => load());

const LABELS: Record<string, string> = {
  'auth.login': 'Connexion',
  'auth.failed': 'Échec de connexion',
  'user.create': 'Compte créé',
  'user.update': 'Compte modifié',
  'user.delete': 'Compte supprimé',
  'user.policy': 'Configuration d’un utilisateur',
  'space.create': 'Espace créé',
  'space.update': 'Espace modifié',
  'space.delete': 'Espace supprimé',
  'space.policy': 'Configuration d’un espace',
  'space.member.add': 'Membre ajouté',
  'space.member.role': 'Rôle changé',
  'space.member.remove': 'Membre retiré',
  'provider.create': 'Fournisseur partagé ajouté',
  'provider.update': 'Fournisseur partagé modifié',
  'provider.delete': 'Fournisseur partagé supprimé',
  'kb.write': 'Fichier ajouté',
  'kb.move': 'Fichier déplacé',
  'kb.delete': 'Fichier supprimé',
  'server.settings': 'Réglages du serveur',
  'server.update': 'Mise à jour du serveur',
  'server.restart': 'Redémarrage',
  'server.restart.request': 'Redémarrage demandé',
  'server.service': 'Service',
};
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Journal</h1>
        <p>Connexions, comptes, droits, configuration, clés partagées et maintenance. Aucun secret n’y figure.</p>
      </div>
    </div>
    <div class="card">
      <table class="plain">
        <thead>
          <tr><th>Date</th><th>Par</th><th>Action</th><th>Cible</th><th>Détail</th></tr>
        </thead>
        <tbody>
          <tr v-for="e in entries" :key="e.id">
            <td class="muted" style="white-space: nowrap">{{ formatDate(e.at) }}</td>
            <td>{{ e.actorName ?? '—' }}</td>
            <td :style="{ color: e.action === 'auth.failed' ? 'var(--danger)' : undefined }">{{ LABELS[e.action] ?? e.action }}</td>
            <td>{{ e.target }}</td>
            <td class="muted small">{{ e.detail }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="more && entries.length" class="row" style="justify-content: center; margin-top: 12px">
        <Button label="Plus ancien" severity="secondary" text @click="load(entries.at(-1)!.id)" />
      </div>
    </div>
  </div>
</template>
