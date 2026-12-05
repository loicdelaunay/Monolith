import { describe, expect, it } from 'vitest';
import { tailPatch } from '../src/renderer/src/lib/block-html.ts';

const line = (text: string) => `<span class="line">${text}</span>`;
const code = (rows: string[], head = '<div class="mh-code"><pre class="shiki"><code>') => `${head}${rows.map(line).join('\n')}</code></pre></div>`;

describe('mise à jour ciblée d’un bloc de code en cours d’écriture', () => {
  it('n’ajoute que les lignes nouvelles et la dernière ligne modifiée', () => {
    const patch = tailPatch(code(['a', 'b', 'c']), code(['a', 'b', 'cd', 'e']));
    expect(patch).toEqual({ rows: 3, keep: 2, append: `\n${line('cd')}\n${line('e')}` });
  });

  it('reprend à la première ligne dont la coloration a changé', () => {
    const patch = tailPatch(code(['a', 'b', 'c']), code(['a', '<b>b</b>', 'c']));
    expect(patch).toEqual({ rows: 3, keep: 1, append: `\n${line('<b>b</b>')}\n${line('c')}` });
  });

  it('retire les lignes en trop sans rien ajouter', () => {
    expect(tailPatch(code(['a', 'b', 'c']), code(['a', 'b']))).toEqual({ rows: 3, keep: 2, append: '' });
  });

  it('demande une réinsertion complète quand l’en-tête du bloc change (thème, langage, coloration disponible)', () => {
    expect(tailPatch(code(['a', 'b']), code(['a', 'b', 'c'], '<div class="mh-code"><pre class="shiki github-light" style="color:#000"><code>'))).toBeNull();
  });

  it('demande une réinsertion complète quand rien n’est commun ou que ce n’est pas un bloc de code', () => {
    expect(tailPatch(code(['a']), code(['b']))).toBeNull();
    expect(tailPatch('<p>un <code>x</code></p>', '<p>un <code>xy</code></p>')).toBeNull();
    expect(tailPatch('<p>texte</p>', '<p>texte plus long</p>')).toBeNull();
  });

  it('ne touche qu’au dernier bloc de code d’un bloc Markdown qui en contient plusieurs', () => {
    const before = `<ul><li>${code(['x'])}</li><li>${code(['a', 'b'])}</li></ul>`;
    const after = `<ul><li>${code(['x'])}</li><li>${code(['a', 'b', 'c'])}</li></ul>`;
    expect(tailPatch(before, after)).toEqual({ rows: 2, keep: 2, append: `\n${line('c')}` });
    // Le premier bloc a changé : l’en-tête diffère, tout est réinséré.
    expect(tailPatch(before, `<ul><li>${code(['y'])}</li><li>${code(['a', 'b', 'c'])}</li></ul>`)).toBeNull();
  });
});
