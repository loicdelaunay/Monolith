<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import Select from 'primevue/select';
import MultiSelect from 'primevue/multiselect';
import ToggleSwitch from 'primevue/toggleswitch';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import { EMPTY_POLICY, type MySpace, type ServerPolicy, type ServerUser, type Space } from '@monolith/contracts';
import { del, get, patch, post, put, relative } from '../api.ts';
import { state } from '../state.ts';
import PolicyEditor, { type ModelChoice } from '../components/PolicyEditor.vue';

const toast = useToast();
const confirm = useConfirm();
const users = ref<ServerUser[]>([]);
const spaces = ref<Space[]>([]);
const providers = ref<ModelChoice[]>([]);
const filter = ref('');

async function load(): Promise<void> {
  [users.value, spaces.value] = await Promise.all([get<ServerUser[]>('/api/admin/users'), get<Space[]>('/api/admin/spaces')]);
}
onMounted(load);

const shown = computed(() => {
  const f = filter.value.trim().toLowerCase();
  return f ? users.value.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(f)) : users.value;
});

const roles = [
  { label: 'Membre', value: 'member' },
  { label: 'Administrateur', value: 'admin' },
];

// Création.
const createOpen = ref(false);
const draft = ref({ email: '', name: '', password: '', role: 'member', spaceIds: [] as number[] });
function openCreate(): void {
  draft.value = { email: '', name: '', password: '', role: 'member', spaceIds: [] };
  createOpen.value = true;
}
async function create(): Promise<void> {
  try {
    await post('/api/admin/users', draft.value);
    toast.add({ severity: 'success', summary: 'Compte créé', detail: `${draft.value.email} peut se connecter depuis Monolith (Réglages › Serveur).`, life: 5000 });
    createOpen.value = false;
    await load();
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Création impossible', detail: (e as Error).message, life: 6000 });
  }
}

// Modification.
const editing = ref<ServerUser | null>(null);
const edit = ref({ email: '', name: '', role: 'member', disabled: false, password: '' });
const editSpaces = ref<MySpace[]>([]);
const editPolicy = ref<ServerPolicy>({ ...EMPTY_POLICY });
const tab = ref<'account' | 'policy'>('account');
async function openEdit(u: ServerUser): Promise<void> {
  editing.value = u;
  tab.value = 'account';
  edit.value = { email: u.email, name: u.name, role: u.role, disabled: u.disabled, password: '' };
  [editSpaces.value, editPolicy.value, providers.value] = await Promise.all([get<MySpace[]>(`/api/admin/users/${u.id}/spaces`), get<ServerPolicy>(`/api/admin/users/${u.id}/policy`), get<ModelChoice[]>('/api/admin/models')]);
}
async function save(): Promise<void> {
  if (!editing.value) return;
  try {
    const body: Record<string, unknown> = { email: edit.value.email, name: edit.value.name, role: edit.value.role, disabled: edit.value.disabled };
    if (edit.value.password) body.password = edit.value.password;
    await patch(`/api/admin/users/${editing.value.id}`, body);
    await put(`/api/admin/users/${editing.value.id}/policy`, editPolicy.value);
    toast.add({ severity: 'success', summary: 'Enregistré', detail: 'Les postes connectés reçoivent la nouvelle configuration.', life: 3500 });
    editing.value = null;
    await load();
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Enregistrement impossible', detail: (e as Error).message, life: 6000 });
  }
}

function remove(u: ServerUser): void {
  confirm.require({
    header: 'Supprimer le compte',
    message: `Supprimer ${u.name} (${u.email}) ? Ses sessions sont fermées et ses conversations à plusieurs supprimées. Ses mémoires partagées restent.`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      try {
        await del(`/api/admin/users/${u.id}`);
        await load();
      } catch (e) {
        toast.add({ severity: 'error', summary: 'Suppression impossible', detail: (e as Error).message, life: 6000 });
      }
    },
  });
}

