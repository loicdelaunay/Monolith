/**
 * Thèmes personnalisés de l'application de bureau : couleurs (variantes claire et sombre), forme,
 * taille du texte et CSS libre. Enregistrés dans les réglages (`appearance.customThemes`), exportables
 * et importables en JSON. La validation est partagée entre le moteur (enregistrement) et l'interface
 * (import d'un fichier).
 */

/** Couleurs d'une variante d'un thème, dans l'ordre de l'éditeur. */
export const THEME_COLOR_KEYS = [
  'bg',
  'sidebar',
  'surface',
  'elevated',
  'hover',
  'border',
  'text',
  'muted',
  'accent',
  'accentText',
  'userBubble',
  'assistantBubble',
  'toolBubble',
  'codeBg',
  'danger',
  'warning',
  'success',
] as const;
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
export type ThemeColors = Record<ThemeColorKey, string>;

/** Groupes de l'éditeur de thème. */
export const THEME_COLOR_GROUPS: { id: string; keys: ThemeColorKey[] }[] = [
  { id: 'surfaces', keys: ['bg', 'sidebar', 'surface', 'elevated', 'hover', 'border'] },
  { id: 'text', keys: ['text', 'muted'] },
  { id: 'accent', keys: ['accent', 'accentText'] },
  { id: 'bubbles', keys: ['userBubble', 'assistantBubble', 'toolBubble', 'codeBg'] },
  { id: 'states', keys: ['danger', 'warning', 'success'] },
];

export interface CustomTheme {
  /** `custom-…` : distinct des thèmes intégrés. */
  id: string;
  name: string;
  /** Variantes : au moins l'une des deux. Une seule : elle sert quel que soit le mode clair ou sombre. */
  light: ThemeColors | null;
  dark: ThemeColors | null;
  /** Arrondi des cartes et boutons (px). */
  radius: number;
  /** Taille du texte de l'interface (px) ; la taille de lecture des réponses reste un réglage à part. */
  uiFontSize: number;
  /** Durée des transitions (ms) ; 0 : aucune. */
  transitionMs: number;
  /** CSS ajouté après les styles de l'application : tout détail non couvert par l'éditeur. */
  css: string;
}

/** Forme et texte des thèmes intégrés (valeurs de départ d'un thème personnalisé). */
export const THEME_STYLE_DEFAULTS = { radius: 10, uiFontSize: 14, transitionMs: 120 } as const;
export const THEME_STYLE_BOUNDS = { radius: [0, 24], uiFontSize: [12, 18], transitionMs: [0, 400] } as const;
export const MAX_CUSTOM_THEMES = 30;
export const MAX_THEME_CSS = 50_000;

/**
 * Couleur CSS acceptée : hexadécimale, `transparent`, ou fonction de couleur sans caractère qui
 * permettrait de sortir de la déclaration (`;`, `{`, `}`, `<`).
 */
export function isThemeColor(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 120) return false;
  const v = value.trim();
  return /^#[0-9a-f]{3,8}$/i.test(v) || v === 'transparent' || /^(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\([^;{}<>]*\)$/i.test(v);
}

function clampNumber(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function sanitizeColors(raw: unknown, fallback: ThemeColors | null): ThemeColors | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const out = {} as ThemeColors;
  for (const key of THEME_COLOR_KEYS) {
    const v = src[key];
    if (isThemeColor(v)) out[key] = v.trim();
    else if (fallback) out[key] = fallback[key];
    else return null;
  }
  return out;
}

/**
 * Valide un thème personnalisé (réglages enregistrés ou fichier importé). Les couleurs manquantes
 * reprennent `fallback` (variante du thème de départ) ; sans variante valide, le thème est refusé.
 */
export function sanitizeCustomTheme(raw: unknown, fallback: { light: ThemeColors | null; dark: ThemeColors | null } = { light: null, dark: null }): CustomTheme | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  const id = typeof t.id === 'string' && /^custom-[\w-]{1,40}$/.test(t.id) ? t.id : null;
  if (!id) return null;
  const light = sanitizeColors(t.light, fallback.light);
  const dark = sanitizeColors(t.dark, fallback.dark);
  if (!light && !dark) return null;
  const name = (typeof t.name === 'string' ? t.name : '').replace(/[\r\n]/g, ' ').trim().slice(0, 60) || id;
  return {
    id,
    name,
    light,
    dark,
    radius: clampNumber(t.radius, THEME_STYLE_BOUNDS.radius, THEME_STYLE_DEFAULTS.radius),
    uiFontSize: clampNumber(t.uiFontSize, THEME_STYLE_BOUNDS.uiFontSize, THEME_STYLE_DEFAULTS.uiFontSize),
    transitionMs: clampNumber(t.transitionMs, THEME_STYLE_BOUNDS.transitionMs, THEME_STYLE_DEFAULTS.transitionMs),
    // `</style` fermerait la balise qui porte ce CSS.
    css: typeof t.css === 'string' ? t.css.slice(0, MAX_THEME_CSS).replace(/<\/style/gi, '<\\/style') : '',
  };
}

/** Liste de thèmes personnalisés : identifiants uniques, au plus MAX_CUSTOM_THEMES. */
export function sanitizeCustomThemes(value: unknown): CustomTheme[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: CustomTheme[] = [];
  for (const raw of value) {
    const theme = sanitizeCustomTheme(raw);
    if (!theme || seen.has(theme.id)) continue;
    seen.add(theme.id);
    out.push(theme);
    if (out.length >= MAX_CUSTOM_THEMES) break;
  }
  return out;
}

/** Format d'un thème exporté (fichier .json). */
export interface ThemeExport {
  format: 'monolith-theme';
  version: 1;
  theme: Omit<CustomTheme, 'id'>;
}
