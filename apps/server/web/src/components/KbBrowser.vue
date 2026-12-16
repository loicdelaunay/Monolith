<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import Button from 'primevue/button';
import Dialog from 'primevue/dialog';
import InputText from 'primevue/inputtext';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import type { KbEntry, KbRoot } from '@monolith/contracts';
import { api, del, formatBytes, formatDate, get, post } from '../api.ts';

const props = defineProps<{ root: string }>();
const toast = useToast();
const confirm = useConfirm();
const tree = ref<KbRoot | null>(null);
const folder = ref('');
const busy = ref(false);
const dragging = ref(false);
const input = ref<HTMLInputElement | null>(null);

async function load(): Promise<void> {
  tree.value = await get<KbRoot>(`/api/admin/kb/tree?root=${encodeURIComponent(props.root)}`);
}
onMounted(load);

const entries = computed<KbEntry[]>(() => {
  const all = tree.value?.entries ?? [];
  const prefix = folder.value ? `${folder.value}/` : '';
  return all
    .filter((e) => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes('/'))
    .sort((a, b) => (a.dir === b.dir ? a.path.localeCompare(b.path) : a.dir ? -1 : 1));
});
const crumbs = computed(() => {
  const parts = folder.value ? folder.value.split('/') : [];
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
});
const name = (e: KbEntry) => e.path.split('/').pop()!;
const childCount = (e: KbEntry) => (tree.value?.entries ?? []).filter((x) => x.path.startsWith(`${e.path}/`) && !x.dir).length;

async function upload(files: FileList | File[]): Promise<void> {
  const list = [...files];
  if (!list.length) return;
  busy.value = true;
  let done = 0;
  try {
    for (const f of list) {
      const path = (folder.value ? `${folder.value}/` : '') + ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
      await api('PUT', `/api/admin/kb/file?root=${encodeURIComponent(props.root)}&path=${encodeURIComponent(path)}`, undefined, await f.arrayBuffer());
      done++;
    }
    toast.add({ severity: 'success', summary: `${done} fichier${done > 1 ? 's' : ''} ajouté${done > 1 ? 's' : ''}`, life: 3000 });
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Envoi interrompu', detail: `${done}/${list.length} envoyés : ${(e as Error).message}`, life: 7000 });
  } finally {
    busy.value = false;
    if (input.value) input.value.value = '';
    await load();
  }
}

function onDrop(ev: DragEvent): void {
  dragging.value = false;
  if (ev.dataTransfer?.files.length) void upload(ev.dataTransfer.files);
}

const dialog = ref<{ kind: 'mkdir' | 'move'; entry?: KbEntry; value: string } | null>(null);
async function submitDialog(): Promise<void> {
  const d = dialog.value;
  if (!d) return;
  try {
    if (d.kind === 'mkdir') await post('/api/admin/kb/mkdir', { root: props.root, path: (folder.value ? `${folder.value}/` : '') + d.value });
    else await post('/api/admin/kb/move', { root: props.root, from: d.entry!.path, to: d.value });
    dialog.value = null;
    await load();
  } catch (e) {
    toast.add({ severity: 'error', summary: 'Opération impossible', detail: (e as Error).message, life: 6000 });
  }
}

function remove(e: KbEntry): void {
  confirm.require({
    header: e.dir ? 'Supprimer le dossier' : 'Supprimer le fichier',
    message: e.dir ? `Supprimer « ${e.path} » et ses ${childCount(e)} fichier(s) ?` : `Supprimer « ${e.path} » ?`,
    acceptProps: { label: 'Supprimer', severity: 'danger' },
    rejectProps: { label: 'Annuler', severity: 'secondary', outlined: true },
    accept: async () => {
      await del(`/api/admin/kb?root=${encodeURIComponent(props.root)}&path=${encodeURIComponent(e.path)}`);
      await load();
    },
  });
}

const fileUrl = (e: KbEntry) => `/api/kb/file?root=${encodeURIComponent(props.root)}&path=${encodeURIComponent(e.path)}&download=1`;
</script>

