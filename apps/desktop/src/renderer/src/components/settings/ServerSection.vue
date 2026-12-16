<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Password from 'primevue/password';
import Select from 'primevue/select';
import Dialog from 'primevue/dialog';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import type { KbRoot, KbRootId, KbSearchHit, PermissionPolicy, ServerMemory } from '@monolith/contracts';
import { api, errorMessage, host } from '../../api.ts';
import { store } from '../../stores/app.ts';

const { t, tm } = useI18n();
const toast = useToast();
const confirm = useConfirm();
const fail = (e: unknown) => toast.add({ severity: 'error', summary: errorMessage(e), life: 7000 });

const status = computed(() => store.server);
const online = computed(() => status.value?.state === 'online');
const form = ref({ url: '', email: '', password: '' });
const busy = ref(false);
const error = ref('');

async function connect(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    store.server = await api.call('server.connect', { ...form.value });
    form.value.password = '';
    void loadExtras();
  } catch (e) {
    error.value = errorMessage(e);
  } finally {
    busy.value = false;
  }
}

function disconnect(): void {
  confirm.require({
    header: t('serverClient.disconnect'),
    message: t('serverClient.disconnectConfirm'),
    acceptProps: { label: t('serverClient.disconnect'), severity: 'danger' },
    rejectProps: { label: t('common.cancel'), severity: 'secondary', outlined: true },
    accept: async () => {
      try {
        store.server = await api.call('server.disconnect');
      } catch (e) {
        fail(e);
      }
    },
  });
}

