/**
 * Mise à jour ciblée d'un bloc Markdown rendu : quand seule la fin de son dernier bloc de code a
 * changé (code en cours d'écriture, coloration qui avance), seules les lignes modifiées sont
 * remplacées dans la page. Réinsérer tout le bloc à chaque fragment reçu coûtait un temps
 * proportionnel à sa longueur ; le défilement et la sélection du code déjà affiché sont conservés.
 */
export interface TailPatch {
  /** Lignes du bloc de code avant la mise à jour (contrôle de la structure en place). */
  rows: number;
  /** Lignes conservées telles quelles. */
  keep: number;
  /** HTML à ajouter après les lignes conservées (vide : simple retrait). */
  append: string;
}

const LINE = '<span class="line"';

function codeRows(html: string): { head: string; rows: string[]; tail: string } | null {
  const open = html.lastIndexOf('<code>');
  const close = html.lastIndexOf('</code></pre>');
  if (open === -1 || close < open) return null;
  // Uniquement un bloc de code (<pre><code>) : jamais un code en ligne.
  if (!html.startsWith('<pre', html.lastIndexOf('<', open - 1))) return null;
  return { head: html.slice(0, open + 6), rows: html.slice(open + 6, close).split('\n'), tail: html.slice(close) };
}

/** Différence limitée à la fin du dernier bloc de code, ou null s'il faut réinsérer le bloc entier. */
export function tailPatch(before: string, after: string): TailPatch | null {
  const a = codeRows(before);
  const b = codeRows(after);
  if (!a || !b || a.head !== b.head || a.tail !== b.tail) return null;
  if (!a.rows.every((row) => row.startsWith(LINE)) || !b.rows.every((row) => row.startsWith(LINE))) return null;
  const max = Math.min(a.rows.length, b.rows.length);
  let keep = 0;
  while (keep < max && a.rows[keep] === b.rows[keep]) keep++;
  if (keep === 0) return null;
  return { rows: a.rows.length, keep, append: b.rows.slice(keep).map((row) => `\n${row}`).join('') };
}

function applyTail(el: HTMLElement, patch: TailPatch): boolean {
  const codes = el.getElementsByTagName('code');
  const code = codes[codes.length - 1];
  // Structure attendue : une ligne, un saut de ligne, une ligne… Sinon (bloc enrichi depuis), réinsertion complète.
  if (!code || code.parentElement?.tagName !== 'PRE' || code.childNodes.length !== patch.rows * 2 - 1) return false;
  const from = code.childNodes[patch.keep * 2 - 1];
  if (from) {
    const range = document.createRange();
    range.setStartBefore(from);
    range.setEndAfter(code.lastChild!);
    range.deleteContents();
  }
  if (patch.append) code.insertAdjacentHTML('beforeend', patch.append);
  return true;
}

/** Directive `v-block-html` : comme `v-html`, avec mise à jour ciblée de la fin d'un bloc de code. */
export const vBlockHtml = {
  mounted(el: HTMLElement, binding: { value: string }) {
    el.innerHTML = binding.value;
  },
  updated(el: HTMLElement, binding: { value: string; oldValue: string | null }) {
    if (binding.value === binding.oldValue) return;
    const patch = binding.oldValue ? tailPatch(binding.oldValue, binding.value) : null;
    if (!patch || !applyTail(el, patch)) el.innerHTML = binding.value;
  },
};
