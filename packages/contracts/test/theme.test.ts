import { describe, expect, it } from 'vitest';
import { MAX_CUSTOM_THEMES, THEME_COLOR_KEYS, isThemeColor, sanitizeCustomTheme, sanitizeCustomThemes, type ThemeColors } from '../src/index.ts';

const colors = (accent = '#1d6fc8'): ThemeColors => Object.fromEntries(THEME_COLOR_KEYS.map((k) => [k, k === 'accent' ? accent : '#202020'])) as ThemeColors;

describe('thèmes personnalisés', () => {
  it('couleurs : hexadécimales, transparent et fonctions de couleur ; rien qui sorte de la déclaration', () => {
    for (const ok of ['#fff', '#1d6fc8', '#1d6fc880', 'transparent', 'rgb(1, 2, 3)', 'hsl(210 50% 40% / 0.5)', 'color-mix(in srgb, #fff 20%, transparent)']) expect(isThemeColor(ok), ok).toBe(true);
    for (const bad of ['red; background: url(x)', '#12', 'rgb(1,2,3)}body{color:red', 'url(http://x)', '', 42, null]) expect(isThemeColor(bad), String(bad)).toBe(false);
  });

  it('valide un thème : identifiant, variantes, bornes, CSS', () => {
    const theme = sanitizeCustomTheme({ id: 'custom-a', name: '  Mon\nthème  ', dark: colors(), light: null, radius: 99, uiFontSize: 3, transitionMs: 55.6, css: 'body{}</style><script>' });
    expect(theme).toMatchObject({ id: 'custom-a', name: 'Mon thème', light: null, radius: 24, uiFontSize: 12, transitionMs: 56 });
    expect(theme!.css).not.toMatch(/<\/style/i);
    expect(sanitizeCustomTheme({ id: 'monolith', dark: colors() })).toBeNull();
    expect(sanitizeCustomTheme({ id: 'custom-b', light: null, dark: null })).toBeNull();
    // Couleur invalide sans thème de départ : la variante est refusée.
    expect(sanitizeCustomTheme({ id: 'custom-c', dark: { ...colors(), bg: 'red;}' } })).toBeNull();
    // Import partiel : les couleurs manquantes reprennent le thème de départ.
    const partial = sanitizeCustomTheme({ id: 'custom-d', dark: { accent: '#ff0000' } }, { light: null, dark: colors('#00ff00') });
    expect(partial?.dark).toMatchObject({ accent: '#ff0000', bg: '#202020' });
  });

  it('liste : identifiants uniques, nombre borné', () => {
    const many = Array.from({ length: MAX_CUSTOM_THEMES + 5 }, (_, i) => ({ id: `custom-${i}`, dark: colors() }));
    expect(sanitizeCustomThemes([...many.slice(0, 2), many[0]])).toHaveLength(2);
    expect(sanitizeCustomThemes(many)).toHaveLength(MAX_CUSTOM_THEMES);
    expect(sanitizeCustomThemes('x')).toEqual([]);
  });
});
