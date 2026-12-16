import { palette, updatePreset } from '@primeuix/themes';
import { THEME_COLOR_KEYS, THEME_STYLE_DEFAULTS, type CustomTheme, type Settings, type ThemeColors } from '@monolith/contracts';

/** Jetons de couleur d'une variante (claire ou sombre) d'un thème. */
export interface ThemeTokens extends ThemeColors {
  /** Palette de surface PrimeVue (0 → 950). */
  surfaceScale: Record<string, string>;
}

export interface ThemeDefinition {
  id: string;
  name: { fr: string; en: string };
  /** Au moins une variante ; une seule sert quel que soit le mode. */
  light: ThemeTokens | null;
  dark: ThemeTokens | null;
  /** Thème créé par l'utilisateur (modifiable, exportable). */
  custom?: CustomTheme;
  /** Thème intégré au caractère marqué : forme, polices et CSS propres (repris par « Personnaliser »). */
  style?: Partial<ThemeStyle>;
}

/** Forme, texte et CSS d'un thème (personnalisé ou intégré). */
export interface ThemeStyle {
  radius: number;
  uiFontSize: number;
  transitionMs: number;
  css: string;
  /**
   * Polices du thème (piles CSS), appliquées quand la police correspondante des réglages est laissée
   * sur « Système » (« Par défaut » pour le code).
   */
  fonts?: { ui?: string; reply?: string; input?: string; mono?: string };
}

/** Pile monospace des thèmes « terminal ». */
const MONO_UI = '"Cascadia Code", "JetBrains Mono", "Fira Code", "SF Mono", Consolas, "DejaVu Sans Mono", ui-monospace, monospace';

const zincLight = { 0: '#ffffff', 50: '#fafafa', 100: '#f4f4f5', 200: '#e4e4e7', 300: '#d4d4d8', 400: '#a1a1aa', 500: '#71717a', 600: '#52525b', 700: '#3f3f46', 800: '#27272a', 900: '#18181b', 950: '#09090b' };
const neutralDark = { 0: '#ffffff', 50: '#f5f5f5', 100: '#e8e8e8', 200: '#d0d0d0', 300: '#b0b0b0', 400: '#8a8a8a', 500: '#6b6b6b', 600: '#4a4a4a', 700: '#333333', 800: '#242424', 900: '#161616', 950: '#0b0b0b' };

