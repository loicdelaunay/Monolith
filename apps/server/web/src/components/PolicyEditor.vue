<script setup lang="ts">
import { computed } from 'vue';
import Select from 'primevue/select';
import InputText from 'primevue/inputtext';
import Button from 'primevue/button';
import Checkbox from 'primevue/checkbox';
import skills from 'virtual:skills';
import type { KeyMode, PermissionPolicy, PolicyRule, ServerPolicy, SkillPolicy } from '@monolith/contracts';

export interface ModelChoice {
  id: number;
  name: string;
  kind: string;
  enabled: boolean;
  models: { id: string; label: string }[];
}

const props = defineProps<{ modelValue: ServerPolicy; level: 'space' | 'user'; providers: ModelChoice[] }>();
const emit = defineEmits<{ 'update:modelValue': [ServerPolicy] }>();

const p = computed(() => props.modelValue);
const update = (patch: Partial<ServerPolicy>) => emit('update:modelValue', { ...p.value, ...patch });

const inherit = props.level === 'user';
const skillIds = skills.map((s) => s.id);
const skillName = (id: string) => skills.find((s) => s.id === id)?.name ?? id;
const skillDesc = (id: string) => skills.find((s) => s.id === id)?.desc ?? '';

const FREE = 'free';
const skillOptions = [
  { label: inherit ? 'Comme l’espace' : 'Libre', value: FREE },
  { label: 'Activé par défaut', value: 'default-on' },
  { label: 'Désactivé par défaut', value: 'default-off' },
  { label: 'Imposé : activé', value: 'forced-on' },
  { label: 'Imposé : désactivé', value: 'forced-off' },
];

function setSkill(id: string, value: SkillPolicy | typeof FREE | null): void {
  const skills = { ...p.value.skills };
  if (value && value !== FREE) skills[id] = value;
  else delete skills[id];
  update({ skills });
}

function setAll(value: SkillPolicy | null): void {
  const skills: Record<string, SkillPolicy> = {};
  if (value) for (const id of skillIds) skills[id] = value;
  update({ skills });
}

const keyOptions = [
  ...(inherit ? [{ label: 'Comme l’espace', value: FREE }] : []),
  { label: 'Clés partagées du serveur et clés personnelles', value: 'both' },
  { label: 'Clés partagées du serveur seulement', value: 'shared' },
  { label: 'Clés personnelles seulement', value: 'own' },
];

const policyNames: Record<PermissionPolicy, string> = { deny_all: 'Refuser tout', ask: 'Demander', rules: 'Selon les règles', auto: 'Automatique (validateur)', allow_all: 'Autoriser tout' };
const permissionValues = (Object.keys(policyNames) as PermissionPolicy[]).map((v) => ({ label: policyNames[v], value: v }));
const permissionModes = [
  { label: inherit ? 'Comme l’espace' : 'Libre', value: FREE },
  { label: 'Proposée (modifiable)', value: 'default' },
  { label: 'Imposée', value: 'forced' },
];

function setPermissionMode(mode: 'forced' | 'default' | typeof FREE): void {
  update({ permissionPolicy: mode !== FREE ? { mode, value: p.value.permissionPolicy?.value ?? 'ask' } : null });
}

// Modèles : null = comme l'espace (utilisateur) ou tous (espace) ; sinon la sélection.
const modelMode = computed(() => (p.value.models === null ? 'inherit' : p.value.models.includes('*') ? 'all' : 'some'));
const modelModes = computed(() => [
  ...(inherit ? [{ label: 'Comme l’espace', value: 'inherit' }] : [{ label: 'Tous les modèles partagés', value: 'inherit' }]),
  ...(inherit ? [{ label: 'Tous les modèles partagés', value: 'all' }] : []),
  { label: 'Une sélection', value: 'some' },
]);

function setModelMode(mode: string): void {
  update({ models: mode === 'inherit' ? null : mode === 'all' ? ['*'] : (p.value.models ?? []).filter((m) => m !== '*') });
}

const selected = computed(() => new Set(p.value.models ?? []));
function toggleModel(key: string, on: boolean): void {
  const set = new Set((p.value.models ?? []).filter((m) => m !== '*'));
  if (on) set.add(key);
  else set.delete(key);
  update({ models: [...set] });
}

const FAMILIES = ['*', 'terminal', 'edit', 'sources', 'web', 'git', 'browser', 'python', 'memory', 'rag', 'file_index', 'media', 'images', 'vision', 'assets', 'skills', 'desktop', 'mcp', 'questions', 'actions', 'planning', 'info'];
const decisions = [
  { label: 'Refuser', value: 'deny' },
  { label: 'Demander', value: 'ask' },
  { label: 'Autoriser', value: 'allow' },
];

function setRule(i: number, patch: Partial<PolicyRule>): void {
  const rules = p.value.rules.map((r, j) => (j === i ? { ...r, ...patch } : r));
  update({ rules });
}
</script>

