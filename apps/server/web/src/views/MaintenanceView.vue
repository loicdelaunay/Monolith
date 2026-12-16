<script setup lang="ts">
import type { InputHTMLAttributes } from 'vue';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import InputNumber from 'primevue/inputnumber';
import Password from 'primevue/password';
import Select from 'primevue/select';
import Textarea from 'primevue/textarea';
import ToggleSwitch from 'primevue/toggleswitch';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import type { ServerInfo, ServerUpdateMode, ServerUpdateState } from '@monolith/contracts';
import { formatBytes, formatDate, get, post, put } from '../api.ts';
import { state } from '../state.ts';

interface Settings {
  name: string;
  host: string;
  port: number;
  tlsCert: string;
  tlsKey: string;
  tlsPfx: string;
  hasTlsPassphrase: boolean;
  behindProxy: boolean;
  updateMode: ServerUpdateMode;
  updateFeed: string;
  dataDir: string;
  announcement: string;
  restartRequired: boolean;
}

const toast = useToast();
const confirm = useConfirm();
const settings = ref<Settings | null>(null);
const passphrase = ref('');
const update = ref<ServerUpdateState | null>(null);
const checking = ref(false);
const waiting = ref<string | null>(null);
let poll: ReturnType<typeof setInterval> | null = null;

/** Valeurs chargées : seuls les réglages modifiés sont envoyés. */
let initial: Settings | null = null;
async function load(): Promise<void> {
  [settings.value, update.value] = await Promise.all([get<Settings>('/api/admin/settings'), get<ServerUpdateState>('/api/admin/update')]);
  initial = settings.value ? { ...settings.value } : null;
}
onMounted(load);
onBeforeUnmount(() => poll && clearInterval(poll));

const modes = [
  { label: 'Signaler ici (installation sur action)', value: 'notify' },
  { label: 'Installer automatiquement et redémarrer', value: 'auto' },
  { label: 'Ne jamais vérifier', value: 'off' },
];

async function saveMode(mode: ServerUpdateMode): Promise<void> {
  await put('/api/admin/settings', { updateMode: mode });
  await load();
}

async function check(): Promise<void> {
  checking.value = true;
  try {
    update.value = await post<ServerUpdateState>('/api/admin/update/check');
  } finally {
    checking.value = false;
  }
}

/** Après l'installation, le serveur redémarre : on attend qu'il réponde avec la nouvelle version. */
function waitRestart(label: string): void {
  waiting.value = label;
  const before = state.info?.version;
  let tries = 0;
  poll = setInterval(async () => {
    tries++;
    const info = await get<ServerInfo>('/api/server/info').catch(() => null);
    if (info && info.version !== before) {
      clearInterval(poll!);
      location.reload();
    } else if (tries > 90) {
      clearInterval(poll!);
      waiting.value = null;
      toast.add({ severity: 'warn', summary: 'Le serveur n’a pas redémarré dans la nouvelle version', detail: 'Consultez data/logs/server.log sur le serveur.', life: 10_000 });
      await load();
    }
  }, 2000);
}

function install(source: 'github' | 'local'): void {
  const version = source === 'local' ? update.value?.local?.version : update.value?.available?.version;
  confirm.require({
    header: 'Mettre à jour le serveur',
    message: `Installer la version ${version} et redémarrer ? Les postes connectés sont prévenus et se reconnectent seuls. L’exécutable actuel est gardé à côté (.previous).`,
    acceptProps: { label: 'Installer et redémarrer' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      try {
        await post('/api/admin/update/install', { source });
        waitRestart(`Installation de la version ${version}…`);
      } catch (e) {
        toast.add({ severity: 'error', summary: 'Installation impossible', detail: (e as Error).message, life: 8000 });
      }
    },
  });
}