export const THEMES: ThemeDefinition[] = [
  {
    id: 'monolith',
    name: { fr: 'Monolith', en: 'Monolith' },
    light: {
      bg: '#f7f7f8', sidebar: '#f0f0f2', surface: '#ffffff', elevated: '#ffffff', hover: '#e9e9ec', border: '#e2e2e6', text: '#1b1b1f', muted: '#6e6e78',
      accent: '#5b5bd6', accentText: '#ffffff', userBubble: '#ececfb', assistantBubble: 'transparent', toolBubble: '#f2f2f5', codeBg: '#f6f6f8',
      danger: '#d93f3f', warning: '#c27c0e', success: '#1f8a5b', surfaceScale: zincLight,
    },
    dark: {
      bg: '#111214', sidebar: '#0d0e10', surface: '#17181b', elevated: '#1d1e22', hover: '#24252a', border: '#2a2b30', text: '#e7e7ea', muted: '#9a9ba4',
      accent: '#8183f4', accentText: '#0d0e10', userBubble: '#25264a', assistantBubble: 'transparent', toolBubble: '#1b1c20', codeBg: '#141518',
      danger: '#f06a6a', warning: '#e0a43a', success: '#4cc38a', surfaceScale: { 0: '#ffffff', 50: '#f4f4f5', 100: '#e7e7ea', 200: '#c9c9cf', 300: '#a3a3ad', 400: '#7c7c87', 500: '#5b5b66', 600: '#3e3e46', 700: '#2a2b30', 800: '#1d1e22', 900: '#17181b', 950: '#111214' },
    },
  },
  {
    id: 'fluent-dark-v2',
    name: { fr: 'Fluent sombre V2', en: 'Fluent Dark V2' },
    // Surfaces noires et grises, bordures discrètes ; seul l'accent porte le bleu #1D6FC8.
    light: {
      bg: '#f3f3f3', sidebar: '#ebebeb', surface: '#ffffff', elevated: '#ffffff', hover: '#e5e5e5', border: '#dedede', text: '#1a1a1a', muted: '#616161',
      accent: '#1D6FC8', accentText: '#ffffff', userBubble: '#e3eefa', assistantBubble: 'transparent', toolBubble: '#f5f5f5', codeBg: '#f7f7f7',
      danger: '#c42b1c', warning: '#9d5d00', success: '#0f7b0f', surfaceScale: { ...zincLight, 50: '#fafafa', 100: '#f3f3f3', 200: '#e5e5e5', 300: '#d1d1d1' },
    },
    dark: {
      bg: '#0b0b0b', sidebar: '#060606', surface: '#141414', elevated: '#1c1c1c', hover: '#232323', border: '#2b2b2b', text: '#f3f3f3', muted: '#a0a0a0',
      accent: '#1D6FC8', accentText: '#ffffff', userBubble: '#1f1f1f', assistantBubble: 'transparent', toolBubble: '#171717', codeBg: '#101010',
      danger: '#ff6b5b', warning: '#fce100', success: '#6ccb5f', surfaceScale: neutralDark,
    },
  },
  {
    id: 'graphite',
    name: { fr: 'Graphite', en: 'Graphite' },
    light: {
      bg: '#f6f5f3', sidebar: '#efeeeb', surface: '#ffffff', elevated: '#ffffff', hover: '#e8e6e2', border: '#e0ddd8', text: '#1f1d1a', muted: '#6f6a63',
      accent: '#0f8a7a', accentText: '#ffffff', userBubble: '#e3f2ef', assistantBubble: 'transparent', toolBubble: '#f3f1ee', codeBg: '#f7f6f4',
      danger: '#c8423b', warning: '#b06f12', success: '#2b8a4e', surfaceScale: { 0: '#ffffff', 50: '#faf9f7', 100: '#f2f1ee', 200: '#e3e0db', 300: '#d0ccc5', 400: '#a8a29a', 500: '#7c766e', 600: '#5c5751', 700: '#433f3a', 800: '#2b2825', 900: '#1d1b19', 950: '#100f0e' },
    },
    dark: {
      bg: '#141312', sidebar: '#0f0e0d', surface: '#1b1a18', elevated: '#22201e', hover: '#2a2826', border: '#33302d', text: '#ebe8e3', muted: '#a39d94',
      accent: '#35c2ad', accentText: '#0f0e0d', userBubble: '#1d3330', assistantBubble: 'transparent', toolBubble: '#1e1d1b', codeBg: '#171615',
      danger: '#f07167', warning: '#e7a33e', success: '#5cc489', surfaceScale: { 0: '#ffffff', 50: '#f5f3f0', 100: '#e7e4df', 200: '#cbc6be', 300: '#a8a29a', 400: '#857f77', 500: '#625d57', 600: '#46423e', 700: '#33302d', 800: '#22201e', 900: '#1b1a18', 950: '#141312' },
    },
  },
  {
    id: 'cyberpunk',
    name: { fr: 'Cyberpunk', en: 'Cyberpunk' },
    // Nuit violette, néon rose et cyan, jaune d'alerte ; angles vifs et halos lumineux.
    light: null,
    dark: {
      bg: '#0a0614', sidebar: '#07040f', surface: '#120a22', elevated: '#1a0f30', hover: '#241544', border: '#3d2163', text: '#f4ecff', muted: '#b3a0d6',
      accent: '#ff2a6d', accentText: '#0a0614', userBubble: '#2c0f40', assistantBubble: 'transparent', toolBubble: '#140b27', codeBg: '#0d0719',
      danger: '#ff4d6d', warning: '#f9f002', success: '#05ffa1', surfaceScale: { 0: '#ffffff', 50: '#f4ecff', 100: '#e3d6f7', 200: '#c8b4ea', 300: '#a58bd3', 400: '#8466b6', 500: '#654893', 600: '#4b3270', 700: '#3d2163', 800: '#1a0f30', 900: '#120a22', 950: '#0a0614' },
    },
    style: {
      radius: 3,
      transitionMs: 90,
      css: [
        '/* Cyberpunk : halos néon sur l’accent, liseré cyan sur la conversation ouverte. */',
        '.composer .box:focus-within { border-color: var(--mh-accent) !important; box-shadow: 0 0 0 1px var(--mh-accent), 0 0 22px color-mix(in srgb, var(--mh-accent) 35%, transparent) !important; }',
        '.composer .send:not([aria-disabled="true"]), .new-chat { box-shadow: 0 0 14px color-mix(in srgb, var(--mh-accent) 45%, transparent) !important; }',
        '.mh-sidebar .conv.active { box-shadow: inset 3px 0 0 #00f0ff !important; }',
        '.mh-sidebar { border-right-color: color-mix(in srgb, #00f0ff 30%, var(--mh-border)) !important; }',
        '::selection { background: color-mix(in srgb, #00f0ff 35%, transparent) !important; }',
        '.mh-md h1, .mh-md h2, .mh-md h3 { letter-spacing: 0.04em; text-shadow: 0 0 10px color-mix(in srgb, var(--mh-accent) 45%, transparent); }',
      ].join('\n'),
    },
  },
  {
    id: 'geek',
    name: { fr: 'Geek (terminal)', en: 'Geek (terminal)' },
    // Phosphore vert sur fond noir, interface en monospace, curseur vert.
    light: null,
    dark: {
      bg: '#0a0e0a', sidebar: '#070a07', surface: '#0f150f', elevated: '#131c13', hover: '#1a261a', border: '#244024', text: '#c9f7c4', muted: '#7cb877',
      accent: '#39ff14', accentText: '#031003', userBubble: '#123512', assistantBubble: 'transparent', toolBubble: '#0e180e', codeBg: '#060906',
      danger: '#ff6b5e', warning: '#ffc23d', success: '#39ff14', surfaceScale: { 0: '#ffffff', 50: '#e4fbe1', 100: '#c9f7c4', 200: '#a3e39d', 300: '#7cb877', 400: '#5a9356', 500: '#3f6f3c', 600: '#2c522a', 700: '#244024', 800: '#131c13', 900: '#0f150f', 950: '#0a0e0a' },
    },
    style: {
      radius: 2,
      transitionMs: 0,
      fonts: { ui: MONO_UI, reply: MONO_UI, input: MONO_UI },
      css: [
        '/* Geek : curseur et sélection phosphore, légère lueur du texte. */',
        'textarea, input { caret-color: var(--mh-accent) !important; }',
        '::selection { background: var(--mh-accent) !important; color: var(--mh-accent-text) !important; }',
        '.mh-md { text-shadow: 0 0 1px color-mix(in srgb, var(--mh-accent) 35%, transparent); }',
        '.mh-md h1::before, .mh-md h2::before, .mh-md h3::before { content: "# "; color: var(--mh-muted); }',
      ].join('\n'),
    },
  },
  {
    id: 'minimal',
    name: { fr: 'Minimaliste', en: 'Minimalist' },
    // Noir, blanc et gris, sans couleur d'accent ni ombre ; angles nets.
    light: {
      bg: '#ffffff', sidebar: '#fafafa', surface: '#ffffff', elevated: '#ffffff', hover: '#f1f1f1', border: '#e5e5e5', text: '#111111', muted: '#6b6b6b',
      accent: '#111111', accentText: '#ffffff', userBubble: '#f2f2f2', assistantBubble: 'transparent', toolBubble: '#fafafa', codeBg: '#f6f6f6',
      danger: '#c62828', warning: '#a15c00', success: '#2e7d32', surfaceScale: { 0: '#ffffff', 50: '#fafafa', 100: '#f1f1f1', 200: '#e5e5e5', 300: '#d0d0d0', 400: '#a3a3a3', 500: '#6b6b6b', 600: '#525252', 700: '#3d3d3d', 800: '#262626', 900: '#111111', 950: '#080808' },
    },
    dark: {
      bg: '#0b0b0b', sidebar: '#0b0b0b', surface: '#121212', elevated: '#171717', hover: '#1d1d1d', border: '#262626', text: '#ededed', muted: '#8f8f8f',
      accent: '#ededed', accentText: '#0b0b0b', userBubble: '#1d1d1d', assistantBubble: 'transparent', toolBubble: '#121212', codeBg: '#101010',
      danger: '#ef5350', warning: '#e0a43a', success: '#66bb6a', surfaceScale: { 0: '#ffffff', 50: '#f5f5f5', 100: '#ededed', 200: '#d4d4d4', 300: '#a3a3a3', 400: '#8f8f8f', 500: '#5c5c5c', 600: '#3d3d3d', 700: '#262626', 800: '#171717', 900: '#121212', 950: '#0b0b0b' },
    },
    style: {
      radius: 4,
      transitionMs: 80,
      css: [
        '/* Minimaliste : pas d’ombre, bordures fines. */',
        '.composer .box { box-shadow: none !important; }',
        '.p-dialog, .p-popover, .p-menu, .p-contextmenu { box-shadow: 0 0 0 1px var(--mh-border) !important; }',
      ].join('\n'),
    },
  },
];

