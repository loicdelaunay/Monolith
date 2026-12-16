<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import SelectButton from 'primevue/selectbutton';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import type { ServiceAction, ServiceActionResult, ServiceScope, ServiceStatus } from '@monolith/contracts';
import { get, post } from '../api.ts';

const toast = useToast();
const confirm = useConfirm();
const status = ref<ServiceStatus | null>(null);
const error = ref('');
const scope = ref<ServiceScope>('system');
const busy = ref<ServiceAction | null>(null);
const last = ref<ServiceActionResult | null>(null);
const waiting = ref<string | null>(null);
const details = ref(false);

async function load(): Promise<void> {
  try {
    status.value = await get<ServiceStatus>('/api/admin/service');
    if (status.value.installedScope) scope.value = status.value.installedScope;
    else if (!status.value.elevated) scope.value = 'user';
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const platformLabel = computed(() => ({ windows: 'Windows — tâche planifiée', linux: 'Linux — service systemd', macos: 'macOS — agent launchd', other: 'Système non pris en charge' })[status.value?.platform ?? 'other']);
const scopes = [
  { label: 'Au démarrage de la machine', value: 'system', icon: 'pi pi-power-off' },
  { label: 'À l’ouverture de ma session', value: 'user', icon: 'pi pi-user' },
];
const plan = computed(() => status.value?.plans.find((p) => p.scope === scope.value) ?? null);
const needsElevation = computed(() => scope.value === 'system' && status.value && !status.value.elevated);

/** Le serveur s'arrête (bascule vers le service, arrêt) : la page attend qu'il réponde de nouveau, puis se recharge. */
function waitForServer(label: string, expectBack = true): void {
  waiting.value = label;
  if (!expectBack) return;
  let tries = 0;
  setTimeout(() => {
    const timer = setInterval(async () => {
      tries++;
      const ok = await get('/api/server/info').then(() => true, () => false);
      if (ok) {
        clearInterval(timer);
        location.reload();
      } else if (tries > 60) {
        clearInterval(timer);
        waiting.value = null;
        toast.add({ severity: 'warn', summary: 'Le serveur ne répond pas', detail: 'Consultez le journal du service sur le serveur.', life: 10_000 });
      }
    }, 1500);
  }, 2000);
}

async function act(action: ServiceAction): Promise<void> {
  busy.value = action;
  try {
    const r = await post<ServiceActionResult>('/api/admin/service', { action, scope: scope.value });
    last.value = r;
    status.value = r.status;
    if (r.handover) {
      if (action === 'install' || action === 'start') waitForServer('Le serveur passe sous le service : il redémarre en arrière-plan…');
      else waitForServer(action === 'stop' ? 'Service arrêté : le serveur ne répond plus jusqu’à son prochain démarrage.' : 'Service retiré : le serveur est arrêté. Relancez l’exécutable pour le retrouver.', false);
    } else if (r.ok) toast.add({ severity: 'success', summary: 'Opération réussie', life: 3000 });
    else toast.add({ severity: 'error', summary: 'Opération en échec', detail: 'Le détail est ci-dessous : les commandes peuvent aussi être lancées à la main.', life: 8000 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Opération impossible', detail: (e as Error).message, life: 8000 });
  } finally {
    busy.value = null;
  }
}

function install(): void {
  confirm.require({
    header: 'Installer le service',
    message: `Le serveur démarrera ${scope.value === 'system' ? 'avec la machine' : 'à l’ouverture de votre session'} et se relancera s’il s’arrête. Ce serveur s’arrête un instant pour laisser la place au service (même port, mêmes données) ; la page se reconnecte seule.`,
    acceptProps: { label: 'Installer et démarrer' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: () => void act('install'),
  });
}

function askStop(): void {
  confirm.require({
    header: 'Arrêter le service',
    message: status.value?.supervised ? 'Ce serveur tourne sous le service : l’arrêter coupe le serveur pour tous les postes, cette page comprise, jusqu’au prochain démarrage.' : 'Le serveur lancé par le service sera arrêté.',
    acceptProps: { label: 'Arrêter', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: () => void act('stop'),
  });
}

function askUninstall(): void {
  confirm.require({
    header: 'Retirer le service',
    message: status.value?.supervised
      ? 'Le serveur ne démarrera plus automatiquement et s’arrête maintenant : relancez l’exécutable à la main pour le retrouver. Les données ne sont pas touchées.'
      : 'Le serveur ne démarrera plus automatiquement. Les données ne sont pas touchées.',
    acceptProps: { label: 'Retirer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: () => void act('uninstall'),
  });
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ severity: 'success', summary: 'Copié', life: 1500 });
  } catch {
    toast.add({ severity: 'warn', summary: 'Copie impossible', life: 3000 });
  }
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Service</h1>
        <p>Installez le serveur comme service : il démarre tout seul avec la machine (ou votre session) et se relance s’il s’arrête, après une panne comme après une mise à jour.</p>
      </div>
    </div>
    <div v-if="error" class="notice"><i class="pi pi-exclamation-triangle" /> {{ error }}</div>
    <div v-if="waiting" class="notice info"><i class="pi pi-spin pi-spinner" /> {{ waiting }}</div>

    <template v-if="status">
      <div class="card state">
        <i class="pi pi-server state-icon" :class="{ on: status.installed }" />
        <div class="grow">
          <h2 class="row">
            {{ status.installed ? 'Service installé' : 'Service non installé' }}
            <Tag v-if="status.installed && status.installedScope" :value="status.installedScope === 'system' ? 'Démarrage de la machine' : 'Ouverture de session'" severity="info" />
            <Tag v-if="status.state" :value="status.state" severity="secondary" />
            <Tag v-if="status.supervised" value="Ce serveur tourne sous le service" severity="success" />
          </h2>
          <div class="muted small">{{ platformLabel }} · <span class="mono">{{ status.name }}</span></div>
        </div>
        <Button icon="pi pi-refresh" text rounded severity="secondary" aria-label="Actualiser" @click="load" />
      </div>

      <div v-if="!status.supported" class="notice"><i class="pi pi-ban" /> L’installation en service n’est pas prise en charge sur ce système.</div>
      <div v-for="w in status.warnings" :key="w" class="notice"><i class="pi pi-exclamation-triangle" /> {{ w }}</div>

      <div v-if="status.supported" class="card">
        <h2>Démarrage automatique</h2>
        <SelectButton v-model="scope" :options="scopes" option-label="label" option-value="value" :allow-empty="false" :disabled="status.installed">
          <template #option="{ option }"><i :class="option.icon" /> {{ option.label }}</template>
        </SelectButton>
        <p class="muted small">
          {{ scope === 'system' ? 'Démarre avant toute connexion, sous le compte système : recommandé pour un serveur. Nécessite les droits administrateur.' : 'Démarre à l’ouverture de votre session, sans droits particuliers : le serveur s’arrête quand la session se ferme (Windows).' }}
        </p>
        <div v-if="needsElevation" class="notice info"><i class="pi pi-info-circle" /><span>Le serveur ne tourne pas avec les droits administrateur : relancez-le en administrateur (Windows) ou en root (Linux), ou lancez les commandes de l’installation manuelle ci-dessous dans un terminal administrateur.</span></div>
        <div class="row actions">
          <Button v-if="!status.installed" label="Installer et démarrer" icon="pi pi-download" :loading="busy === 'install'" :disabled="busy !== null || !!waiting" @click="install" />
          <template v-else>
            <Button v-if="!status.supervised" label="Basculer sur le service" icon="pi pi-play" :loading="busy === 'start'" :disabled="busy !== null || !!waiting" v-tooltip.top="'Ce serveur a été lancé à la main : il s’arrête et le service prend sa place.'" @click="act('start')" />
            <Button label="Arrêter" icon="pi pi-stop" severity="secondary" :loading="busy === 'stop'" :disabled="busy !== null || !!waiting" @click="askStop" />
            <Button label="Retirer le service" icon="pi pi-trash" severity="danger" outlined :loading="busy === 'uninstall'" :disabled="busy !== null || !!waiting" @click="askUninstall" />
          </template>
        </div>
        <pre v-if="last?.output" class="output" :class="{ failed: !last.ok }">{{ last.output }}</pre>
      </div>

      <div class="card">
        <h2>Configuration reprise par le service</h2>
        <dl class="facts">
          <div><dt>Programme</dt><dd class="mono">{{ status.command }}</dd></div>
          <div><dt>Journal du service</dt><dd class="mono">{{ status.logFile }}</dd></div>
        </dl>
        <p class="muted small">Adresse, port, HTTPS et mises à jour viennent de data/server.json : les réglages en vigueur y sont enregistrés à l’installation.</p>
      </div>

      <div v-if="plan" class="card">
        <button type="button" class="toggle" @click="details = !details"><i class="pi" :class="details ? 'pi-chevron-down' : 'pi-chevron-right'" /> Installation manuelle : fichiers et commandes</button>
        <template v-if="details">
          <div v-for="f in plan.files" :key="f.path" class="file">
            <div class="row file-head"><span class="mono">{{ f.path }}</span><Button icon="pi pi-copy" text rounded size="small" aria-label="Copier" @click="copy(f.content)" /></div>
            <pre class="output">{{ f.content }}</pre>
          </div>
          <div v-for="[label, commands] in ([['Installer', plan.install], ['Démarrer', plan.start], ['Arrêter', plan.stop], ['Retirer', plan.uninstall]] as [string, string[]][])" :key="label" class="file">
            <div class="row file-head"><strong>{{ label }}</strong><Button icon="pi pi-copy" text rounded size="small" aria-label="Copier" @click="copy(commands.join('\n'))" /></div>
            <pre class="output">{{ commands.join('\n') }}</pre>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.state {
  display: flex;
  align-items: center;
  gap: 14px;
}
.state h2 {
  margin: 0;
}
.grow {
  flex: 1;
  min-width: 0;
}
.state-icon {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  font-size: 18px;
  background: var(--hover);
  color: var(--muted);
}
.state-icon.on {
  background: color-mix(in srgb, var(--ok) 16%, transparent);
  color: var(--ok);
}
.actions {
  margin: 12px 0 0;
}
.output {
  margin: 12px 0 0;
  padding: 10px 12px;
  max-height: 320px;
  overflow: auto;
  border-radius: 8px;
  background: var(--hover);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
  white-space: pre-wrap;
}
.output.failed {
  border-left: 3px solid var(--danger);
}
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  margin: 0 0 8px;
}
.facts div {
  display: contents;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.toggle {
  border: none;
  background: none;
  font: inherit;
  font-weight: 600;
  color: var(--text);
  cursor: pointer;
  padding: 0;
  display: inline-flex;
  gap: 8px;
  align-items: center;
}
.file {
  margin-top: 12px;
}
.file-head {
  justify-content: space-between;
}
</style>