async function refresh(): Promise<void> {
  busy.value = true;
  try {
    store.server = await api.call('server.refresh');
    await loadExtras();
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}

async function setSpace(id: number): Promise<void> {
  try {
    store.server = await api.call('server.setSpace', { spaceId: id });
    await loadExtras();
  } catch (e) {
    fail(e);
  }
}

const spaceOptions = computed(() => (status.value?.spaces ?? []).map((s) => ({ label: s.role === 'manager' ? `${s.name} (${t('serverClient.manager')})` : s.name, value: s.id })));
const activeSpaceName = computed(() => status.value?.spaces.find((s) => s.id === status.value?.activeSpaceId)?.name ?? '');
const insecure = computed(() => {
  const url = status.value?.url ?? (form.value.url.trim() ? (/^https?:\/\//i.test(form.value.url) ? form.value.url : `http://${form.value.url}`) : '');
  if (!url.startsWith('http://')) return false;
  try {
    const h = new URL(url).hostname;
    return !(h === 'localhost' || h === '127.0.0.1' || h === '::1');
  } catch {
    return false;
  }
});

const skillName = (id: string) => (tm('skills.names') as Record<string, string>)[id] ?? id;
const policyLabel = (v: PermissionPolicy) => t(`permissionsSettings.policies.${v}`);
const forced = computed(() => Object.entries(status.value?.policy?.skills ?? {}).filter(([, v]) => v === 'forced-on' || v === 'forced-off'));
const proposed = computed(() => Object.entries(status.value?.policy?.skills ?? {}).filter(([, v]) => v === 'default-on' || v === 'default-off'));
const hasPolicy = computed(() => {
  const p = status.value?.policy;
  return !!p && (Object.keys(p.skills).length > 0 || !!p.permissionPolicy || p.rules.length > 0 || p.keyMode !== 'both');
});

// Propositions de partage de mémoire.
async function shareSuggestion(id: string): Promise<void> {
  try {
    await api.call('server.memories.share', { suggestionId: id });
    toast.add({ severity: 'success', summary: t('serverClient.sharedOk', { space: activeSpaceName.value }), life: 3500 });
    await loadExtras();
  } catch (e) {
    fail(e);
  }
}
const dismiss = (id: string) => void api.call('server.memories.dismiss', { suggestionId: id }).catch(fail);

// Base de connaissance et mémoire partagée.
const roots = ref<KbRoot[]>([]);
const memories = ref<ServerMemory[]>([]);
const query = ref('');
const hits = ref<KbSearchHit[] | null>(null);
const preview = ref<{ root: KbRootId; path: string; text: string } | null>(null);

async function loadExtras(): Promise<void> {
  if (!online.value) return;
  [roots.value, memories.value] = await Promise.all([api.call('server.kb.tree').catch(() => []), api.call('server.memories.list', {}).catch(() => [])]);
}
onMounted(loadExtras);
watch(online, (v) => v && void loadExtras());

let timer: ReturnType<typeof setTimeout> | undefined;
watch(query, (q) => {
  clearTimeout(timer);
  if (!q.trim()) {
    hits.value = null;
    return;
  }
  timer = setTimeout(async () => (hits.value = await api.call('server.kb.search', { query: q }).catch(() => [])), 250);
});

async function open(root: KbRootId, path: string): Promise<void> {
  try {
    const r = await api.call('server.kb.read', { root, path });
    preview.value = { root, path, text: r.text + (r.truncated ? '\n…' : '') };
  } catch (e) {
    fail(e);
  }
}
const files = (r: KbRoot) => r.entries.filter((e) => !e.dir);
</script>

<template>
  <div class="server">
    <p class="mh-hint intro">{{ t('serverClient.hint') }}</p>

    <form v-if="!status?.configured" class="mh-card login" @submit.prevent="connect">
      <div class="mh-field">
        <label for="srv-url">{{ t('serverClient.url') }}</label>
        <InputText id="srv-url" v-model="form.url" :placeholder="t('serverClient.urlPlaceholder')" autocomplete="url" required />
      </div>
      <div class="grid2">
        <div class="mh-field">
          <label for="srv-email">{{ t('serverClient.email') }}</label>
          <InputText id="srv-email" v-model="form.email" type="email" autocomplete="username" required />
        </div>
        <div class="mh-field">
          <label for="srv-pass">{{ t('serverClient.password') }}</label>
          <Password input-id="srv-pass" v-model="form.password" :feedback="false" toggle-mask fluid autocomplete="current-password" required />
        </div>
      </div>
      <p v-if="insecure" class="warn"><i class="pi pi-exclamation-triangle" /> {{ t('serverClient.insecure') }}</p>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <div class="mh-row">
        <Button type="submit" :label="t('serverClient.connect')" icon="pi pi-sign-in" :loading="busy" />
      </div>
    </form>

    <template v-else-if="status">
      <div class="mh-card head">
        <div class="head-main">
          <span class="dot" :class="status.state" />
          <div>
            <div class="title">
              <strong>{{ status.server ? t('serverClient.version', { name: status.server.name, version: status.server.version }) : status.url }}</strong>
              <Tag :value="t(`serverClient.states.${status.state}`)" :severity="status.state === 'online' ? 'success' : status.state === 'offline' || status.state === 'connecting' ? 'warn' : 'danger'" />
            </div>
            <div class="mh-hint">{{ status.url }}<template v-if="status.user"> · {{ t('serverClient.signedAs', { name: status.user.name, email: status.user.email }) }}</template></div>
            <div v-if="status.compatibility && status.compatibility !== 'ok'" class="err">{{ t(`serverClient.compat.${status.compatibility}`) }}</div>
            <div v-else-if="status.compatibility === 'ok'" class="mh-hint"><i class="pi pi-check-circle ok" /> {{ t('serverClient.compat.ok') }}</div>
            <div v-if="status.serverUpdate" class="mh-hint"><i class="pi pi-download" /> {{ t('serverClient.updateAvailable', { version: status.serverUpdate }) }}</div>
          </div>
        </div>
        <div class="mh-row actions">
          <Button :label="t('serverClient.refresh')" icon="pi pi-refresh" severity="secondary" size="small" :loading="busy" @click="refresh" />
          <Button v-if="status.user?.role === 'admin'" :label="t('serverClient.admin')" icon="pi pi-external-link" severity="secondary" size="small" text @click="host.openExternal(status.url!)" />
          <Button :label="t('serverClient.disconnect')" icon="pi pi-sign-out" severity="danger" size="small" text @click="disconnect" />
        </div>
      </div>
      <p v-if="status.state === 'offline'" class="warn"><i class="pi pi-wifi" /> {{ t('serverClient.offlineHint') }} <span class="mh-muted">{{ status.error }}</span></p>
      <p v-else-if="status.error && status.state !== 'online'" class="err">{{ status.error }}</p>
      <p v-if="insecure" class="warn"><i class="pi pi-exclamation-triangle" /> {{ t('serverClient.insecure') }}</p>

      <div v-if="status.announcement" class="mh-card announce">
        <i class="pi pi-megaphone" />
        <div>
          <strong>{{ t('serverClient.announcement') }}</strong>
          <div class="pre">{{ status.announcement }}</div>
        </div>
      </div>

      <div class="mh-field space">
        <label for="srv-space">{{ t('serverClient.space') }}</label>
        <Select v-if="spaceOptions.length" input-id="srv-space" :model-value="status.activeSpaceId" :options="spaceOptions" option-label="label" option-value="value" @update:model-value="setSpace" />
        <p v-else class="mh-hint">{{ t('serverClient.noSpace') }}</p>
        <p v-if="spaceOptions.length" class="mh-hint">{{ t('serverClient.spaceHint') }}</p>
      </div>

      <div v-if="status.suggestions.length" class="mh-card suggestions">
        <strong>{{ t('serverClient.suggestions') }}</strong>
        <p class="mh-hint">{{ t('serverClient.suggestionsHint') }}</p>
        <div v-for="s in status.suggestions" :key="s.id" class="suggestion">
          <div class="s-text">
            <div class="s-title">{{ s.title }}</div>
            <div class="mh-hint pre">{{ s.content }}</div>
          </div>
          <div class="mh-row">
            <Button size="small" :label="t('serverClient.share')" icon="pi pi-share-alt" :disabled="!online" @click="shareSuggestion(s.id)" />
            <Button size="small" :label="t('serverClient.dismiss')" severity="secondary" text @click="dismiss(s.id)" />
          </div>
        </div>
      </div>

      <h3 class="mh-section-title">{{ t('serverClient.policy') }}</h3>
      <div class="mh-card policy">
        <p v-if="!hasPolicy" class="mh-muted">{{ t('serverClient.noPolicy') }}</p>
        <ul v-else>
          <li><i class="pi pi-key" /> {{ t(`serverClient.keyModes.${status.policy?.keyMode ?? 'both'}`) }} · {{ t('serverClient.sharedProviders', { count: status.sharedProviders }) }}</li>
          <li v-if="status.policy?.permissionPolicy"><i class="pi pi-shield" /> {{ t(status.policy.permissionPolicy.mode === 'forced' ? 'serverClient.permissionForced' : 'serverClient.permissionDefault', { value: policyLabel(status.policy.permissionPolicy.value) }) }}</li>
          <li v-if="status.policy?.rules.length"><i class="pi pi-list" /> {{ t('serverClient.rules', { count: status.policy.rules.length }) }}</li>
          <li v-if="forced.length">
            <i class="pi pi-lock" /> {{ t('serverClient.forcedSkills') }} :
            <span v-for="([id, v], i) in forced" :key="id">{{ i ? ', ' : '' }}{{ skillName(id) }} ({{ v === 'forced-on' ? t('serverClient.on') : t('serverClient.off') }})</span>
          </li>
          <li v-if="proposed.length">
            <i class="pi pi-lightbulb" /> {{ t('serverClient.defaultSkills') }} :
            <span v-for="([id, v], i) in proposed" :key="id">{{ i ? ', ' : '' }}{{ skillName(id) }} ({{ v === 'default-on' ? t('serverClient.on') : t('serverClient.off') }})</span>
          </li>
        </ul>
      </div>

      <template v-if="online">
        <h3 class="mh-section-title">{{ t('serverClient.knowledge') }}</h3>
        <p class="mh-hint">{{ t('serverClient.knowledgeHint') }}</p>
        <InputText v-model="query" :placeholder="t('serverClient.knowledgeSearch')" size="small" class="search" />
        <div class="mh-card kb">
          <template v-if="hits">
            <p v-if="!hits.length" class="mh-muted">{{ t('serverClient.noResult') }}</p>
            <button v-for="(h, i) in hits" :key="i" type="button" class="kb-row" @click="open(h.root, h.path)">
              <i class="pi pi-file" />
              <span class="kb-path">{{ h.path }}<span v-if="h.line" class="mh-muted">:{{ h.line }}</span></span>
              <span class="mh-hint kb-snip">{{ h.snippet }}</span>
            </button>
          </template>
          <template v-else>
            <p v-if="!roots.some((r) => files(r).length)" class="mh-muted">{{ t('serverClient.knowledgeEmpty') }}</p>
            <div v-for="r in roots.filter((x) => files(x).length)" :key="r.id" class="kb-root">
              <div class="kb-label"><i class="pi pi-book" /> {{ r.label }}</div>
              <button v-for="e in files(r).slice(0, 200)" :key="e.path" type="button" class="kb-row" @click="open(r.id, e.path)">
                <i class="pi pi-file" />
                <span class="kb-path">{{ e.path }}</span>
              </button>
            </div>
          </template>
        </div>

        <h3 class="mh-section-title">{{ t('serverClient.memories') }}</h3>
        <div class="mh-card">
          <p v-if="!memories.length" class="mh-muted">{{ t('serverClient.memoriesEmpty') }}</p>
          <details v-for="m in memories" :key="m.id" class="memory">
            <summary>
              <strong>{{ m.title }}</strong> <span class="mh-hint">· {{ m.authorName }} · {{ new Date(m.updatedAt).toLocaleDateString() }}</span>
            </summary>
            <div class="pre">{{ m.content }}</div>
          </details>
        </div>
      </template>
    </template>

    <Dialog :visible="!!preview" :header="preview?.path ?? ''" modal :style="{ width: 'min(760px, 92vw)' }" @update:visible="(v: boolean) => !v && (preview = null)">
      <pre class="preview">{{ preview?.text }}</pre>
    </Dialog>
  </div>
</template>

<style scoped>
.server {
  max-width: 780px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.intro {
  margin: 0;
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 14px;
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.head-main {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.actions {
  flex-wrap: wrap;
  align-self: flex-start;
}
.dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  margin-top: 6px;
  flex: none;
  background: var(--mh-muted);
}
.dot.online {
  background: #16a34a;
}
.dot.offline,
.dot.connecting {
  background: #d97706;
}
.dot.error,
.dot.incompatible {
  background: #dc2626;
}
.ok {
  color: #16a34a;
}
.warn {
  margin: 0;
  font-size: 12.5px;
  color: color-mix(in srgb, #d97706 80%, var(--mh-text));
}
.err {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: #dc2626;
}
.announce {
  display: flex;
  gap: 12px;
  border-color: color-mix(in srgb, var(--mh-accent) 45%, var(--mh-border));
  background: color-mix(in srgb, var(--mh-accent) 7%, var(--mh-surface));
}
.announce > .pi {
  color: var(--mh-accent);
  margin-top: 3px;
}
.pre {
  white-space: pre-wrap;
}
.space {
  margin: 0;
}
.policy ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.policy .pi {
  color: var(--mh-muted);
  margin-right: 4px;
}
.suggestions {
  border-color: color-mix(in srgb, var(--mh-accent) 45%, var(--mh-border));
}
.suggestion {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--mh-border);
  align-items: center;
}
.s-title {
  font-weight: 600;
}
.search {
  max-width: 360px;
}
.kb {
  max-height: 320px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kb-label {
  font-weight: 600;
  margin: 6px 0 4px;
}
.kb-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  border: none;
  background: none;
  text-align: left;
  padding: 4px 6px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--mh-text);
  font: inherit;
  min-width: 0;
}
.kb-row:hover {
  background: var(--mh-hover);
}
.kb-row .pi {
  color: var(--mh-muted);
}
.kb-path {
  white-space: nowrap;
}
.kb-snip {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.memory {
  padding: 8px 0;
  border-bottom: 1px solid var(--mh-border);
}
.memory:last-child {
  border-bottom: 0;
}
.memory summary {
  cursor: pointer;
}
.memory .pre {
  margin-top: 6px;
}
.preview {
  white-space: pre-wrap;
  font-family: var(--mh-font-mono);
  font-size: 12.5px;
  margin: 0;
  max-height: 60vh;
  overflow: auto;
}
@media (max-width: 640px) {
  .grid2 {
    grid-template-columns: 1fr;
  }
}
</style>
