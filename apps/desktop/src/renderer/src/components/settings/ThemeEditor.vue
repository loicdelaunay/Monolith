<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import InputText from 'primevue/inputtext';
import Button from 'primevue/button';
import SelectButton from 'primevue/selectbutton';
import ToggleSwitch from 'primevue/toggleswitch';
import Slider from 'primevue/slider';
import Textarea from 'primevue/textarea';
import { THEME_COLOR_GROUPS, THEME_STYLE_BOUNDS, isThemeColor, type CustomTheme, type Settings, type ThemeColorKey, type ThemeColors } from '@monolith/contracts';
import { THEMES } from '../../theme/themes.ts';

/**
 * Éditeur d'un thème personnalisé. Il modifie directement le thème dans le brouillon des réglages :
 * l'application l'affiche aussitôt (aperçu en direct), et l'aperçu intégré montre la variante en cours
 * de modification même quand l'application affiche l'autre.
 */
const props = defineProps<{ theme: CustomTheme; appearance: Settings['appearance'] }>();
const emit = defineEmits<{ duplicate: []; export: []; delete: [] }>();
const { t } = useI18n();

type Variant = 'dark' | 'light';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const prefersDark = ref(media.matches);
const onMedia = (e: MediaQueryListEvent) => (prefersDark.value = e.matches);
media.addEventListener('change', onMedia);
onBeforeUnmount(() => media.removeEventListener('change', onMedia));

/** Variante affichée par l'application (mode demandé, ou la seule disponible). */
const shown = computed<Variant>(() => {
  const wantDark = props.appearance.mode === 'dark' || (props.appearance.mode === 'system' && prefersDark.value);
  if (wantDark) return props.theme.dark ? 'dark' : 'light';
  return props.theme.light ? 'light' : 'dark';
});
const variant = ref<Variant>(shown.value);
watch(
  () => props.theme.id,
  () => (variant.value = shown.value),
);
const variantOptions = computed(() => (['dark', 'light'] as const).map((v) => ({ value: v, label: t(`settings.appearance.themeEditor.variants.${v}`) })));
const colors = computed<ThemeColors | null>(() => props.theme[variant.value]);
const otherVariant = computed<Variant>(() => (variant.value === 'dark' ? 'light' : 'dark'));
const onlyVariant = computed(() => !!colors.value && !props.theme[otherVariant.value]);

function toggleVariant(on: boolean) {
  if (on && !colors.value) {
    // Variante ajoutée : couleurs de Monolith pour cette variante, avec l'accent de l'autre.
    const base = THEMES[0]![variant.value]!;
    const next = {} as ThemeColors;
    for (const group of THEME_COLOR_GROUPS) for (const k of group.keys) next[k] = base[k];
    const other = props.theme[otherVariant.value];
    if (other) next.accent = other.accent;
    props.theme[variant.value] = next;
  } else if (!on && colors.value && !onlyVariant.value) {
    props.theme[variant.value] = null;
  }
}
function showVariant() {
  props.appearance.mode = variant.value;
}

