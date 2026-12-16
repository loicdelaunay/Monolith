<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import SelectButton from 'primevue/selectbutton';
import Tag from 'primevue/tag';
import type { AnalyticsData } from '@monolith/contracts';
import { formatBytes, formatNumber, get, relative } from '../api.ts';
import BarChart from '../components/BarChart.vue';

const days = ref(30);
const data = ref<AnalyticsData | null>(null);
const error = ref('');
const metric = ref<'tokens' | 'requests' | 'users'>('tokens');

async function load(): Promise<void> {
  try {
    data.value = await get<AnalyticsData>(`/api/admin/analytics?days=${days.value}`);
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const labels = computed(() => (data.value?.daily ?? []).map((d) => new Date(`${d.day}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })));
const series = computed(() => {
  const daily = data.value?.daily ?? [];
  if (metric.value === 'tokens')
    return [
      { label: 'Jetons en entrée', data: daily.map((d) => d.inputTokens), color: '#5b5bd6' },
      { label: 'Jetons en sortie', data: daily.map((d) => d.outputTokens), color: '#0d9488' },
    ];
  if (metric.value === 'requests')
    return [
      { label: 'Par le relais du serveur', data: daily.map((d) => d.relayRequests), color: '#5b5bd6' },
      { label: 'Déclarées par les postes', data: daily.map((d) => d.requests - d.relayRequests), color: '#d97706' },
    ];
  return [{ label: 'Utilisateurs actifs', data: daily.map((d) => d.activeUsers), color: '#0d9488' }];
});

const versions = computed(() => {
  const map = new Map<string, number>();
  for (const c of data.value?.clients ?? []) map.set(`${c.app} ${c.version}`, (map.get(`${c.app} ${c.version}`) ?? 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
});

const periods = [
  { label: '7 jours', value: 7 },
  { label: '30 jours', value: 30 },
  { label: '90 jours', value: 90 },
];
const metrics = [
  { label: 'Jetons', value: 'tokens' },
  { label: 'Requêtes', value: 'requests' },
  { label: 'Utilisateurs actifs', value: 'users' },
];
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Tableau de bord</h1>
        <p>Activité des postes connectés et consommation des modèles. Les postes envoient leurs compteurs, jamais le contenu des conversations.</p>
      </div>
      <SelectButton v-model="days" :options="periods" option-label="label" option-value="value" :allow-empty="false" @change="load" />
    </div>
    <div v-if="error" class="notice"><i class="pi pi-exclamation-triangle" /> {{ error }}</div>
    <template v-if="data">
      <div class="grid kpis">
        <div class="kpi">
          <div class="label">Utilisateurs actifs</div>
          <div class="value">{{ data.totals.activeUsers }}</div>
          <div class="hint">sur {{ data.totals.users }} comptes · {{ data.totals.onlineUsers }} en ligne</div>
        </div>
        <div class="kpi">
          <div class="label">Requêtes aux modèles</div>
          <div class="value">{{ formatNumber(data.totals.requests) }}</div>
          <div class="hint">dont {{ formatNumber(data.totals.relayRequests) }} par le relais</div>
        </div>
        <div class="kpi">
          <div class="label">Jetons en entrée</div>
          <div class="value">{{ formatNumber(data.totals.inputTokens) }}</div>
          <div class="hint">dont {{ formatNumber(data.totals.cachedInputTokens) }} lus en cache</div>
        </div>
        <div class="kpi">
          <div class="label">Jetons en sortie</div>
          <div class="value">{{ formatNumber(data.totals.outputTokens) }}</div>
        </div>
        <div class="kpi">
          <div class="label">Conversations à plusieurs</div>
          <div class="value">{{ data.totals.collabConversations }}</div>
          <div class="hint">{{ formatNumber(data.totals.collabMessages) }} message{{ data.totals.collabMessages > 1 ? 's' : '' }}</div>
        </div>
        <div class="kpi">
          <div class="label">Connaissances</div>
          <div class="value">{{ data.totals.kbFiles }}</div>
          <div class="hint">fichiers ({{ formatBytes(data.totals.kbBytes) }}) · {{ data.totals.memories }} mémoires</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Par jour</h2>
          <SelectButton v-model="metric" :options="metrics" option-label="label" option-value="value" :allow-empty="false" size="small" />
        </div>
        <BarChart :labels="labels" :series="series" :stacked="metric !== 'users'" />
      </div>

      <div class="grid two">
        <div class="card">
          <h2>Par modèle</h2>
          <div v-if="!data.byModel.length" class="empty">Aucune requête sur la période.</div>
          <div v-else class="table-wrap">
            <table class="plain">
              <thead>
                <tr><th>Modèle</th><th class="num">Requêtes</th><th class="num">Entrée</th><th class="num">Sortie</th></tr>
              </thead>
              <tbody>
                <tr v-for="m in data.byModel" :key="`${m.providerKind}|${m.model}`">
                  <td><span class="mono">{{ m.model }}</span> <span class="muted small">{{ m.providerKind }}</span></td>
                  <td class="num">{{ formatNumber(m.requests) }}</td>
                  <td class="num">{{ formatNumber(m.inputTokens) }}</td>
                  <td class="num">{{ formatNumber(m.outputTokens) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <h2>Par espace</h2>
          <div v-if="!data.bySpace.length" class="empty">Aucun espace.</div>
          <div v-else class="table-wrap">
            <table class="plain">
              <thead>
                <tr><th>Espace</th><th class="num">Membres</th><th class="num">Requêtes</th><th class="num">Jetons</th></tr>
              </thead>
              <tbody>
                <tr v-for="s in data.bySpace" :key="s.spaceId">
                  <td><a :href="`#/spaces/${s.spaceId}`">{{ s.name }}</a></td>
                  <td class="num">{{ s.members }}</td>
                  <td class="num">{{ formatNumber(s.requests) }}</td>
                  <td class="num">{{ formatNumber(s.inputTokens + s.outputTokens) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>Par utilisateur</h2>
        <div class="table-wrap">
          <table class="plain">
            <thead>
              <tr><th>Utilisateur</th><th>Dernière activité</th><th class="num">Requêtes</th><th class="num">Entrée</th><th class="num">Sortie</th></tr>
            </thead>
            <tbody>
              <tr v-for="u in data.byUser" :key="u.userId">
                <td>{{ u.name }}</td>
                <td class="muted">{{ relative(u.lastSeenAt) }}</td>
                <td class="num">{{ formatNumber(u.requests) }}</td>
                <td class="num">{{ formatNumber(u.inputTokens) }}</td>
                <td class="num">{{ formatNumber(u.outputTokens) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h2>Postes connectés et versions</h2>
          <div class="row">
            <Tag v-for="[v, n] in versions" :key="v" severity="secondary" :value="`${v} · ${n}`" />
          </div>
        </div>
        <div v-if="!data.clients.length" class="empty">Aucun poste ne s’est encore connecté.</div>
        <div v-else class="table-wrap">
          <table class="plain">
            <thead>
              <tr><th>Utilisateur</th><th>Application</th><th>Version</th><th>Système</th><th>Compatibilité</th><th>Vu</th></tr>
            </thead>
            <tbody>
              <tr v-for="c in data.clients" :key="c.sessionId">
                <td><span class="dot" :style="{ background: c.online ? 'var(--ok)' : 'var(--border)' }" /> {{ c.userName }}</td>
                <td>{{ c.app === 'desktop' ? 'Bureau' : c.app === 'cli' ? 'CLI' : c.app }}</td>
                <td class="mono">{{ c.version }}</td>
                <td>{{ c.platform }}</td>
                <td><Tag :severity="c.compatibility === 'ok' ? 'success' : 'danger'" :value="c.compatibility === 'ok' ? 'Compatible' : 'Poste trop ancien'" /></td>
                <td class="muted">{{ c.online ? 'en ligne' : relative(c.lastSeenAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>
