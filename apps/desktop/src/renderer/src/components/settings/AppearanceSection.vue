<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import Select from 'primevue/select';
import SelectButton from 'primevue/selectbutton';
import Slider from 'primevue/slider';
import Tag from 'primevue/tag';
import type { Settings } from '@monolith/contracts';
import InputText from 'primevue/inputtext';
import Button from 'primevue/button';
import { useToast } from 'primevue/usetoast';
import { useConfirm } from 'primevue/useconfirm';
import { computed, ref } from 'vue';
import { MAX_CUSTOM_THEMES, sanitizeCustomTheme, type CustomTheme, type ThemeExport } from '@monolith/contracts';
import { FONT_CHOICES, MONO_CHOICES, THEMES, allThemes, copyTheme, findTheme, variantOf, type ThemeDefinition } from '../../theme/themes.ts';
import { host } from '../../api.ts';
import ThemeEditor from './ThemeEditor.vue';

const props = defineProps<{ draft: Settings }>();
const toast = useToast();
const confirm = useConfirm();
const backgrounds = ['none', 'gradient', 'aurora', 'particles'] as const;
function pickLogo(key: 'logoLight' | 'logoDark', e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  if (file.size > 256 * 1024 || !/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) {
    toast.add({ severity: 'warn', summary: t('settings.appearanceExtra.logoHint'), life: 4000 });
    return;
  }
  const reader = new FileReader();
  reader.onload = () => (props.draft.appearance[key] = String(reader.result));
  reader.readAsDataURL(file);
}
const { t, locale } = useI18n();

const modes = ['system', 'light', 'dark'] as const;
const densities = ['compact', 'comfortable'] as const;
const titleBars = ['custom', 'system'] as const;
type BubbleKey = 'userBubble' | 'assistantBubble' | 'toolBubble';
const bubbles: BubbleKey[] = ['userBubble', 'assistantBubble', 'toolBubble'];

const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
/** Accent affiché lorsque l'accent personnalisé est vide : celui du thème choisi. */
function themeAccent(): string {
  const a = props.draft.appearance;
  const wantDark = a.mode === 'dark' || (a.mode === 'system' && prefersDark);
  return variantOf(findTheme(a.theme, a.customThemes), wantDark).tokens.accent;
}

// ---------- Thèmes personnalisés ----------
const themes = computed(() => allThemes(props.draft.appearance.customThemes));
const current = computed(() => findTheme(props.draft.appearance.theme, props.draft.appearance.customThemes));
/** Thème personnalisé sélectionné : modifié en place dans le brouillon (aperçu en direct). */
const editing = computed(() => props.draft.appearance.customThemes.find((x) => x.id === props.draft.appearance.theme) ?? null);
const themeName = (th: ThemeDefinition) => th.name[locale.value === 'fr' ? 'fr' : 'en'];

