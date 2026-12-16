<script setup lang="ts">
import { modelName } from '@monolith/contracts';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import RadioButton from 'primevue/radiobutton';
import Select from 'primevue/select';
import InputText from 'primevue/inputtext';
import Button from 'primevue/button';
import Tag from 'primevue/tag';
import { useToast } from 'primevue/usetoast';
import { PERMISSION_POLICIES, effectiveValidator, type PermissionDecisionLog, type PermissionRule, type Settings } from '@monolith/contracts';
import { askFirstUse } from '../../lib/first-use.ts';
import LocalAiInstall from '../LocalAiInstall.vue';
import { api, errorMessage } from '../../api.ts';
import { serverLock, store } from '../../stores/app.ts';

const props = defineProps<{ draft: Settings }>();
const { t } = useI18n();
const toast = useToast();
const rules = ref<PermissionRule[]>([]);
const history = ref<PermissionDecisionLog[]>([]);
const form = reactive({ scope: 'global' as 'global' | 'project', projectId: null as number | null, tool: '*', family: '*', resource: '', decision: 'allow' as 'allow' | 'deny' | 'ask' });

async function load() {
  [rules.value, history.value] = await Promise.all([api.call('permissions.rules', {}), api.call('permissions.history', { limit: 100 })]);
}
onMounted(load);
const fail = (e: unknown) => toast.add({ severity: 'error', summary: errorMessage(e), life: 6000 });

async function addRule() {
  try {
    await api.call('permissions.addRule', { scope: form.scope, projectId: form.scope === 'project' ? form.projectId : null, conversationId: null, tool: form.tool || '*', family: form.family || '*', resource: form.resource, decision: form.decision });
    form.resource = '';
    await load();
  } catch (e) {
    fail(e);
  }
}
async function removeRule(id: number) {
  await api.call('permissions.removeRule', { id }).catch(fail);
  await load();
}
const projectName = (id: number | null) => store.projects.find((p) => p.id === id)?.name ?? '?';
const severity = (d: string) => (d === 'allow' ? 'success' : d === 'deny' ? 'danger' : 'warn');

// Validateur du mode Automatique : connexion compatible (pas d'agent externe) et modèle activé.
const validatorProviders = computed(() => store.providers.filter((p) => p.enabled && p.kind !== 'acp').map((p) => ({ label: p.name, value: p.id })));
const validatorModels = computed(() => (store.providers.find((p) => p.id === props.draft.permissions.validatorProviderId)?.models ?? []).filter((m) => m.enabled).map((m) => ({ label: modelName(m), value: m.id })));
function setValidatorProvider(id: number | null) {
  props.draft.permissions.validatorProviderId = id;
  props.draft.permissions.validatorModel = id === null ? null : (validatorModels.value[0]?.value ?? null);
}
const validatorKind = computed({
  get: () => effectiveValidator(props.draft.permissions),
  set: (v) => (props.draft.permissions.validator = v),
});
// Automatique sans validateur : demande de première utilisation (comme la v1) ; Annuler rétablit la politique.
watch(
  () => props.draft.permissions.policy,
  async (policy, previous) => {
    if (policy !== 'auto' || effectiveValidator(props.draft.permissions) !== 'none') return;
    const r = await askFirstUse('validator');
    if (r) Object.assign(props.draft.permissions, r.permissions);
    else props.draft.permissions.policy = previous ?? 'rules';
  },
);
</script>