<template>
  <div class="policy">
    <section>
      <h3>Modèles et clés</h3>
      <p class="muted small">Les clés partagées restent sur le serveur : les postes passent par son relais, qui ajoute la clé et compte la consommation.</p>
      <div class="form-grid">
        <div class="field">
          <label>Clés utilisées</label>
          <Select :model-value="p.keyMode ?? (inherit ? FREE : 'both')" :options="keyOptions" option-label="label" option-value="value" @update:model-value="(v: KeyMode | typeof FREE) => update({ keyMode: v === FREE ? null : v })" />
        </div>
        <div class="field">
          <label>Modèles partagés proposés</label>
          <Select :model-value="modelMode" :options="modelModes" option-label="label" option-value="value" @update:model-value="setModelMode" />
        </div>
      </div>
      <div v-if="modelMode === 'some'" class="models">
        <div v-if="!providers.length" class="muted">Aucun fournisseur partagé : ajoutez-en dans « Fournisseurs partagés ».</div>
        <div v-for="prov in providers" :key="prov.id" class="prov">
          <label class="row prov-head">
            <Checkbox binary :model-value="selected.has(`${prov.id}:*`)" @update:model-value="(v: boolean) => toggleModel(`${prov.id}:*`, v)" />
            <strong>{{ prov.name }}</strong>
            <span class="muted small">tous ses modèles, y compris ceux ajoutés plus tard</span>
          </label>
          <div v-if="!selected.has(`${prov.id}:*`)" class="model-list">
            <label v-for="m in prov.models" :key="m.id" class="row model">
              <Checkbox binary :model-value="selected.has(`${prov.id}:${m.id}`)" @update:model-value="(v: boolean) => toggleModel(`${prov.id}:${m.id}`, v)" />
              <span>{{ m.label }}</span>
              <span class="mono muted">{{ m.id !== m.label ? m.id : '' }}</span>
            </label>
            <span v-if="!prov.models.length" class="muted small">Aucun modèle déclaré.</span>
          </div>
        </div>
      </div>
    </section>

    <section>
      <div class="card-head">
        <h3>Skills</h3>
        <div class="row">
          <span class="muted small">Tout mettre à :</span>
          <Button size="small" severity="secondary" text label="Libre" @click="setAll(null)" />
          <Button size="small" severity="secondary" text label="Imposé activé" @click="setAll('forced-on')" />
          <Button size="small" severity="secondary" text label="Imposé désactivé" @click="setAll('forced-off')" />
        </div>
      </div>
      <p class="muted small">« Par défaut » s’applique une fois quand l’utilisateur rejoint l’espace, puis il peut le changer. « Imposé » verrouille le réglage sur le poste.</p>
      <div class="skills">
        <div v-for="id in skillIds" :key="id" class="skill">
          <div class="skill-text">
            <div>{{ skillName(id) }}</div>
            <div class="muted small">{{ skillDesc(id) }}</div>
          </div>
          <Select :model-value="p.skills[id] ?? FREE" :options="skillOptions" option-label="label" option-value="value" class="skill-select" :class="{ set: !!p.skills[id] }" @update:model-value="(v: SkillPolicy | typeof FREE) => setSkill(id, v)" />
        </div>
      </div>
    </section>

    <section>
      <h3>Autorisations des outils</h3>
      <div class="form-grid">
        <div class="field">
          <label>Politique d’autorisation</label>
          <Select :model-value="p.permissionPolicy?.mode ?? FREE" :options="permissionModes" option-label="label" option-value="value" @update:model-value="setPermissionMode" />
        </div>
        <div v-if="p.permissionPolicy" class="field">
          <label>Valeur</label>
          <Select :model-value="p.permissionPolicy.value" :options="permissionValues" option-label="label" option-value="value" @update:model-value="(v: PermissionPolicy) => update({ permissionPolicy: { mode: p.permissionPolicy!.mode, value: v } })" />
        </div>
      </div>
      <div class="card-head">
        <div>
          <strong>Règles imposées</strong>
          <div class="muted small">Évaluées avant les règles du poste{{ inherit ? ', avant celles de l’espace' : '' }}. Exemple : famille « web », refuser ; ou outil « run_command », ressource « git push* », demander.</div>
        </div>
        <Button size="small" icon="pi pi-plus" label="Ajouter une règle" severity="secondary" @click="update({ rules: [...p.rules, { tool: '*', family: '*', resource: '', decision: 'deny' }] })" />
      </div>
      <div v-if="p.rules.length" class="table-wrap">
        <table class="plain">
          <thead>
            <tr><th>Outil</th><th>Famille</th><th>Ressource (motif)</th><th>Décision</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in p.rules" :key="i">
              <td><InputText :model-value="r.tool" size="small" class="w" @update:model-value="(v) => setRule(i, { tool: v || '*' })" /></td>
              <td><Select :model-value="r.family" :options="FAMILIES" editable size="small" class="w" @update:model-value="(v: string) => setRule(i, { family: v || '*' })" /></td>
              <td><InputText :model-value="r.resource" size="small" class="w" placeholder="toute ressource" @update:model-value="(v) => setRule(i, { resource: v ?? '' })" /></td>
              <td><Select :model-value="r.decision" :options="decisions" option-label="label" option-value="value" size="small" @update:model-value="(v: PolicyRule['decision']) => setRule(i, { decision: v })" /></td>
              <td><Button icon="pi pi-trash" text severity="danger" size="small" aria-label="Retirer la règle" @click="update({ rules: p.rules.filter((_, j) => j !== i) })" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.policy {
  display: flex;
  flex-direction: column;
  gap: 26px;
}
section h3 {
  margin-bottom: 4px;
}
section > p {
  margin: 0 0 12px;
}
.models {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.prov {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
}
.prov-head {
  cursor: pointer;
}
.model-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 6px 14px;
  margin-top: 10px;
  padding-left: 28px;
}
.model {
  cursor: pointer;
  flex-wrap: nowrap;
}
.skills {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
  gap: 0 24px;
}
.skill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.skill-text {
  min-width: 0;
}
.skill-select {
  width: 210px;
  flex: none;
}
.skill-select.set {
  border-color: var(--accent);
}
.w {
  width: 100%;
  min-width: 110px;
}
@media (max-width: 760px) {
  .skills {
    grid-template-columns: 1fr;
  }
  .skill-select {
    width: 170px;
  }
}
</style>