function addTheme(theme: CustomTheme): boolean {
  if (props.draft.appearance.customThemes.length >= MAX_CUSTOM_THEMES) {
    toast.add({ severity: 'warn', summary: t('settings.appearance.themeEditor.importFull', { max: MAX_CUSTOM_THEMES }), life: 5000 });
    return false;
  }
  props.draft.appearance.customThemes.push(theme);
  props.draft.appearance.theme = theme.id;
  return true;
}
function createTheme(source: ThemeDefinition = current.value) {
  addTheme(copyTheme(source, t('settings.appearance.themeEditor.copyOf', { name: themeName(source) })));
}
function deleteTheme(theme: CustomTheme) {
  confirm.require({
    header: t('settings.appearance.themeEditor.delete'),
    message: t('settings.appearance.themeEditor.deleteConfirm', { name: theme.name }),
    icon: 'pi pi-trash',
    rejectProps: { label: t('common.cancel'), severity: 'secondary', outlined: true },
    acceptProps: { label: t('common.delete'), severity: 'danger' },
    accept: () => {
      const list = props.draft.appearance.customThemes;
      const i = list.findIndex((x) => x.id === theme.id);
      if (i !== -1) list.splice(i, 1);
      if (props.draft.appearance.theme === theme.id) props.draft.appearance.theme = THEMES[0]!.id;
    },
  });
}
async function exportTheme(theme: CustomTheme) {
  const { id: _id, ...rest } = theme;
  const data: ThemeExport = { format: 'monolith-theme', version: 1, theme: rest };
  const slug = theme.name.normalize('NFD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'theme';
  try {
    const path = await host.saveTextFile(`${slug}.monolith-theme.json`, JSON.stringify(data, null, 2), [{ name: 'Monolith theme', extensions: ['json'] }]);
    if (path) toast.add({ severity: 'success', summary: t('settings.appearance.themeEditor.exported'), detail: path, life: 5000 });
  } catch (e) {
    toast.add({ severity: 'error', summary: String(e), life: 5000 });
  }
}
const importInput = ref<HTMLInputElement | null>(null);
function importTheme(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  const invalid = () => toast.add({ severity: 'error', summary: t('settings.appearance.themeEditor.importInvalid'), life: 5000 });
  if (file.size > 200_000) return invalid();
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result)) as Partial<ThemeExport> & Record<string, unknown>;
      const raw = (parsed.format === 'monolith-theme' ? parsed.theme : parsed) as Record<string, unknown> | undefined;
      const base = THEMES[0]!;
      const theme = sanitizeCustomTheme({ ...raw, id: copyTheme(base, '').id }, { light: base.light, dark: base.dark });
      if (!theme) return invalid();
      if (addTheme(theme)) toast.add({ severity: 'success', summary: t('settings.appearance.themeEditor.importDone', { name: theme.name }), life: 4000 });
    } catch {
      invalid();
    }
  };
  reader.readAsText(file);
}
/** Police : nom traduit pour les choix proposés, nom saisi pour une police installée. */
const fontLabel = (f: string) => (FONT_CHOICES.includes(f) ? t(`settings.appearance.fontNames.${f}`) : f);
const monoLabel = (f: string) => (MONO_CHOICES.includes(f) ? t(`settings.appearance.monoNames.${f}`) : f);

function setColor(key: 'accent' | BubbleKey, e: Event) {
  props.draft.appearance[key] = (e.target as HTMLInputElement).value;
}
</script>