// ---------- Thèmes personnalisés ----------

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.replace(/./g, (c) => c + c) : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
/** Mélange de deux couleurs hexadécimales (t = part de `b`) ; `a` si l'une n'est pas hexadécimale. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return a;
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** Palette de surface PrimeVue déduite des couleurs d'une variante (fonds → texte). */
export function surfaceScaleFrom(c: ThemeColors, dark: boolean): Record<string, string> {
  if (dark) {
    const steps: Record<string, number> = { 50: 0.03, 100: 0.1, 200: 0.24, 300: 0.4, 400: 0.54, 500: 0.66, 600: 0.78 };
    const scale: Record<string, string> = { 0: '#ffffff' };
    for (const [k, t] of Object.entries(steps)) scale[k] = mixHex(c.text, c.bg, t);
    return { ...scale, 700: c.border, 800: c.elevated, 900: c.surface, 950: c.bg };
  }
  return {
    0: '#ffffff',
    50: c.bg,
    100: c.hover,
    200: c.border,
    300: mixHex(c.border, c.text, 0.15),
    400: mixHex(c.border, c.text, 0.35),
    500: c.muted,
    600: mixHex(c.muted, c.text, 0.35),
    700: mixHex(c.muted, c.text, 0.6),
    800: mixHex(c.muted, c.text, 0.82),
    900: c.text,
    950: mixHex(c.text, '#000000', 0.4),
  };
}