<template>
  <div class="kb" :class="{ dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop">
    <div class="card-head">
      <div class="crumbs">
        <button class="crumb" @click="folder = ''"><i class="pi pi-home" /> Racine</button>
        <template v-for="c in crumbs" :key="c.path">
          <i class="pi pi-angle-right muted" />
          <button class="crumb" @click="folder = c.path">{{ c.name }}</button>
        </template>
      </div>
      <div class="row">
        <Button size="small" severity="secondary" icon="pi pi-folder-plus" label="Nouveau dossier" @click="dialog = { kind: 'mkdir', value: '' }" />
        <Button size="small" icon="pi pi-upload" label="Ajouter des fichiers" :loading="busy" @click="input?.click()" />
        <input ref="input" type="file" multiple hidden @change="(e) => upload((e.target as HTMLInputElement).files ?? [])" />
      </div>
    </div>
    <div v-if="tree?.truncated" class="notice" style="margin-bottom: 10px"><i class="pi pi-exclamation-triangle" /> Liste tronquée : plus de 5 000 éléments.</div>
    <div v-if="!entries.length" class="empty">
      <i class="pi pi-inbox" style="font-size: 22px" />
      <div>Dossier vide. Glissez des fichiers ici ou utilisez « Ajouter des fichiers ».</div>
      <div class="small">Les fichiers peuvent aussi être déposés directement dans le dossier data/knowledge du serveur.</div>
    </div>
    <table v-else class="plain">
      <thead>
        <tr><th>Nom</th><th class="num">Taille</th><th>Modifié</th><th /></tr>
      </thead>
      <tbody>
        <tr v-for="e in entries" :key="e.path">
          <td>
            <button v-if="e.dir" class="entry" @click="folder = e.path"><i class="pi pi-folder" /> {{ name(e) }} <span class="muted small">({{ childCount(e) }})</span></button>
            <a v-else class="entry" :href="fileUrl(e)"><i class="pi pi-file" /> {{ name(e) }}</a>
          </td>
          <td class="num muted">{{ e.dir ? '' : formatBytes(e.size) }}</td>
          <td class="muted">{{ formatDate(e.modifiedAt) }}</td>
          <td class="num">
            <Button icon="pi pi-pencil" text severity="secondary" size="small" aria-label="Renommer ou déplacer" @click="dialog = { kind: 'move', entry: e, value: e.path }" />
            <Button icon="pi pi-trash" text severity="danger" size="small" aria-label="Supprimer" @click="remove(e)" />
          </td>
        </tr>
      </tbody>
    </table>
    <Dialog :visible="!!dialog" :header="dialog?.kind === 'mkdir' ? 'Nouveau dossier' : 'Renommer ou déplacer'" modal :style="{ width: 'min(460px, 95vw)' }" @update:visible="(v: boolean) => !v && (dialog = null)">
      <form v-if="dialog" @submit.prevent="submitDialog">
        <div class="field">
          <label for="kb-name">{{ dialog.kind === 'mkdir' ? 'Nom du dossier' : 'Nouveau chemin' }}</label>
          <InputText id="kb-name" v-model="dialog.value" required autofocus />
          <span v-if="dialog.kind === 'move'" class="hint">Chemin complet depuis la racine, séparateur « / ».</span>
        </div>
        <div class="row" style="justify-content: flex-end">
          <Button label="Annuler" severity="secondary" outlined @click="dialog = null" />
          <Button type="submit" label="Valider" />
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.kb {
  border-radius: 8px;
  outline: 2px dashed transparent;
  outline-offset: 4px;
}
.kb.dragging {
  outline-color: var(--accent);
}
.crumbs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.crumb,
.entry {
  border: none;
  background: none;
  font: inherit;
  color: var(--text);
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.crumb:hover,
.entry:hover {
  background: var(--hover);
}
.entry .pi-folder {
  color: #d97706;
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
</style>