<template>
  <p class="mh-hint preview"><i class="pi pi-eye" /> {{ t('settings.appearance.previewHint') }}</p>

  <div class="mh-field">
    <span class="mh-label">{{ t('settings.appearance.mode') }}</span>
    <SelectButton v-model="draft.appearance.mode" :options="[...modes]" :option-label="(m: string) => t(`settings.appearance.modes.${m}`)" :allow-empty="false" :aria-label="t('settings.appearance.mode')" />
  </div>

  <div class="mh-field">
    <span class="mh-label">{{ t('settings.appearance.theme') }}</span>
    <div class="themes" role="radiogroup" :aria-label="t('settings.appearance.theme')">
      <button v-for="th in themes" :key="th.id" type="button" role="radio" :aria-checked="draft.appearance.theme === th.id" class="theme" :class="{ selected: draft.appearance.theme === th.id }" @click="draft.appearance.theme = th.id">
        <span v-for="v in [th.dark, th.light].filter((x) => !!x)" :key="v!.bg" class="swatch" :style="{ background: v!.bg, borderColor: v!.border }">
          <span class="bar" :style="{ background: v!.sidebar }" />
          <span class="dot" :style="{ background: v!.accent }" />
        </span>
        <span class="theme-name">{{ themeName(th) }}</span>
        <span v-if="th.custom" class="theme-badge">{{ t('settings.appearance.themeEditor.custom') }}</span>
      </button>
    </div>
    <div class="mh-row wrap theme-actions">
      <Button :label="t('settings.appearance.themeEditor.create')" icon="pi pi-plus" size="small" severity="secondary" outlined v-tooltip.top="t('settings.appearance.themeEditor.createHint')" @click="createTheme()" />
      <Button :label="t('settings.appearance.themeEditor.import')" icon="pi pi-upload" size="small" severity="secondary" text @click="importInput?.click()" />
      <input ref="importInput" type="file" accept="application/json,.json" hidden @change="importTheme" />
    </div>
    <ThemeEditor v-if="editing" :key="editing.id" :theme="editing" :appearance="draft.appearance" @duplicate="createTheme(current)" @export="exportTheme(editing)" @delete="deleteTheme(editing)" />
    <div v-else class="builtin-note">
      <p class="mh-hint">{{ t('settings.appearance.themeEditor.builtinHint') }}</p>
      <Button :label="t('settings.appearance.themeEditor.customize')" icon="pi pi-sliders-h" size="small" @click="createTheme(current)" />
    </div>
  </div>

  <div class="mh-field">
    <label for="accent">{{ t('settings.appearance.accent') }}</label>
    <div class="mh-row">
      <input id="accent" type="color" :value="draft.appearance.accent ?? themeAccent()" class="color" @input="setColor('accent', $event)" />
      <button v-if="draft.appearance.accent" type="button" class="link" @click="draft.appearance.accent = null">{{ t('settings.appearance.accentReset') }}</button>
      <span v-else class="mh-hint">{{ t('settings.appearance.accentReset') }}</span>
    </div>
  </div>

  <h3 class="mh-section-title">{{ t('settings.appearance.fonts') }}</h3>
  <div class="grid">
    <div class="mh-field">
      <label for="f-ui">{{ t('settings.appearance.uiFont') }}</label>
      <Select input-id="f-ui" v-model="draft.appearance.uiFont" :options="FONT_CHOICES" :option-label="fontLabel" editable />
    </div>
    <div class="mh-field">
      <label for="f-in">{{ t('settings.appearance.inputFont') }}</label>
      <Select input-id="f-in" v-model="draft.appearance.inputFont" :options="FONT_CHOICES" :option-label="fontLabel" editable />
    </div>
    <div class="mh-field">
      <label for="f-re">{{ t('settings.appearance.replyFont') }}</label>
      <Select input-id="f-re" v-model="draft.appearance.replyFont" :options="FONT_CHOICES" :option-label="fontLabel" editable />
    </div>
    <div class="mh-field">
      <label for="f-mono">{{ t('settings.appearance.monoFont') }}</label>
      <Select input-id="f-mono" v-model="draft.appearance.monoFont" :options="MONO_CHOICES" :option-label="monoLabel" editable />
    </div>
  </div>

  <p class="mh-hint fonts-hint">{{ t('settings.appearance.customFont') }}</p>

  <div class="grid">
    <div class="mh-field">
      <label :id="'lbl-size'">{{ t('settings.appearance.readingSize') }} — {{ draft.appearance.readingSize }} px</label>
      <Slider v-model="draft.appearance.readingSize" :min="11" :max="24" :step="1" aria-labelledby="lbl-size" />
    </div>
    <div class="mh-field">
      <label :id="'lbl-zoom'">{{ t('settings.appearance.zoom') }} — {{ Math.round(draft.appearance.zoom * 100) }} %</label>
      <Slider v-model="draft.appearance.zoom" :min="0.7" :max="1.6" :step="0.05" aria-labelledby="lbl-zoom" />
    </div>
  </div>

  <div class="mh-field">
    <span class="mh-label">{{ t('settings.appearance.density') }}</span>
    <SelectButton v-model="draft.appearance.density" :options="[...densities]" :option-label="(d: string) => t(`settings.appearance.densities.${d}`)" :allow-empty="false" :aria-label="t('settings.appearance.density')" />
  </div>

  <h3 class="mh-section-title">{{ t('settings.appearance.bubbles') }}</h3>
  <div class="bubbles">
    <div v-for="b in bubbles" :key="b" class="mh-row bubble">
      <input :id="b" type="color" :value="draft.appearance[b] ?? '#888888'" class="color" @input="setColor(b, $event)" />
      <label :for="b">{{ t(`settings.appearance.${b}`) }}</label>
      <button v-if="draft.appearance[b]" type="button" class="link" @click="draft.appearance[b] = null">{{ t('settings.appearance.bubbleDefault') }}</button>
      <span v-else class="mh-hint">{{ t('settings.appearance.bubbleDefault') }}</span>
    </div>
  </div>

  <h3 class="mh-section-title">{{ t('settings.appearance.titleBar') }}</h3>
  <div class="mh-row wrap">
    <SelectButton v-model="draft.appearance.titleBar" :options="[...titleBars]" :option-label="(m: string) => t(`settings.appearance.titleBars.${m}`)" :allow-empty="false" :aria-label="t('settings.appearance.titleBar')" />
    <Tag severity="secondary" icon="pi pi-replay" :value="t('settings.appearance.restartRequired')" />
  </div>

  <h3 class="mh-section-title">{{ t('settings.appearanceExtra.branding') }}</h3>
  <div class="mh-field">
    <label for="app-name">{{ t('settings.appearanceExtra.appName') }}</label>
    <InputText id="app-name" v-model="draft.appearance.appName" maxlength="40" placeholder="Monolith Harness" />
  </div>
  <div class="mh-row wrap logos">
    <div v-for="k in (['logoLight', 'logoDark'] as const)" :key="k" class="logo-box" :class="k">
      <span class="mh-label">{{ t(`settings.appearanceExtra.${k}`) }}</span>
      <img v-if="draft.appearance[k]" :src="draft.appearance[k]!" alt="" />
      <div class="mh-row">
        <label class="p-button p-button-sm p-button-secondary p-button-outlined pick">{{ t('settings.appearanceExtra.chooseLogo') }}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="pickLogo(k, $event)" /></label>
        <Button v-if="draft.appearance[k]" :label="t('settings.appearanceExtra.removeLogo')" size="small" text @click="draft.appearance[k] = null" />
      </div>
    </div>
  </div>
  <p class="mh-hint">{{ t('settings.appearanceExtra.logoHint') }}</p>
  <div class="mh-field">
    <label for="app-bg">{{ t('settings.appearanceExtra.background') }}</label>
    <Select input-id="app-bg" v-model="draft.appearance.backgroundAnimation" :options="backgrounds.map((v) => ({ value: v, label: t(`settings.appearanceExtra.backgrounds.${v}`) }))" option-label="label" option-value="value" />
    <p class="mh-hint">{{ t('settings.appearanceExtra.backgroundHint') }}</p>
  </div>