async function saveListen(): Promise<void> {
  if (!settings.value) return;
  const s = settings.value;
  const patch: Record<string, unknown> = {};
  for (const k of ['name', 'host', 'port', 'tlsCert', 'tlsKey', 'tlsPfx', 'behindProxy'] as const) if (!initial || s[k] !== initial[k]) patch[k] = s[k];
  if (passphrase.value) patch.tlsPassphrase = passphrase.value;
  try {
    const r = await put<{ restartRequired: boolean }>('/api/admin/settings', patch);
    passphrase.value = '';
    initial = { ...s, restartRequired: r.restartRequired };
    settings.value.restartRequired = r.restartRequired;
    toast.add({ severity: 'success', summary: 'Réglages enregistrés dans data/server.json', detail: r.restartRequired ? 'Redémarrez le serveur pour appliquer l’adresse, le port ou HTTPS.' : undefined, life: 5000 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 8000 });
  }
}

async function saveAnnouncement(): Promise<void> {
  await put('/api/admin/settings', { announcement: settings.value?.announcement ?? '' });
  toast.add({ severity: 'success', summary: settings.value?.announcement ? 'Message envoyé aux postes connectés' : 'Message retiré', life: 3000 });
}

function restart(): void {
  confirm.require({
    header: 'Redémarrer le serveur',
    message: 'Les postes connectés sont prévenus et se reconnectent seuls.',
    acceptProps: { label: 'Redémarrer' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      try {
        await post('/api/admin/restart');
        waiting.value = 'Redémarrage…';
        setTimeout(() => {
          const t = setInterval(async () => {
            if (await get('/api/server/info').catch(() => null)) {
              clearInterval(t);
              location.reload();
            }
          }, 1500);
        }, 2500);
      } catch (e) {
        toast.add({ severity: 'error', summary: 'Redémarrage impossible', detail: (e as Error).message, life: 8000 });
      }
    },
  });
}
/** Champ secret : jamais rempli par le gestionnaire de mots de passe du navigateur (il y mettrait le mot de passe du compte). */
const noAutofill = { autocomplete: 'new-password', 'data-lpignore': 'true', 'data-1p-ignore': '' } as unknown as InputHTMLAttributes;
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Serveur</h1>
        <p>Version, mises à jour, adresse d’écoute et message aux utilisateurs.</p>
      </div>
    </div>
    <div v-if="waiting" class="notice info"><i class="pi pi-spin pi-spinner" /> {{ waiting }} La page se recharge dès que le serveur répond.</div>

    <div v-if="update" class="card">
      <div class="card-head">
        <div>
          <h2>Version {{ update.current }}</h2>
          <div class="muted small">Dernière vérification : {{ formatDate(update.checkedAt) }}</div>
        </div>
        <div class="row">
          <Select :model-value="update.mode" :options="modes" option-label="label" option-value="value" @update:model-value="saveMode" />
          <Button label="Vérifier" icon="pi pi-refresh" severity="secondary" :loading="checking" @click="check" />
        </div>
      </div>
      <div v-if="update.error" class="notice" style="margin-bottom: 10px"><i class="pi pi-exclamation-triangle" /> {{ update.error }}</div>
      <div v-if="update.available" class="notice ok" style="margin-bottom: 10px">
        <i class="pi pi-download" />
        <div style="flex: 1">
          <strong>Version {{ update.available.version }} disponible</strong> ({{ formatBytes(update.available.size) }}, empreinte SHA-256 vérifiée au téléchargement).
          <a v-if="update.available.url" :href="update.available.url" target="_blank" rel="noopener">Notes de version</a>
          <div v-if="!update.canApply" class="muted small">{{ update.reason }}</div>
        </div>
        <Button label="Installer et redémarrer" :disabled="!update.canApply || update.installing || !!waiting" @click="install('github')" />
      </div>
      <div v-else-if="update.checkedAt && !update.error" class="muted" style="margin-bottom: 10px">Le serveur est à jour.</div>
      <div v-if="update.local" class="notice info">
        <i class="pi pi-file" />
        <div style="flex: 1">
          <strong>Fichier {{ update.local.file }}</strong> à côté de l’exécutable :
          <template v-if="update.local.version">version {{ update.local.version }}.</template>
          <span v-else style="color: var(--danger)">{{ update.local.error }}</span>
        </div>
        <Button label="Installer ce fichier" :disabled="!update.local.version || !update.canApply || update.installing || !!waiting" @click="install('local')" />
      </div>
      <p class="muted small" style="margin: 12px 0 0">
        Sans accès à Internet : copiez le nouvel exécutable à côté du serveur en ajoutant <span class="mono">.update</span> à son nom (ex. <span class="mono">MonolithHarness-Server.exe.update</span>), puis installez-le ici. Il est vérifié (il doit démarrer et être plus récent) avant de remplacer l’actuel.
      </p>
    </div>

    <div v-if="settings" class="card">
      <h2>Écoute</h2>
      <div v-if="settings.restartRequired" class="notice" style="margin-bottom: 14px">
        <i class="pi pi-exclamation-triangle" />
        <span style="flex: 1">Réglages modifiés : redémarrez le serveur pour les appliquer.</span>
        <Button label="Redémarrer" size="small" @click="restart" />
      </div>
      <form autocomplete="off" @submit.prevent="saveListen">
        <div class="form-grid">
          <div class="field">
            <label for="sv-name">Nom affiché aux postes</label>
            <InputText id="sv-name" autocomplete="off" data-lpignore="true" data-1p-ignore v-model="settings.name" />
          </div>
          <div class="field">
            <label for="sv-host">Adresse d’écoute</label>
            <InputText id="sv-host" autocomplete="off" data-lpignore="true" data-1p-ignore v-model="settings.host" class="mono" />
            <span class="hint">127.0.0.1 : ce poste seulement. 0.0.0.0 : tout le réseau.</span>
          </div>
          <div class="field">
            <label for="sv-port">Port de l’interface web et de l’API</label>
            <InputNumber input-id="sv-port" v-model="settings.port" :min="1" :max="65535" :use-grouping="false" />
          </div>
        </div>
        <h3 style="margin: 6px 0 8px">HTTPS</h3>
        <div class="form-grid">
          <div class="field">
            <label for="sv-cert">Certificat PEM</label>
            <InputText id="sv-cert" autocomplete="off" data-lpignore="true" data-1p-ignore v-model="settings.tlsCert" class="mono" placeholder="chemin sur le serveur" />
          </div>
          <div class="field">
            <label for="sv-key">Clé privée PEM</label>
            <InputText id="sv-key" autocomplete="off" data-lpignore="true" data-1p-ignore v-model="settings.tlsKey" class="mono" placeholder="chemin sur le serveur" />
          </div>
          <div class="field">
            <label for="sv-pfx">ou fichier PFX / P12</label>
            <InputText id="sv-pfx" autocomplete="off" data-lpignore="true" data-1p-ignore v-model="settings.tlsPfx" class="mono" placeholder="chemin sur le serveur" />
          </div>
          <div class="field">
            <label for="sv-pass">Mot de passe du certificat</label>
            <Password input-id="sv-pass" v-model="passphrase" :feedback="false" toggle-mask fluid :placeholder="settings.hasTlsPassphrase ? 'inchangé' : 'aucun'" :input-props="noAutofill" />
          </div>
        </div>
        <label class="row" style="margin-bottom: 14px"><ToggleSwitch v-model="settings.behindProxy" /> Derrière un proxy inverse qui termine HTTPS (en-têtes X-Forwarded-*)</label>
        <Button type="submit" label="Enregistrer" />
      </form>
      <p class="muted small" style="margin: 14px 0 0">Données : <span class="mono">{{ settings.dataDir }}</span>. Démarrage automatique et relance : page <a href="#/service">Service</a>.</p>
    </div>

    <div v-if="settings" class="card">
      <h2>Message aux utilisateurs</h2>
      <p class="muted small" style="margin: -8px 0 10px">Affiché dans Monolith sur les postes connectés (maintenance prévue, nouvelle règle…). Vide : aucun message.</p>
      <Textarea v-model="settings.announcement" rows="3" auto-resize style="width: 100%" />
      <div class="row" style="margin-top: 10px"><Button label="Publier" severity="secondary" @click="saveAnnouncement" /></div>
    </div>
  </div>
</template>