const policyCount = (p: ServerPolicy) => Object.keys(p.skills).length + (p.permissionPolicy ? 1 : 0) + p.rules.length + (p.keyMode ? 1 : 0) + (p.models ? 1 : 0);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Utilisateurs</h1>
        <p>Les utilisateurs se connectent depuis Monolith avec leur adresse, leur mot de passe et l’adresse de ce serveur.</p>
      </div>
      <div class="row">
        <InputText v-model="filter" placeholder="Rechercher" size="small" />
        <Button label="Nouvel utilisateur" icon="pi pi-plus" @click="openCreate" />
      </div>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="plain">
          <thead>
            <tr><th>Nom</th><th>Adresse</th><th>Rôle</th><th>Dernière activité</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="u in shown" :key="u.id">
              <td>
                <div class="row" style="flex-wrap: nowrap">
                  <span class="avatar" :style="{ background: u.color }">{{ u.name.slice(0, 1).toUpperCase() }}</span>
                  <span>{{ u.name }}</span>
                  <Tag v-if="u.disabled" severity="secondary" value="Désactivé" />
                  <Tag v-if="u.id === state.me?.user.id" severity="info" value="Vous" />
                </div>
              </td>
              <td>{{ u.email }}</td>
              <td>{{ u.role === 'admin' ? 'Administrateur' : 'Membre' }}</td>
              <td class="muted">{{ relative(u.lastSeenAt) }}</td>
              <td class="num">
                <Button icon="pi pi-pencil" text severity="secondary" aria-label="Modifier" @click="openEdit(u)" />
                <Button icon="pi pi-trash" text severity="danger" aria-label="Supprimer" :disabled="u.id === state.me?.user.id" @click="remove(u)" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <Dialog v-model:visible="createOpen" header="Nouvel utilisateur" modal :style="{ width: 'min(520px, 95vw)' }">
      <form @submit.prevent="create">
        <div class="field">
          <label for="nu-email">Adresse e-mail</label>
          <InputText id="nu-email" v-model="draft.email" type="email" required autofocus />
        </div>
        <div class="field">
          <label for="nu-name">Nom</label>
          <InputText id="nu-name" v-model="draft.name" />
        </div>
        <div class="field">
          <label for="nu-pw">Mot de passe provisoire</label>
          <Password input-id="nu-pw" v-model="draft.password" toggle-mask fluid :feedback="false" required />
          <span class="hint">8 caractères au moins. L’utilisateur pourra le changer depuis l’administration web.</span>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Rôle</label>
            <Select v-model="draft.role" :options="roles" option-label="label" option-value="value" />
          </div>
          <div class="field">
            <label>Espaces</label>
            <MultiSelect v-model="draft.spaceIds" :options="spaces" option-label="name" option-value="id" placeholder="Aucun" display="chip" />
          </div>
        </div>
        <div class="row" style="justify-content: flex-end">
          <Button label="Annuler" severity="secondary" outlined @click="createOpen = false" />
          <Button type="submit" label="Créer" />
        </div>
      </form>
    </Dialog>

    <Dialog :visible="!!editing" :header="editing?.name ?? ''" modal :style="{ width: 'min(1000px, 96vw)' }" @update:visible="(v: boolean) => !v && (editing = null)">
      <div class="tabs" style="margin-bottom: 18px">
        <button :class="{ active: tab === 'account' }" @click="tab = 'account'">Compte</button>
        <button :class="{ active: tab === 'policy' }" @click="tab = 'policy'">Configuration propre ({{ policyCount(editPolicy) }})</button>
      </div>
      <div v-if="tab === 'account'">
        <div class="form-grid">
          <div class="field">
            <label for="ed-name">Nom</label>
            <InputText id="ed-name" v-model="edit.name" />
          </div>
          <div class="field">
            <label for="ed-email">Adresse e-mail</label>
            <InputText id="ed-email" v-model="edit.email" type="email" />
          </div>
          <div class="field">
            <label>Rôle</label>
            <Select v-model="edit.role" :options="roles" option-label="label" option-value="value" />
          </div>
          <div class="field">
            <label for="ed-pw">Nouveau mot de passe</label>
            <Password input-id="ed-pw" v-model="edit.password" toggle-mask fluid :feedback="false" placeholder="inchangé" />
            <span class="hint">Le changer ferme toutes ses sessions.</span>
          </div>
        </div>
        <label class="row" style="margin: 6px 0 16px">
          <ToggleSwitch v-model="edit.disabled" />
          <span>Compte désactivé (connexion refusée, sessions fermées)</span>
        </label>
        <h3 style="margin-bottom: 8px">Espaces</h3>
        <div v-if="!editSpaces.length" class="muted">Membre d’aucun espace. Ajoutez-le depuis la page d’un espace.</div>
        <div class="row">
          <a v-for="s in editSpaces" :key="s.id" :href="`#/spaces/${s.id}`" @click="editing = null"><Tag :value="`${s.name}${s.role === 'manager' ? ' (responsable)' : ''}`" severity="secondary" /></a>
        </div>
      </div>
      <div v-else>
        <div class="notice info" style="margin-bottom: 18px"><i class="pi pi-info-circle" /><span>Ces réglages s’appliquent à cet utilisateur par-dessus la configuration de son espace actif.</span></div>
        <PolicyEditor v-model="editPolicy" level="user" :providers="providers" />
      </div>
      <template #footer>
        <Button label="Annuler" severity="secondary" outlined @click="editing = null" />
        <Button label="Enregistrer" @click="save" />
      </template>
    </Dialog>
  </div>
</template>
