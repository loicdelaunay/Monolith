<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Select from 'primevue/select';
import InputText from 'primevue/inputtext';
import Textarea from 'primevue/textarea';
import Dialog from 'primevue/dialog';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import { EMPTY_POLICY, type ServerMemory, type ServerPolicy, type Space, type SpaceMember } from '@monolith/contracts';
import { del, formatDate, get, patch, post, put } from '../api.ts';
import { go, isAdmin, refreshMe } from '../state.ts';
import PolicyEditor, { type ModelChoice } from '../components/PolicyEditor.vue';
import KbBrowser from '../components/KbBrowser.vue';

const props = defineProps<{ spaceId: number }>();
const toast = useToast();
const confirm = useConfirm();
const space = ref<Space | null>(null);
const members = ref<SpaceMember[]>([]);
const people = ref<{ id: number; name: string; email: string; color: string }[]>([]);
const policy = ref<ServerPolicy>({ ...EMPTY_POLICY });
const providers = ref<ModelChoice[]>([]);
const memories = ref<ServerMemory[]>([]);
const tab = ref<'members' | 'policy' | 'kb' | 'memory' | 'settings'>('members');
const error = ref('');
const dirty = ref(false);

async function load(): Promise<void> {
  try {
    const spaces = await get<Space[]>('/api/admin/spaces');
    space.value = spaces.find((s) => s.id === props.spaceId) ?? null;
    if (!space.value) {
      error.value = 'Espace introuvable ou non géré par vous.';
      return;
    }
    [members.value, policy.value, providers.value, people.value, memories.value] = await Promise.all([
      get<SpaceMember[]>(`/api/admin/spaces/${props.spaceId}/members`),
      get<ServerPolicy>(`/api/admin/spaces/${props.spaceId}/policy`),
      get<ModelChoice[]>('/api/admin/models'),
      get<{ id: number; name: string; email: string; color: string }[]>('/api/admin/users/lookup'),
      get<ServerMemory[]>(`/api/admin/spaces/${props.spaceId}/memories`),
    ]);
    settings.value = { name: space.value.name, description: space.value.description, color: space.value.color };
    dirty.value = false;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const candidates = computed(() => people.value.filter((p) => !members.value.some((m) => m.userId === p.id)));
const toAdd = ref<number | null>(null);
const roleOptions = computed(() => [
  { label: 'Membre', value: 'member' },
  ...(isAdmin() ? [{ label: 'Responsable', value: 'manager' }] : []),
]);

async function addMember(): Promise<void> {
  if (!toAdd.value) return;
  try {
    members.value = await put<SpaceMember[]>(`/api/admin/spaces/${props.spaceId}/members/${toAdd.value}`, { role: 'member' });
    toAdd.value = null;
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Ajout impossible', detail: (e as Error).message, life: 6000 });
  }
}
async function setRole(m: SpaceMember, role: string): Promise<void> {
  try {
    members.value = await put<SpaceMember[]>(`/api/admin/spaces/${props.spaceId}/members/${m.userId}`, { role });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Changement impossible', detail: (e as Error).message, life: 6000 });
  }
}
async function removeMember(m: SpaceMember): Promise<void> {
  try {
    members.value = await del<SpaceMember[]>(`/api/admin/spaces/${props.spaceId}/members/${m.userId}`);
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Retrait impossible', detail: (e as Error).message, life: 6000 });
  }
}

async function savePolicy(): Promise<void> {
  try {
    policy.value = await put<ServerPolicy>(`/api/admin/spaces/${props.spaceId}/policy`, policy.value);
    dirty.value = false;
    toast.add({ severity: 'success', summary: 'Configuration enregistrée', detail: 'Les postes connectés des membres l’appliquent tout de suite.', life: 4000 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}

// Mémoire.
const memDialog = ref<{ id: number | null; title: string; content: string; tags: string } | null>(null);
async function saveMemory(): Promise<void> {
  const d = memDialog.value;
  if (!d) return;
  const body = { spaceId: props.spaceId, title: d.title, content: d.content, tags: d.tags.split(',').map((t) => t.trim()).filter(Boolean) };
  try {
    if (d.id) await patch(`/api/memories/${d.id}`, body);
    else await post('/api/memories', body);
    memDialog.value = null;
    memories.value = await get<ServerMemory[]>(`/api/admin/spaces/${props.spaceId}/memories`);
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}
function removeMemory(m: ServerMemory): void {
  confirm.require({
    header: 'Supprimer la mémoire',
    message: `Supprimer « ${m.title} » ? Les membres ne la verront plus.`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      await del(`/api/memories/${m.id}`);
      memories.value = memories.value.filter((x) => x.id !== m.id);
    },
  });
}

// Réglages.
const settings = ref({ name: '', description: '', color: '#5b5bd6' });
async function saveSettings(): Promise<void> {
  try {
    space.value = await patch<Space>(`/api/admin/spaces/${props.spaceId}`, settings.value);
    await refreshMe();
    toast.add({ severity: 'success', summary: 'Espace enregistré', life: 2500 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}
function removeSpace(): void {
  confirm.require({
    header: 'Supprimer l’espace',
    message: `Supprimer « ${space.value?.name} » ? Sa configuration, sa base de connaissance, sa mémoire et ses conversations à plusieurs sont supprimées. Les comptes restent.`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      await del(`/api/admin/spaces/${props.spaceId}`);
      go('/spaces');
    },
  });
}
</script>

<template>
  <div class="page">
    <div v-if="error" class="notice"><i class="pi pi-exclamation-triangle" /> {{ error }}</div>
    <template v-else-if="space">
      <div class="page-head">
        <div>
          <a href="#/spaces" class="small">← Espaces</a>
          <h1 class="row" style="margin-top: 6px"><span class="swatch" :style="{ background: space.color }" /> {{ space.name }}</h1>
          <p>{{ space.description || 'Sans description' }}</p>
        </div>
      </div>
      <div class="tabs">
        <button :class="{ active: tab === 'members' }" @click="tab = 'members'">Membres ({{ members.length }})</button>
        <button :class="{ active: tab === 'policy' }" @click="tab = 'policy'">Configuration{{ dirty ? ' •' : '' }}</button>
        <button :class="{ active: tab === 'kb' }" @click="tab = 'kb'">Base de connaissance</button>
        <button :class="{ active: tab === 'memory' }" @click="tab = 'memory'">Mémoire ({{ memories.length }})</button>
        <button :class="{ active: tab === 'settings' }" @click="tab = 'settings'">Réglages</button>
      </div>

      <div v-if="tab === 'members'" class="card">
        <div class="card-head">
          <h2>Membres</h2>
          <div class="row">
            <Select v-model="toAdd" :options="candidates" option-label="name" option-value="id" filter :filter-fields="['name', 'email']" placeholder="Ajouter un utilisateur" style="min-width: 240px">
              <template #option="{ option }">
                <div>
                  <div>{{ option.name }}</div>
                  <div class="muted small">{{ option.email }}</div>
                </div>
              </template>
            </Select>
            <Button label="Ajouter" icon="pi pi-user-plus" :disabled="!toAdd" @click="addMember" />
          </div>
        </div>
        <div v-if="!members.length" class="empty">Aucun membre.</div>
        <table v-else class="plain">
          <thead>
            <tr><th>Nom</th><th>Adresse</th><th>Rôle</th><th>Ajouté</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="m in members" :key="m.userId">
              <td>
                <div class="row" style="flex-wrap: nowrap"><span class="avatar" :style="{ background: m.color }">{{ m.name.slice(0, 1).toUpperCase() }}</span> {{ m.name }}</div>
              </td>
              <td>{{ m.email }}</td>
              <td>
                <Select v-if="isAdmin()" :model-value="m.role" :options="roleOptions" option-label="label" option-value="value" size="small" @update:model-value="(v: string) => setRole(m, v)" />
                <Tag v-else :value="m.role === 'manager' ? 'Responsable' : 'Membre'" severity="secondary" />
              </td>
              <td class="muted">{{ formatDate(m.addedAt) }}</td>
              <td class="num"><Button icon="pi pi-user-minus" text severity="danger" aria-label="Retirer de l’espace" :disabled="!isAdmin() && m.role === 'manager'" @click="removeMember(m)" /></td>
            </tr>
          </tbody>
        </table>
        <p class="muted small" style="margin: 12px 0 0">Les responsables gèrent les membres, la configuration, la base de connaissance et la mémoire de l’espace. Seul un administrateur les nomme.</p>
      </div>

      <div v-else-if="tab === 'policy'" class="card">
        <div class="card-head">
          <div>
            <h2>Configuration des postes</h2>
            <p class="muted small" style="margin: 4px 0 0">Appliquée aux membres dont c’est l’espace actif. Les réglages propres à un utilisateur (page Utilisateurs) passent par-dessus.</p>
          </div>
          <Button label="Enregistrer" icon="pi pi-check" :disabled="!dirty" @click="savePolicy" />
        </div>
        <PolicyEditor :model-value="policy" level="space" :providers="providers" @update:model-value="(v) => ((policy = v), (dirty = true))" />
      </div>

      <div v-else-if="tab === 'kb'" class="card">
        <h2>Base de connaissance de l’espace</h2>
        <p class="muted small" style="margin: -8px 0 14px">Lisible par les membres et par leur IA (outils de base de connaissance), avec la base commune.</p>
        <KbBrowser :root="`space:${spaceId}`" />
      </div>

      <div v-else-if="tab === 'memory'" class="card">
        <div class="card-head">
          <div>
            <h2>Mémoire partagée</h2>
            <p class="muted small" style="margin: 4px 0 0">Informations proposées par les postes des membres (après accord de l’utilisateur), publiées directement. L’IA des membres les consulte.</p>
          </div>
          <Button label="Ajouter" icon="pi pi-plus" severity="secondary" @click="memDialog = { id: null, title: '', content: '', tags: '' }" />
        </div>
        <div v-if="!memories.length" class="empty">Aucune mémoire partagée pour l’instant.</div>
        <div v-for="m in memories" :key="m.id" class="memory">
          <div class="row" style="justify-content: space-between">
            <strong>{{ m.title }}</strong>
            <div class="row">
              <span class="muted small">{{ m.authorName }} · {{ formatDate(m.updatedAt) }}</span>
              <Button icon="pi pi-pencil" text severity="secondary" size="small" aria-label="Modifier" @click="memDialog = { id: m.id, title: m.title, content: m.content, tags: m.tags.join(', ') }" />
              <Button icon="pi pi-trash" text severity="danger" size="small" aria-label="Supprimer" @click="removeMemory(m)" />
            </div>
          </div>
          <div class="memory-text">{{ m.content }}</div>
          <div class="row"><Tag v-for="t in m.tags" :key="t" :value="t" severity="secondary" /></div>
        </div>
      </div>

      <div v-else-if="tab === 'settings'" class="card">
        <form @submit.prevent="saveSettings">
          <div class="form-grid">
            <div class="field">
              <label for="st-name">Nom</label>
              <InputText id="st-name" v-model="settings.name" required />
            </div>
            <div class="field">
              <label for="st-color">Couleur</label>
              <input id="st-color" v-model="settings.color" type="color" class="color" />
            </div>
          </div>
          <div class="field">
            <label for="st-desc">Description</label>
            <Textarea id="st-desc" v-model="settings.description" rows="3" auto-resize />
          </div>
          <div class="row">
            <Button type="submit" label="Enregistrer" />
            <span class="spacer" />
            <Button v-if="isAdmin()" label="Supprimer l’espace" icon="pi pi-trash" severity="danger" outlined @click="removeSpace" />
          </div>
        </form>
      </div>

      <Dialog :visible="!!memDialog" :header="memDialog?.id ? 'Modifier la mémoire' : 'Nouvelle mémoire'" modal :style="{ width: 'min(600px, 95vw)' }" @update:visible="(v: boolean) => !v && (memDialog = null)">
        <form v-if="memDialog" @submit.prevent="saveMemory">
          <div class="field">
            <label for="mm-title">Titre</label>
            <InputText id="mm-title" v-model="memDialog.title" required />
          </div>
          <div class="field">
            <label for="mm-content">Contenu</label>
            <Textarea id="mm-content" v-model="memDialog.content" rows="6" auto-resize required />
          </div>
          <div class="field">
            <label for="mm-tags">Étiquettes (séparées par des virgules)</label>
            <InputText id="mm-tags" v-model="memDialog.tags" />
          </div>
          <div class="row" style="justify-content: flex-end">
            <Button label="Annuler" severity="secondary" outlined @click="memDialog = null" />
            <Button type="submit" label="Enregistrer" />
          </div>
        </form>
      </Dialog>
    </template>
  </div>
</template>

<style scoped>
.swatch {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  display: inline-block;
}
.memory {
  border-top: 1px solid var(--border);
  padding: 12px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.memory-text {
  white-space: pre-wrap;
}
.color {
  width: 64px;
  height: 36px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: none;
  padding: 2px;
}
</style>