function colorsOf(tokens: ThemeTokens): ThemeColors {
  const out = {} as ThemeColors;
  for (const k of THEME_COLOR_KEYS) out[k] = tokens[k];
  return out;
}

function toDefinition(theme: CustomTheme): ThemeDefinition {
  return {
    id: theme.id,
    name: { fr: theme.name, en: theme.name },
    light: theme.light ? { ...theme.light, surfaceScale: surfaceScaleFrom(theme.light, false) } : null,
    dark: theme.dark ? { ...theme.dark, surfaceScale: surfaceScaleFrom(theme.dark, true) } : null,
    custom: theme,
  };
}

/** Thèmes intégrés puis thèmes de l'utilisateur. */
export function allThemes(custom: readonly CustomTheme[] = []): ThemeDefinition[] {
  return [...THEMES, ...custom.map(toDefinition)];
}

export function findTheme(id: string, custom: readonly CustomTheme[] = []): ThemeDefinition {
  const own = custom.find((t) => t.id === id);
  if (own) return toDefinition(own);
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

/** Variante affichée d'un thème : celle du mode demandé si elle existe, sinon l'autre. */
export function variantOf(theme: ThemeDefinition, dark: boolean): { dark: boolean; tokens: ThemeTokens } {
  if (dark && theme.dark) return { dark: true, tokens: theme.dark };
  if (!dark && theme.light) return { dark: false, tokens: theme.light };
  return theme.dark ? { dark: true, tokens: theme.dark } : { dark: false, tokens: theme.light! };
}

/** Forme et CSS d'un thème : les siens (personnalisé ou intégré), sinon ceux par défaut. */
export function styleOf(theme: ThemeDefinition): ThemeStyle {
  if (theme.custom) return theme.custom;
  return { ...THEME_STYLE_DEFAULTS, css: '', ...theme.style };
}

function fontsCss(fonts: ThemeStyle['fonts']): string {
  if (!fonts) return '';
  const decl = [fonts.ui && `--mh-font-ui: ${fonts.ui}`, fonts.reply && `--mh-font-reply: ${fonts.reply}`, fonts.input && `--mh-font-input: ${fonts.input}`, fonts.mono && `--mh-font-mono: ${fonts.mono}`].filter(Boolean);
  return decl.length ? `:root { ${decl.map((d) => `${d} !important`).join('; ')}; }` : '';
}

/** Nouveau thème personnalisé, copie d'un thème existant (couleurs, forme, CSS). */
export function copyTheme(source: ThemeDefinition, name: string): CustomTheme {
  return {
    id: `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name.slice(0, 60),
    light: source.light ? colorsOf(source.light) : null,
    dark: source.dark ? colorsOf(source.dark) : null,
    radius: styleOf(source).radius,
    uiFontSize: styleOf(source).uiFontSize,
    transitionMs: styleOf(source).transitionMs,
    // Copie d'un thème intégré à polices propres : elles passent dans le CSS du thème copié.
    css: source.custom?.css ?? [fontsCss(source.style?.fonts), source.style?.css ?? ''].filter(Boolean).join('\n'),
  };
}

const FONT_STACKS: Record<string, string> = {
  system: 'system-ui, -apple-system, "Segoe UI Variable Text", "Segoe UI", Ubuntu, Cantarell, "Noto Sans", sans-serif',
  humanist: '"Segoe UI Variable Display", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  serif: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif',
  rounded: '"Segoe UI Variable Small", ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif',
};
const MONO_STACKS: Record<string, string> = {
  default: '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "SF Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", ui-monospace, monospace',
  consolas: 'Consolas, "Cascadia Mono", ui-monospace, monospace',
  system: 'ui-monospace, monospace',
};
export const FONT_CHOICES = Object.keys(FONT_STACKS);
export const MONO_CHOICES = Object.keys(MONO_STACKS);

/**
 * Police choisie : un des choix proposés, ou le nom d'une police installée sur le poste (saisi
 * librement), suivi de la police par défaut au cas où elle manquerait.
 */
export function fontStack(value: string, stacks: Record<string, string>, fallback: string): string {
  const known = stacks[value];
  if (known) return known;
  const family = value.replace(/["';{}<>\\]/g, '').trim().slice(0, 80);
  return family ? `"${family}", ${stacks[fallback]}` : stacks[fallback]!;
}

/** CSS du thème personnalisé actif, dans une balise dédiée après les styles de l'application. */
function applyThemeCss(css: string): void {
  let el = document.getElementById('mh-theme-css') as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = 'mh-theme-css';
    document.head.appendChild(el);
  } else if (el !== document.head.lastElementChild) {
    document.head.appendChild(el);
  }
  if (el.textContent !== css) el.textContent = css;
}

let lastApplied = '';

/**
 * Applique un thème. Les propriétés CSS ne sont réécrites que lorsque leur valeur change
 * (aucun recalcul de style inutile au repos).
 */
export function applyAppearance(appearance: Settings['appearance'], prefersDark: boolean): { dark: boolean; tokens: ThemeTokens } {
  const theme = findTheme(appearance.theme, appearance.customThemes ?? []);
  const wantDark = appearance.mode === 'dark' || (appearance.mode === 'system' && prefersDark);
  const { dark, tokens: base } = variantOf(theme, wantDark);
  const style = styleOf(theme);
  const fonts = style.fonts ?? {};
  const tokens: ThemeTokens = {
    ...base,
    ...(appearance.accent ? { accent: appearance.accent } : {}),
    ...(appearance.userBubble ? { userBubble: appearance.userBubble } : {}),
    ...(appearance.assistantBubble ? { assistantBubble: appearance.assistantBubble } : {}),
    ...(appearance.toolBubble ? { toolBubble: appearance.toolBubble } : {}),
  };

  const vars: Record<string, string> = {
    '--mh-bg': tokens.bg,
    '--mh-sidebar': tokens.sidebar,
    '--mh-surface': tokens.surface,
    '--mh-elevated': tokens.elevated,
    '--mh-hover': tokens.hover,
    '--mh-border': tokens.border,
    '--mh-text': tokens.text,
    '--mh-muted': tokens.muted,
    '--mh-accent': tokens.accent,
    '--mh-accent-text': tokens.accentText,
    '--mh-user-bubble': tokens.userBubble,
    '--mh-assistant-bubble': tokens.assistantBubble,
    '--mh-tool-bubble': tokens.toolBubble,
    '--mh-code-bg': tokens.codeBg,
    '--mh-danger': tokens.danger,
    '--mh-warning': tokens.warning,
    '--mh-success': tokens.success,
    '--mh-font-ui': appearance.uiFont === 'system' && fonts.ui ? fonts.ui : fontStack(appearance.uiFont, FONT_STACKS, 'system'),
    '--mh-font-input': appearance.inputFont === 'system' && fonts.input ? fonts.input : fontStack(appearance.inputFont, FONT_STACKS, 'system'),
    '--mh-font-reply': appearance.replyFont === 'system' && fonts.reply ? fonts.reply : fontStack(appearance.replyFont, FONT_STACKS, 'system'),
    '--mh-font-mono': appearance.monoFont === 'default' && fonts.mono ? fonts.mono : fontStack(appearance.monoFont, MONO_STACKS, 'default'),
    '--mh-reading-size': `${appearance.readingSize}px`,
    '--mh-density': appearance.density === 'compact' ? '0.75' : '1',
    '--mh-radius': `${style.radius}px`,
    '--mh-radius-sm': `${Math.round(style.radius * 0.7)}px`,
    '--mh-ui-size': `${style.uiFontSize}px`,
    '--mh-transition': `${style.transitionMs}ms ease`,
  };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) {
    if (root.style.getPropertyValue(k) !== v) root.style.setProperty(k, v);
  }
  root.classList.toggle('mh-dark', dark);
  root.dataset.density = appearance.density;
  applyThemeCss(style.css);

  const key = `${theme.id}|${dark}|${tokens.accent}|${tokens.accentText}|${tokens.text}|${JSON.stringify(tokens.surfaceScale)}`;
  if (key !== lastApplied) {
    lastApplied = key;
    updatePreset({
      semantic: {
        primary: palette(tokens.accent),
        colorScheme: {
          [dark ? 'dark' : 'light']: {
            surface: tokens.surfaceScale,
            primary: { color: tokens.accent, contrastColor: tokens.accentText, hoverColor: tokens.accent, activeColor: tokens.accent },
            highlight: { background: `color-mix(in srgb, ${tokens.accent} 18%, transparent)`, focusBackground: `color-mix(in srgb, ${tokens.accent} 26%, transparent)`, color: tokens.text, focusColor: tokens.text },
          },
        },
      },
    });
  }
  return { dark, tokens };
}