// Saisie libre d'une couleur : appliquée seulement quand elle est valide (le thème reste toujours enregistrable).
const typing = reactive<Partial<Record<ThemeColorKey, string>>>({});
watch([variant, () => props.theme.id], () => {
  for (const k of Object.keys(typing) as ThemeColorKey[]) delete typing[k];
});
function textOf(k: ThemeColorKey): string {
  return typing[k] ?? colors.value?.[k] ?? '';
}
function onText(k: ThemeColorKey, value: string | undefined) {
  typing[k] = value ?? '';
  if (colors.value && isThemeColor(value)) colors.value[k] = value.trim();
}
function endText(k: ThemeColorKey) {
  delete typing[k];
}
/** Valeur du sélecteur natif (#rrggbb uniquement). */
function hexOf(value: string): string {
  const v = value.trim();
  if (/^#[0-9a-f]{6}/i.test(v)) return v.slice(0, 7);
  if (/^#[0-9a-f]{3,4}$/i.test(v)) return `#${[...v.slice(1, 4)].map((c) => c + c).join('')}`;
  return '#000000';
}
function onPick(k: ThemeColorKey, e: Event) {
  if (!colors.value) return;
  colors.value[k] = (e.target as HTMLInputElement).value;
  delete typing[k];
}

/** Variables de l'aperçu intégré : la variante modifiée, quelle que soit celle de l'application. */
const previewStyle = computed(() => {
  const c = colors.value ?? props.theme[otherVariant.value];
  if (!c) return {};
  return {
    '--mh-bg': c.bg,
    '--mh-sidebar': c.sidebar,
    '--mh-surface': c.surface,
    '--mh-elevated': c.elevated,
    '--mh-hover': c.hover,
    '--mh-border': c.border,
    '--mh-text': c.text,
    '--mh-muted': c.muted,
    '--mh-accent': c.accent,
    '--mh-accent-text': c.accentText,
    '--mh-user-bubble': c.userBubble,
    '--mh-assistant-bubble': c.assistantBubble,
    '--mh-tool-bubble': c.toolBubble,
    '--mh-code-bg': c.codeBg,
    '--mh-danger': c.danger,
    '--mh-warning': c.warning,
    '--mh-success': c.success,
    '--mh-radius': `${props.theme.radius}px`,
    '--mh-radius-sm': `${Math.round(props.theme.radius * 0.7)}px`,
    fontSize: `${props.theme.uiFontSize}px`,
  } as Record<string, string>;
});

const cssVars = '--mh-bg, --mh-sidebar, --mh-surface, --mh-elevated, --mh-hover, --mh-border, --mh-text, --mh-muted, --mh-accent, --mh-accent-text, --mh-user-bubble, --mh-assistant-bubble, --mh-tool-bubble, --mh-code-bg, --mh-danger, --mh-warning, --mh-success, --mh-radius, --mh-radius-sm, --mh-ui-size, --mh-reading-size, --mh-font-ui, --mh-font-reply, --mh-font-input, --mh-font-mono, --mh-transition';
const B = THEME_STYLE_BOUNDS;
</script>

<template>
  <section class="theme-editor" :aria-label="t('settings.appearance.themeEditor.title', { name: theme.name })">
    <div class="head">
      <div class="mh-field name">
        <label for="theme-name">{{ t('settings.appearance.themeEditor.name') }}</label>
        <InputText id="theme-name" v-model="theme.name" maxlength="60" />
      </div>
      <div class="actions">
        <Button :label="t('settings.appearance.themeEditor.duplicate')" icon="pi pi-clone" size="small" severity="secondary" outlined @click="emit('duplicate')" />
        <Button :label="t('settings.appearance.themeEditor.export')" icon="pi pi-download" size="small" severity="secondary" outlined @click="emit('export')" />
        <Button :label="t('settings.appearance.themeEditor.delete')" icon="pi pi-trash" size="small" severity="danger" text @click="emit('delete')" />
      </div>
    </div>

    <div class="layout">
      <div class="controls">
        <div class="mh-field">
          <span class="mh-label">{{ t('settings.appearance.themeEditor.variant') }}</span>
          <SelectButton v-model="variant" :options="variantOptions" option-label="label" option-value="value" :allow-empty="false" :aria-label="t('settings.appearance.themeEditor.variant')" />
        </div>
        <div class="mh-switch-row">
          <label for="variant-on">{{ t('settings.appearance.themeEditor.variantEnabled', { variant: t(`settings.appearance.themeEditor.variants.${variant}`).toLowerCase() }) }}</label>
          <ToggleSwitch input-id="variant-on" :model-value="!!colors" :disabled="onlyVariant" @update:model-value="toggleVariant" />
        </div>
        <p v-if="onlyVariant" class="mh-hint">{{ t('settings.appearance.themeEditor.variantOnly') }} {{ t('settings.appearance.themeEditor.variantLast') }}</p>
        <p v-if="colors" class="mh-hint showing">
          {{ t('settings.appearance.themeEditor.showing', { variant: t(`settings.appearance.themeEditor.variants.${shown}`).toLowerCase() }) }}
          <button v-if="shown !== variant" type="button" class="link" @click="showVariant">{{ t('settings.appearance.themeEditor.showVariant') }}</button>
        </p>

        <template v-if="colors">
          <div v-for="g in THEME_COLOR_GROUPS" :key="g.id" class="group">
            <h4>{{ t(`settings.appearance.themeEditor.groups.${g.id}`) }}</h4>
            <div v-for="k in g.keys" :key="k" class="color-row">
              <input :id="`tc-${k}`" type="color" class="color" :value="hexOf(colors[k])" @input="onPick(k, $event)" />
              <label :for="`tc-${k}`" class="color-name">{{ t(`settings.appearance.themeEditor.colors.${k}`) }}</label>
              <InputText
                :model-value="textOf(k)"
                size="small"
                class="color-text"
                spellcheck="false"
                :invalid="typing[k] !== undefined && !isThemeColor(typing[k])"
                :aria-label="t('settings.appearance.themeEditor.colorValue', { name: t(`settings.appearance.themeEditor.colors.${k}`) })"
                v-tooltip.top="typing[k] !== undefined && !isThemeColor(typing[k]) ? t('settings.appearance.themeEditor.colorInvalid') : undefined"
                @update:model-value="onText(k, $event)"
                @blur="endText(k)"
              />
            </div>
          </div>
        </template>

        <h4>{{ t('settings.appearance.themeEditor.shape') }}</h4>
        <div class="mh-field">
          <label id="lbl-radius">{{ t('settings.appearance.themeEditor.radius') }} — {{ theme.radius }} px</label>
          <Slider v-model="theme.radius" :min="B.radius[0]" :max="B.radius[1]" :step="1" aria-labelledby="lbl-radius" />
        </div>
        <div class="mh-field">
          <label id="lbl-uisize">{{ t('settings.appearance.themeEditor.uiFontSize') }} — {{ theme.uiFontSize }} px</label>
          <Slider v-model="theme.uiFontSize" :min="B.uiFontSize[0]" :max="B.uiFontSize[1]" :step="1" aria-labelledby="lbl-uisize" />
          <p class="mh-hint">{{ t('settings.appearance.themeEditor.uiFontSizeHint') }}</p>
        </div>
        <div class="mh-field">
          <label id="lbl-trans">{{ t('settings.appearance.themeEditor.transitions') }} — {{ theme.transitionMs }} ms</label>
          <Slider v-model="theme.transitionMs" :min="B.transitionMs[0]" :max="B.transitionMs[1]" :step="10" aria-labelledby="lbl-trans" />
        </div>

        <h4>{{ t('settings.appearance.themeEditor.css') }}</h4>
        <Textarea v-model="theme.css" rows="8" class="css" spellcheck="false" :aria-label="t('settings.appearance.themeEditor.css')" placeholder=".mh-sidebar { border-right: 2px solid var(--mh-accent) !important; }" />
        <p class="mh-hint">{{ t('settings.appearance.themeEditor.cssHint', { vars: cssVars }) }}</p>
      </div>

      <div class="preview-col">
        <span class="mh-label">{{ t('settings.appearance.themeEditor.preview') }} — {{ t(`settings.appearance.themeEditor.variants.${colors ? variant : otherVariant}`) }}</span>
        <div class="pv" :style="previewStyle" aria-hidden="true">
          <div class="pv-side">
            <div class="pv-item active">{{ t('settings.appearance.themeEditor.previewConversation') }} 1</div>
            <div class="pv-item">{{ t('settings.appearance.themeEditor.previewConversation') }} 2</div>
            <div class="pv-item muted">{{ t('settings.appearance.themeEditor.previewConversation') }} 3</div>
          </div>
          <div class="pv-main">
            <div class="pv-user">{{ t('settings.appearance.themeEditor.previewUser') }}</div>
            <div class="pv-tool"><i class="pi pi-file" /> {{ t('settings.appearance.themeEditor.previewTool') }}</div>
            <div class="pv-assistant">{{ t('settings.appearance.themeEditor.previewAssistant') }}</div>
            <pre class="pv-code"><span class="kw">const</span> total = items.length;</pre>
            <div class="pv-states">
              <span class="st danger"><i class="pi pi-times-circle" /> {{ t('settings.appearance.themeEditor.colors.danger') }}</span>
              <span class="st warning"><i class="pi pi-exclamation-triangle" /> {{ t('settings.appearance.themeEditor.colors.warning') }}</span>
              <span class="st success"><i class="pi pi-check-circle" /> {{ t('settings.appearance.themeEditor.colors.success') }}</span>
            </div>
            <div class="pv-input">
              <span class="placeholder">…</span>
              <span class="pv-send">{{ t('settings.appearance.themeEditor.previewButton') }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.theme-editor {
  margin-top: 14px;
  padding: 14px;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  background: var(--mh-surface);
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px 16px;
  margin-bottom: 8px;
}
.head .name {
  flex: 1 1 220px;
  margin: 0;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 300px);
  gap: 18px;
  align-items: start;
}
@media (max-width: 860px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.preview-col {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
h4 {
  margin: 16px 0 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--mh-muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.group h4 {
  margin-top: 12px;
}
.color-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
}
.color {
  flex: none;
  width: 34px;
  height: 26px;
  padding: 0 2px;
  border: 1px solid var(--mh-border);
  border-radius: 6px;
  background: var(--mh-surface);
  cursor: pointer;
}
.color-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
}
.color-text {
  width: 150px;
  font-family: var(--mh-font-mono);
  font-size: 12px;
}
.showing {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.link {
  border: 0;
  background: transparent;
  color: var(--mh-accent);
  cursor: pointer;
  padding: 0;
  font-size: inherit;
}
.css {
  width: 100%;
  font-family: var(--mh-font-mono);
  font-size: 12px;
}

/* Aperçu intégré : il n'utilise que les variables posées sur .pv. */
.pv {
  display: flex;
  height: 300px;
  overflow: hidden;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  background: var(--mh-bg);
  color: var(--mh-text);
  font-size: 13px;
}
.pv-side {
  width: 34%;
  padding: 8px 6px;
  background: var(--mh-sidebar);
  border-right: 1px solid var(--mh-border);
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 0.85em;
}
.pv-item {
  padding: 5px 7px;
  border-radius: var(--mh-radius-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pv-item.active {
  background: color-mix(in srgb, var(--mh-accent) 14%, var(--mh-sidebar));
}
.pv-item.muted {
  color: var(--mh-muted);
}
.pv-main {
  flex: 1;
  min-width: 0;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 0.9em;
}
.pv-user {
  align-self: flex-end;
  max-width: 85%;
  padding: 6px 9px;
  border-radius: var(--mh-radius);
  background: var(--mh-user-bubble);
}
.pv-tool {
  padding: 5px 8px;
  border-radius: var(--mh-radius-sm);
  background: var(--mh-tool-bubble);
  border: 1px solid var(--mh-border);
  color: var(--mh-muted);
  font-size: 0.9em;
}
.pv-assistant {
  padding: 2px 4px;
  border-radius: var(--mh-radius-sm);
  background: var(--mh-assistant-bubble);
}
.pv-code {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--mh-radius-sm);
  background: var(--mh-code-bg);
  border: 1px solid var(--mh-border);
  font-family: var(--mh-font-mono);
  font-size: 0.9em;
  white-space: pre-wrap;
}
.pv-code .kw {
  color: var(--mh-accent);
}
.pv-states {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 0.82em;
}
.st.danger {
  color: var(--mh-danger);
}
.st.warning {
  color: var(--mh-warning);
}
.st.success {
  color: var(--mh-success);
}
.pv-input {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 5px 5px 9px;
  border: 1px solid var(--mh-border);
  border-radius: var(--mh-radius);
  background: var(--mh-surface);
}
.pv-input .placeholder {
  flex: 1;
  color: var(--mh-muted);
}
.pv-send {
  padding: 3px 9px;
  border-radius: var(--mh-radius-sm);
  background: var(--mh-accent);
  color: var(--mh-accent-text);
  font-weight: 600;
}
</style>