</template>

<style scoped>
.logos {
  gap: 16px;
}
.logo-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  min-width: 220px;
}
.logo-box.logoLight {
  background: #f7f7f8;
  color: #1b1b1f;
}
.logo-box.logoDark {
  background: #111214;
  color: #e6e6e8;
}
.logo-box img {
  max-height: 48px;
  max-width: 160px;
  object-fit: contain;
}
.pick {
  cursor: pointer;
}

.preview {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -6px 0 16px;
}
.themes {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.theme {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  border: 1px solid var(--mh-border);
  background: var(--mh-surface);
  border-radius: var(--mh-radius);
  padding: 8px;
  cursor: pointer;
  min-width: 150px;
}
.theme.selected {
  outline: 2px solid var(--mh-accent);
  outline-offset: 1px;
}
.theme > .swatch {
  position: relative;
  display: block;
  width: 64px;
  height: 40px;
  border-radius: 6px;
  border: 1px solid;
  overflow: hidden;
}
.theme {
  flex-direction: row;
  flex-wrap: wrap;
}
.theme-name {
  width: 100%;
  font-weight: 550;
  font-size: 13px;
  text-align: left;
}
.swatch .bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 18px;
}
.swatch .dot {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
}
.theme-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--mh-accent) 16%, transparent);
  color: var(--mh-accent);
}
.theme-actions {
  margin-top: 10px;
  gap: 6px;
}
.builtin-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-top: 10px;
}
.builtin-note .mh-hint {
  flex: 1 1 260px;
  margin: 0;
}
.fonts-hint {
  margin-top: -4px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 0 18px;
}
.color {
  width: 40px;
  height: 30px;
  padding: 0 2px;
  border: 1px solid var(--mh-border);
  border-radius: 6px;
  background: var(--mh-surface);
  cursor: pointer;
}
.link {
  border: 0;
  background: transparent;
  color: var(--mh-accent);
  cursor: pointer;
  padding: 2px 4px;
}
.bubbles {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bubble label {
  min-width: 110px;
}
.wrap {
  flex-wrap: wrap;
}
</style>