<template>
  <fieldset class="mh-field plain">
    <legend class="mh-label">{{ t('permissionsSettings.policy') }} <span v-if="serverLock('permissions.policy')" class="mh-hint"><i class="pi pi-lock mh-lock" /> {{ t('serverClient.locked') }}</span></legend>
    <div v-for="p in PERMISSION_POLICIES" :key="p" class="radio">
      <RadioButton v-model="draft.permissions.policy" :input-id="`pol-${p}`" :value="p" :disabled="serverLock('permissions.policy')" />
      <label :for="`pol-${p}`">
        <strong :class="{ danger: p === 'allow_all' }">{{ t(`permissionsSettings.policies.${p}`) }}</strong>
        <span class="mh-hint"> — {{ t(`permissionsSettings.policyHints.${p}`) }}</span>
      </label>
    </div>
    <p v-if="draft.permissions.policy === 'allow_all'" class="warn-box" role="alert">{{ t('permissionsSettings.allowAllWarning') }}</p>
  </fieldset>

  <h3 class="mh-section-title">{{ t('permissionsSettings.validator') }}</h3>
  <p class="mh-hint">{{ t('permissionsSettings.validatorHint') }}</p>
  <div class="kinds" role="radiogroup" :aria-label="t('permissionsSettings.validator')">
    <div v-for="k in ['none', 'lancet', 'model'] as const" :key="k" class="radio">
      <RadioButton v-model="validatorKind" :input-id="`valk-${k}`" :value="k" />
      <label :for="`valk-${k}`">{{ t(`permissionsSettings.validatorKinds.${k}`) }}</label>
    </div>
  </div>
  <div v-if="validatorKind === 'lancet'" class="sub">
    <p class="mh-hint">{{ t('permissionsSettings.lancetHint') }}</p>
    <LocalAiInstall component="lancet" />
  </div>
  <div v-if="validatorKind === 'model'" class="mh-row wrap sub">
    <div class="mh-field">
      <label for="val-prov">{{ t('permissionsSettings.validatorProvider') }}</label>
      <Select input-id="val-prov" :aria-label="t('permissionsSettings.validatorProvider')" :model-value="draft.permissions.validatorProviderId" :options="validatorProviders" option-label="label" option-value="value" :placeholder="t('firstUse.chooseProvider')" class="pick" @update:model-value="setValidatorProvider" />
    </div>
    <div v-if="draft.permissions.validatorProviderId !== null" class="mh-field">
      <label for="val-model">{{ t('permissionsSettings.validatorModel') }}</label>
      <Select input-id="val-model" :aria-label="t('permissionsSettings.validatorModel')" v-model="draft.permissions.validatorModel" :options="validatorModels" option-label="label" option-value="value" class="pick" />
    </div>
  </div>
  <p v-if="draft.permissions.policy === 'auto' && validatorKind === 'none'" class="mh-hint warn">{{ t('permissionsSettings.validatorMissing') }}</p>

  <div class="mh-row between">
    <h3 class="mh-section-title">{{ t('permissionsSettings.rules') }}</h3>
    <span class="mh-badge-immediate"><i class="pi pi-bolt" />{{ t('common.immediate') }}</span>
  </div>
  <p class="mh-hint">{{ t('permissionsSettings.rulesHint') }}</p>
  <table class="rules">
    <thead>
      <tr><th>{{ t('permissionsSettings.decision') }}</th><th>{{ t('permissionsSettings.scope') }}</th><th>{{ t('permissionsSettings.tool') }}</th><th>{{ t('permissionsSettings.family') }}</th><th>{{ t('permissionsSettings.resource') }}</th><th /></tr>
    </thead>
    <tbody>
      <tr v-for="r in rules" :key="r.id">
        <td><Tag :severity="severity(r.decision)" :value="t(`permissionsSettings.decisions.${r.decision}`)" /></td>
        <td>{{ r.scope === 'project' ? `${t('permissionsSettings.scopes.project')} « ${projectName(r.projectId)} »` : t(`permissionsSettings.scopes.${r.scope}`) }}</td>
        <td><code>{{ r.tool }}</code></td>
        <td><code>{{ r.family }}</code></td>
        <td><code>{{ r.resource || '*' }}</code></td>
        <td><button type="button" class="mh-icon-btn" :aria-label="t('common.delete')" @click="removeRule(r.id)"><i class="pi pi-trash" /></button></td>
      </tr>
      <tr v-if="rules.length === 0"><td colspan="6" class="mh-hint">{{ t('permissionsSettings.noRules') }}</td></tr>
    </tbody>
  </table>
  <div class="add">
    <Select v-model="form.decision" :options="['allow', 'ask', 'deny']" :option-label="(d: string) => t(`permissionsSettings.decisions.${d}`)" :aria-label="t('permissionsSettings.decision')" size="small" />
    <Select v-model="form.scope" :options="['global', 'project']" :option-label="(d: string) => t(`permissionsSettings.scopes.${d}`)" :aria-label="t('permissionsSettings.scope')" size="small" />
    <Select v-if="form.scope === 'project'" v-model="form.projectId" :options="store.projects" option-label="name" option-value="id" :placeholder="t('project.name')" size="small" />
    <InputText v-model="form.tool" :placeholder="t('permissionsSettings.tool')" size="small" class="w" />
    <InputText v-model="form.family" :placeholder="t('permissionsSettings.family')" size="small" class="w" />
    <InputText v-model="form.resource" :placeholder="t('permissionsSettings.resourcePlaceholder')" size="small" class="w2" />
    <Button :label="t('common.add')" icon="pi pi-plus" size="small" :disabled="form.scope === 'project' && form.projectId === null" @click="addRule" />
  </div>

  <h3 class="mh-section-title">{{ t('permissionsSettings.history') }}</h3>
  <table class="rules">
    <tbody>
      <tr v-for="h in history" :key="h.id">
        <td class="mh-hint">{{ new Date(h.createdAt).toLocaleString() }}</td>
        <td><Tag :severity="severity(h.decision)" :value="t(`permissionsSettings.decisions.${h.decision}`)" /></td>
        <td><code>{{ h.tool }}</code></td>
        <td class="target"><code>{{ h.target ?? '' }}</code></td>
        <td class="mh-hint">{{ t(`tools.sources.${h.source}`) }}{{ h.scope ? ` · ${t(`tools.scopes.${h.scope}`)}` : '' }}</td>
      </tr>
      <tr v-if="history.length === 0"><td class="mh-hint">{{ t('permissionsSettings.noHistory') }}</td></tr>
    </tbody>
  </table>
</template>

<style scoped>
.danger {
  color: var(--mh-warning);
}
.warn-box {
  margin: 8px 0 0;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--mh-warning) 50%, transparent);
  border-radius: var(--mh-radius-sm);
  background: color-mix(in srgb, var(--mh-warning) 12%, transparent);
  color: var(--mh-warning);
}
.warn {
  color: var(--mh-warning);
}
.wrap {
  flex-wrap: wrap;
  gap: 18px;
}
.pick {
  min-width: 240px;
}
.kinds {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 22px;
  margin: 6px 0 8px;
}
.sub {
  margin: 4px 0 8px 4px;
}
.plain {
  border: 0;
  padding: 0;
  margin: 0 0 18px;
}
.radio {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 0;
}
.rules {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  margin-bottom: 10px;
}
.rules th {
  text-align: left;
  color: var(--mh-muted);
  font-weight: 600;
  padding: 4px 6px;
}
.rules td {
  padding: 4px 6px;
  border-top: 1px solid var(--mh-border);
}
.target code {
  display: inline-block;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
code {
  font-family: var(--mh-font-mono);
}
.add {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.w {
  width: 120px;
}
.w2 {
  width: 200px;
}
</style>
