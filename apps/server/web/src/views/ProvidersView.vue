<script setup lang="ts">
import type { InputHTMLAttributes } from 'vue';
import { computed, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import Select from 'primevue/select';
import ToggleSwitch from 'primevue/toggleswitch';
import Checkbox from 'primevue/checkbox';
import Tag from 'primevue/tag';
import Chip from 'primevue/chip';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import { PROVIDER_PRESETS, SHAREABLE_KINDS, type SharedModel, type SharedProviderAdmin } from '@monolith/contracts';
import { del, get, patch, post } from '../api.ts';

const toast = useToast();
const confirm = useConfirm();
const providers = ref<SharedProviderAdmin[]>([]);
const presets = PROVIDER_PRESETS.filter((p) => SHAREABLE_KINDS.includes(p.kind));
const keyRequired = computed(() => presets.find((p) => p.id === draft.value.preset)?.keyRequired !== false);

async function load(): Promise<void> {
  providers.value = await get<SharedProviderAdmin[]>('/api/admin/providers');
}
onMounted(load);

// Création.
const createOpen = ref(false);
const draft = ref({ preset: 'anthropic', name: '', baseUrl: '', apiKey: '' });
function pickPreset(id: string): void {
  const p = presets.find((x) => x.id === id);
  draft.value.preset = id;
  draft.value.baseUrl = p?.baseUrl ?? '';
  if (!draft.value.name || presets.some((x) => x.name === draft.value.name)) draft.value.name = p?.name ?? '';
}
function openCreate(): void {
  draft.value = { preset: 'anthropic', name: '', baseUrl: '', apiKey: '' };
  pickPreset('anthropic');
  createOpen.value = true;
}
async function create(): Promise<void> {
  const preset = presets.find((p) => p.id === draft.value.preset);
  try {
    const created = await post<SharedProviderAdmin>('/api/admin/providers', { ...draft.value, kind: preset?.kind ?? 'openai-compatible' });
    createOpen.value = false;
    await load();
    await openEdit(created);
    await importCatalog();
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Création impossible', detail: (e as Error).message, life: 6000 });
  }
}

// Modification.
const editing = ref<SharedProviderAdmin | null>(null);
const edit = ref({ name: '', baseUrl: '', enabled: true, apiKey: '' });
const models = ref<SharedModel[]>([]);
const catalog = ref<SharedModel[] | null>(null);
const catalogBusy = ref(false);
const manual = ref({ id: '', label: '' });
const filter = ref('');

async function openEdit(p: SharedProviderAdmin): Promise<void> {
  editing.value = p;
  edit.value = { name: p.name, baseUrl: p.baseUrl, enabled: p.enabled, apiKey: '' };
  models.value = p.models.map((m) => ({ ...m }));
  catalog.value = null;
  filter.value = '';
}
async function importCatalog(): Promise<void> {
  if (!editing.value) return;
  catalogBusy.value = true;
  try {
    catalog.value = await post<SharedModel[]>(`/api/admin/providers/${editing.value.id}/catalog`);
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Catalogue indisponible', detail: (e as Error).message, life: 7000 });
  } finally {
    catalogBusy.value = false;
  }
}
const declared = computed(() => new Set(models.value.map((m) => m.id)));
function toggle(m: SharedModel, on: boolean): void {
  if (on && !declared.value.has(m.id)) models.value = [...models.value, m];
  else if (!on) models.value = models.value.filter((x) => x.id !== m.id);
}
const shownCatalog = computed(() => {
  const f = filter.value.trim().toLowerCase();
  return (catalog.value ?? []).filter((m) => !f || `${m.id} ${m.label}`.toLowerCase().includes(f));
});
function addManual(): void {
  const id = manual.value.id.trim();
  if (!id || declared.value.has(id)) return;
  models.value = [...models.value, { id, label: manual.value.label.trim() || id, contextWindow: null, maxOutputTokens: null, capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: null } }];
  manual.value = { id: '', label: '' };
}
async function save(): Promise<void> {
  if (!editing.value) return;
  try {
    const body: Record<string, unknown> = { name: edit.value.name, baseUrl: edit.value.baseUrl, enabled: edit.value.enabled, models: models.value };
    if (edit.value.apiKey) body.apiKey = edit.value.apiKey;
    await patch(`/api/admin/providers/${editing.value.id}`, body);
    editing.value = null;
    await load();
    toast.add({ severity: 'success', summary: 'Fournisseur enregistré', detail: 'Les postes connectés reçoivent la nouvelle liste de modèles.', life: 3500 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}
function remove(p: SharedProviderAdmin): void {
  confirm.require({
    header: 'Supprimer le fournisseur partagé',
    message: `Supprimer « ${p.name} » et sa clé ? Les postes ne pourront plus utiliser ses modèles.`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      await del(`/api/admin/providers/${p.id}`);
      await load();
    },
  });
}
const presetName = (id: string) => PROVIDER_PRESETS.find((p) => p.id === id)?.name ?? id;
/** Champ secret : jamais rempli par le gestionnaire de mots de passe du navigateur (il y mettrait le mot de passe du compte). */
const noAutofill = { autocomplete: 'new-password', 'data-lpignore': 'true', 'data-1p-ignore': '' } as unknown as InputHTMLAttributes;
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Fournisseurs partagés</h1>
        <p>Clés d’API du serveur, chiffrées et jamais transmises aux postes : ils passent par le relais du serveur, qui ajoute la clé et compte la consommation de chacun.</p>
      </div>
      <Button label="Ajouter un fournisseur" icon="pi pi-plus" @click="openCreate" />
    </div>
    <div v-if="!providers.length" class="card empty">Aucun fournisseur partagé. Les utilisateurs se servent alors de leurs propres clés.</div>
    <div v-else class="card">
      <table class="plain">
        <thead>
          <tr><th>Nom</th><th>Type</th><th>Clé</th><th class="num">Modèles</th><th>État</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="p in providers" :key="p.id">
            <td>
              <strong>{{ p.name }}</strong>
              <div class="muted small mono">{{ p.baseUrl }}</div>
            </td>
            <td>{{ presetName(p.preset) }}</td>
            <td><Tag v-if="p.hasKey" :value="`…${p.keyHint}`" severity="secondary" /><Tag v-else value="Sans clé" severity="secondary" /></td>
            <td class="num">{{ p.models.length }}</td>
            <td><Tag :value="p.enabled ? 'Actif' : 'Désactivé'" :severity="p.enabled ? 'success' : 'secondary'" /></td>
            <td class="num">
              <Button icon="pi pi-pencil" text severity="secondary" aria-label="Modifier" @click="openEdit(p)" />
              <Button icon="pi pi-trash" text severity="danger" aria-label="Supprimer" @click="remove(p)" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Dialog v-model:visible="createOpen" header="Nouveau fournisseur partagé" modal :style="{ width: 'min(520px, 95vw)' }">
      <form @submit.prevent="create">
        <div class="field">
          <label>Fournisseur</label>
          <Select :model-value="draft.preset" :options="presets" option-label="name" option-value="id" @update:model-value="pickPreset" />
        </div>
        <div class="field">
          <label for="np-name">Nom affiché aux utilisateurs</label>
          <InputText id="np-name" autocomplete="off" v-model="draft.name" required />
        </div>
        <div class="field">
          <label for="np-url">URL de base</label>
          <InputText id="np-url" autocomplete="off" v-model="draft.baseUrl" required class="mono" />
        </div>
        <div class="field">
          <label for="np-key">Clé d’API</label>
          <Password input-id="np-key" v-model="draft.apiKey" toggle-mask fluid :feedback="false" :required="keyRequired" :input-props="noAutofill" :placeholder="keyRequired ? '' : 'facultative (modèle local du réseau)'" />
          <span class="hint">Chiffrée sur le serveur (fichier data/secret.key). Elle n’est jamais renvoyée, ni à l’administration ni aux postes.</span>
        </div>
        <div class="row" style="justify-content: flex-end">
          <Button label="Annuler" severity="secondary" outlined @click="createOpen = false" />
          <Button type="submit" label="Ajouter et importer les modèles" />
        </div>
      </form>
    </Dialog>

    <Dialog :visible="!!editing" :header="editing?.name ?? ''" modal :style="{ width: 'min(880px, 96vw)' }" @update:visible="(v: boolean) => !v && (editing = null)">
      <div class="form-grid">
        <div class="field">
          <label for="ep-name">Nom</label>
          <InputText id="ep-name" autocomplete="off" v-model="edit.name" />
        </div>
        <div class="field">
          <label for="ep-url">URL de base</label>
          <InputText id="ep-url" autocomplete="off" v-model="edit.baseUrl" class="mono" />
        </div>
        <div class="field">
          <label for="ep-key">Remplacer la clé</label>
          <Password input-id="ep-key" v-model="edit.apiKey" toggle-mask fluid :feedback="false" placeholder="inchangée" :input-props="noAutofill" />
        </div>
      </div>
      <label class="row" style="margin-bottom: 18px"><ToggleSwitch v-model="edit.enabled" /> Actif (proposé aux postes)</label>

      <div class="card-head">
        <div>
          <h3>Modèles proposés ({{ models.length }})</h3>
          <div class="muted small">Seuls ces modèles passent par le relais. Les espaces et les utilisateurs peuvent ensuite en restreindre la liste.</div>
        </div>
        <Button label="Importer le catalogue" icon="pi pi-download" severity="secondary" :loading="catalogBusy" @click="importCatalog" />
      </div>
      <div class="row" style="margin-bottom: 10px">
        <Chip v-for="m in models" :key="m.id" :label="m.label" removable @remove="toggle(m, false)" />
        <span v-if="!models.length" class="muted">Aucun modèle : importez le catalogue ou ajoutez un identifiant.</span>
      </div>
      <form class="row" style="margin-bottom: 14px" @submit.prevent="addManual">
        <InputText v-model="manual.id" placeholder="Identifiant (ex. claude-opus-5-5)" size="small" class="mono" />
        <InputText v-model="manual.label" placeholder="Libellé (facultatif)" size="small" />
        <Button type="submit" label="Ajouter" size="small" severity="secondary" :disabled="!manual.id.trim()" />
      </form>
      <div v-if="catalog" class="catalog">
        <div class="row" style="margin-bottom: 8px">
          <InputText v-model="filter" placeholder="Filtrer le catalogue" size="small" />
          <span class="muted small">{{ catalog.length }} modèles disponibles chez le fournisseur</span>
        </div>
        <div class="catalog-list">
          <label v-for="m in shownCatalog" :key="m.id" class="row model">
            <Checkbox binary :model-value="declared.has(m.id)" @update:model-value="(v: boolean) => toggle(m, v)" />
            <span>{{ m.label }}</span>
            <span v-if="m.label !== m.id" class="mono muted">{{ m.id }}</span>
          </label>
        </div>
      </div>
      <template #footer>
        <Button label="Annuler" severity="secondary" outlined @click="editing = null" />
        <Button label="Enregistrer" @click="save" />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.catalog-list {
  max-height: 320px;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 6px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
}
.model {
  flex-wrap: nowrap;
  cursor: pointer;
}
</style>
