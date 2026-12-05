import MarkdownIt from 'markdown-it';
import { ref } from 'vue';
import type { HighlightReply, HighlightRequest } from './highlight.worker.ts';
import { i18n } from '../i18n.ts';

/**
 * Rendu Markdown incrémental : le texte est découpé en blocs de premier niveau ; chaque bloc
 * terminé est rendu une seule fois (cache), seul le dernier bloc est recalculé pendant le streaming.
 * HTML brut désactivé : le contenu du modèle est une donnée non fiable.
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false });
const translator = i18n.global as unknown as { t: (key: string, params?: Record<string, unknown>) => string };

// Liens : jamais ouverts dans la fenêtre ; l'interface intercepte le clic (http/https uniquement).
const defaultLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx]!.attrSet('rel', 'noopener noreferrer');
  tokens[idx]!.attrSet('data-external', '1');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** Options de rendu enrichi (réglages « Rendu enrichi »). */
export const renderOptions = { latex: true, mermaid: true, htmlPreview: true, interactiveHtml: true, fileBadges: true };

export function setRenderOptions(next: typeof renderOptions): void {
  if (Object.entries(next).every(([k, v]) => renderOptions[k as keyof typeof renderOptions] === v)) return;
  Object.assign(renderOptions, next);
  clearCache();
  highlightVersion.value++;
}

/** Clôture reçue ? Un bloc encore en cours d'écriture n'est pas exécuté. */
function fenceClosed(token: { map: [number, number] | null; markup: string }, lines: string[]): boolean {
  const [start, end] = token.map ?? [0, 0];
  const last = lines[end - 1]?.replace(/^[\s>]+/, '').trimEnd() ?? '';
  return end - start >= 2 && last.length >= token.markup.length && [...last].every((c) => c === token.markup[0]);
}

/** Bloc interactif : le code reste dans la page (repli) ; rich-render.ts le remplace par son cadre isolé. */
function renderWidget(code: string, title: string, closed: boolean): string {
  const source = closed ? ` data-widget="${escapeHtml(code)}"` : '';
  const label = [translator.t('render.widgetWriting'), title, translator.t('render.widgetLines', { n: code.split('\n').length - 1 })].filter(Boolean).map((part) => `<span>${escapeHtml(part)}</span>`).join('');
  const pending = closed ? '' : `<button type="button" class="mh-widget-pending" data-widget-live="1" aria-expanded="false"><i class="pi pi-spin pi-spinner"></i>${label}<i class="pi pi-chevron-right mh-widget-chevron"></i></button>`;
  return `<div class="mh-widget${closed ? '' : ' pending'}" data-title="${escapeHtml(title)}"${source}>${pending}${renderCode(code, 'widget')}</div>`;
}

md.renderer.rules.fence = (tokens, idx, _options, env) => {
  const token = tokens[idx]!;
  const [first = '', ...rest] = token.info.trim().split(/\s+/);
  const lang = first.toLowerCase();
  if (lang === 'widget' && renderOptions.interactiveHtml) return renderWidget(token.content, rest.join(' '), fenceClosed(token, (env as { lines: string[] }).lines));
  // Diagramme : le code reste dans la page (repli) ; MarkdownView le remplace par le SVG rendu.
  if (lang === 'mermaid' && renderOptions.mermaid) return `<div class="mh-mermaid" data-mermaid="${encodeURIComponent(token.content)}">${renderCode(token.content, lang)}</div>`;
  return renderCode(token.content, lang);
};

// ---------- Chemins cités : candidats aux badges de fichiers (vérifiés ensuite sur le disque) ----------
const defaultCodeInline = md.renderer.rules.code_inline!;
const PATHLIKE = /^(?![a-z][\w+.-]*:\/\/)(?!-)[^\s<>|"*?`]{2,300}$/i;
export function looksLikePath(s: string): boolean {
  if (!PATHLIKE.test(s)) return false;
  if (/[\\/]/.test(s)) return /[\w.-]/.test(s.replace(/[\\/]/g, ''));
  return /^[\w.-]+\.[a-z0-9]{1,8}(:\d+([-–:]\d+)?|#L\d+(-L?\d+)?)?$/i.test(s) && !/^\d+(\.\d+)+$/.test(s);
}
md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
  const content = tokens[idx]!.content;
  if (renderOptions.fileBadges && looksLikePath(content)) return `<code class="mh-path" data-path="${escapeHtml(content)}">${escapeHtml(content)}</code>`;
  return defaultCodeInline(tokens, idx, options, env, self);
};

// ---------- Formules LaTeX (KaTeX chargé à la demande) ----------
type Katex = typeof import('katex').default;
let katex: Katex | null = null;
let katexLoading: Promise<void> | null = null;
function loadKatex(): void {
  katexLoading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    .then(([k]) => {
      katex = k.default;
      clearCache();
      highlightVersion.value++;
    })
    .catch(() => undefined);
}
function renderMath(tex: string, display: boolean): string {
  if (!katex) {
    loadKatex();
    return display ? `<div class="mh-math-pending"><code>${escapeHtml(tex)}</code></div>` : `<code>${escapeHtml(tex)}</code>`;
  }
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'htmlAndMathml', trust: false, strict: 'ignore', maxSize: 50, maxExpand: 500 });
  } catch {
    return `<code>${escapeHtml(tex)}</code>`;
  }
}

md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
  if (!renderOptions.latex) return false;
  const src = state.src;
  const pos = state.pos;
  let open: string;
  let close: string;
  if (src.startsWith('\\(', pos)) [open, close] = ['\\(', '\\)'];
  else if (src[pos] === '$' && src[pos + 1] !== '$') [open, close] = ['$', '$'];
  else return false;
  const start = pos + open.length;
  if (open === '$' && (!src[start] || /\s/.test(src[start]!))) return false;
  let end = src.indexOf(close, start);
  while (end !== -1 && open === '$' && src[end - 1] === '\\') end = src.indexOf(close, end + 1);
  if (end === -1 || end === start) return false;
  // « 5 $ et 10 $ » ne sont pas des formules : pas d'espace avant le « $ » fermant ni de chiffre après.
  if (open === '$' && (/\s/.test(src[end - 1]!) || /\d/.test(src[end + 1] ?? ''))) return false;
  if (!silent) state.push('math_inline', 'math', 0).content = src.slice(start, end);
  state.pos = end + close.length;
  return true;
});

md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
  if (!renderOptions.latex) return false;
  const first = state.src.slice(state.bMarks[startLine]! + state.tShift[startLine]!, state.eMarks[startLine]).trim();
  const close = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\]' : null;
  if (!close) return false;
  if (silent) return true;
  let content = first.slice(2);
  let line = startLine;
  let found = content.trimEnd().endsWith(close);
  if (found) content = content.trimEnd().slice(0, -close.length);
  while (!found && ++line < endLine) {
    const l = state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]).trimEnd();
    if (l.endsWith(close)) {
      content += `\n${l.slice(0, -close.length)}`;
      found = true;
    } else content += `\n${l}`;
  }
  state.line = Math.min(line, endLine) + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = content;
  token.map = [startLine, state.line];
  return true;
});
md.renderer.rules.math_inline = (tokens, idx) => renderMath(tokens[idx]!.content, false);
md.renderer.rules.math_block = (tokens, idx) => `<div class="mh-math">${renderMath(tokens[idx]!.content, true)}</div>`;
md.renderer.rules.code_block = (tokens, idx) => renderCode(tokens[idx]!.content, '');

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Incrémenté quand une coloration arrive ou qu'un réglage de rendu change : les vues recalculent leurs blocs. */
export const highlightVersion = ref(0);
let darkCode = false;

export function setCodeTheme(dark: boolean): void {
  if (darkCode === dark) return;
  darkCode = dark;
  clearCache();
  highlightVersion.value++;
}

const ALIASES: Record<string, string> = { js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', ps1: 'powershell', ps: 'powershell', yml: 'yaml', md: 'markdown', 'c++': 'cpp', cs: 'csharp', rs: 'rust', kt: 'kotlin', rb: 'ruby', vue: 'vue', html: 'html', widget: 'html', jsonc: 'jsonc' };

export function normalizeLang(lang: string): string {
  return ALIASES[lang] ?? lang;
}

// ---------- Coloration syntaxique : calculée dans un Web Worker (highlight.worker.ts) ----------
// Le code s'affiche tout de suite sans couleurs ; la version colorée le remplace à sa réception.
// Rien de l'analyse ne s'exécute sur le thread d'interface.
interface Highlighted {
  lang: string;
  dark: boolean;
  code: string;
  html: string;
  /** HTML ligne par ligne, découpé à la première réutilisation partielle. */
  lines?: { head: string; tail: string; rows: string[] } | null;
}
const highlighted = new Map<string, Highlighted>();
let highlightedSize = 0;
/** Mémoire des colorations (caractères de code et de HTML) ; les plus anciennes sortent d'abord. */
const HIGHLIGHT_BUDGET = 8_000_000;
/** Au-delà, le bloc reste sans couleurs : son HTML coloré pèserait plus lourd à afficher qu'il n'aide à lire. */
const HIGHLIGHT_MAX = 300_000;
const unknownLangs = new Set<string>();
/** Demandes envoyées : blocs Markdown à refaire à la réception. */
const requests = new Map<number, { key: string; code: string; lang: string; dark: boolean }>();
const waiting = new Map<string, Set<string>>();
let worker: Worker | null | undefined;
let requestId = 0;
let currentBlock: string | null = null;
let refreshing = false;

const highlightKey = (code: string, lang: string, dark: boolean) => `${dark ? 'd' : 'l'}\u0000${lang}\u0000${code}`;

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === 'undefined') return (worker = null);
  try {
    worker = new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<HighlightReply>) => onHighlighted(e.data);
    // Worker indisponible : le code reste lisible, sans couleurs.
    worker.onerror = () => {
      worker = null;
      requests.clear();
      waiting.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

function requestHighlight(key: string, code: string, lang: string, dark: boolean): void {
  let blocks = waiting.get(key);
  if (!blocks) {
    const w = getWorker();
    if (!w) return;
    blocks = new Set();
    waiting.set(key, blocks);
    const id = ++requestId;
    requests.set(id, { key, code, lang, dark });
    w.postMessage({ id, code, lang, dark } satisfies HighlightRequest);
  }
  if (currentBlock !== null) blocks.add(currentBlock);
}

function forget(key: string): void {
  const old = highlighted.get(key);
  if (!old) return;
  highlightedSize -= old.code.length + old.html.length;
  highlighted.delete(key);
}

function onHighlighted(reply: HighlightReply): void {
  const request = requests.get(reply.id);
  if (!request) return;
  requests.delete(reply.id);
  const blocks = waiting.get(request.key);
  waiting.delete(request.key);
  if (reply.unknown) unknownLangs.add(request.lang);
  if (reply.html === null) return;
  // Bloc en cours d'écriture : cette version remplace les versions plus courtes du même code.
  for (const [key, old] of highlighted) {
    if (old.lang === request.lang && old.dark === request.dark && old.code.length < request.code.length && request.code.startsWith(old.code)) forget(key);
  }
  forget(request.key);
  highlighted.set(request.key, { lang: request.lang, dark: request.dark, code: request.code, html: reply.html });
  highlightedSize += request.code.length + reply.html.length;
  while (highlightedSize > HIGHLIGHT_BUDGET && highlighted.size > 1) forget(highlighted.keys().next().value!);
  for (const block of blocks ?? []) cache.delete(block);
  // Les réponses arrivent en rafale à l'ouverture d'une conversation : un seul recalcul par image.
  if (refreshing) return;
  refreshing = true;
  const flush = () => {
    refreshing = false;
    highlightVersion.value++;
  };
  if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && document.visibilityState === 'visible') requestAnimationFrame(flush);
  else setTimeout(flush, 30);
}

const plainLine = (line: string) => `<span class="line">${escapeHtml(line)}</span>`;

/**
 * Bloc en cours d'écriture : la dernière version colorée du même code sert pour les lignes déjà
 * analysées ; seules les nouvelles lignes restent sans couleurs jusqu'à la réponse suivante.
 */
function partialHighlight(code: string, lang: string, dark: boolean): string | null {
  let best: Highlighted | null = null;
  for (const h of highlighted.values()) {
    if (h.lang === lang && h.dark === dark && h.code.length > (best?.code.length ?? 0) && h.code.length < code.length && code.startsWith(h.code)) best = h;
  }
  if (!best) return null;
  if (best.lines === undefined) {
    const open = best.html.indexOf('<code>');
    const close = best.html.lastIndexOf('</code>');
    const rows = open === -1 || close === -1 ? [] : best.html.slice(open + 6, close).split('\n');
    best.lines = rows.length === best.code.split('\n').length ? { head: best.html.slice(0, open + 6), tail: best.html.slice(close), rows } : null;
  }
  if (!best.lines) return null;
  // La dernière ligne colorée était peut-être incomplète : elle est reprise telle qu'elle est maintenant.
  const keep = best.lines.rows.length - 1;
  if (keep <= 0) return null;
  return best.lines.head + [...best.lines.rows.slice(0, keep), ...code.split('\n').slice(keep).map(plainLine)].join('\n') + best.lines.tail;
}

function renderCode(code: string, rawLang: string): string {
  const lang = normalizeLang(rawLang);
  const label = escapeHtml(rawLang || 'texte');
  const source = code.replace(/\n$/, '');
  let body: string | null = null;
  if (lang && lang !== 'text' && lang !== 'plaintext' && !unknownLangs.has(lang) && source.length <= HIGHLIGHT_MAX) {
    const key = highlightKey(source, lang, darkCode);
    body = highlighted.get(key)?.html ?? null;
    if (!body) {
      requestHighlight(key, source, lang, darkCode);
      body = partialHighlight(source, lang, darkCode);
    }
  }
  if (!body) body = `<pre class="shiki"><code>${source.split('\n').map(plainLine).join('\n')}</code></pre>`;
  const previewable = renderOptions.htmlPreview && (lang === 'html' || lang === 'svg' || (lang === 'xml' && /^\s*<svg[\s>]/.test(code)));
  const preview = previewable ? `<button type="button" class="mh-copy" data-preview="${lang === 'html' ? 'html' : 'svg'}" aria-label="Aperçu"><i class="pi pi-eye"></i></button>` : '';
  return `<div class="mh-code" data-lang="${label}"><div class="mh-code-head"><span>${label}</span>${preview}<button type="button" class="mh-copy" data-copy="1" aria-label="Copier le code"><i class="pi pi-copy"></i></button></div>${body}</div>`;
}

const cache = new Map<string, string>();
function clearCache() {
  cache.clear();
}

/**
 * Rendu d'un bloc. `volatile` : bloc encore en cours d'écriture, recalculé à chaque fragment reçu ;
 * ses versions successives ne sont pas gardées en mémoire.
 */
export function renderBlock(block: string, volatile = false): string {
  let html = cache.get(block);
  if (html === undefined) {
    currentBlock = block;
    try {
      html = md.render(block, { lines: block.split('\n') });
    } finally {
      currentBlock = null;
    }
    if (volatile) return html;
    if (cache.size > 800) cache.delete(cache.keys().next().value!);
    cache.set(block, html);
  }
  return html;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST = /^ {0,3}([-*+]|\d{1,9}[.)])\s/;

/** Découpe en blocs de premier niveau sans couper un bloc de code, une liste ou une continuation indentée. */
export function splitBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const push = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of lines) {
    const f = FENCE.exec(line);
    if (fence) {
      current.push(line);
      if (f && f[1]!.startsWith(fence[0]!) && f[1]!.length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (f) {
      fence = f[1]!;
      current.push(line);
      continue;
    }
    if (line.trim() === '') {
      push();
      continue;
    }
    if (current.length === 0 && blocks.length > 0) {
      const prev = blocks[blocks.length - 1]!;
      const prevIsList = LIST.test(prev.split('\n')[0]!);
      // Continuation indentée ou élément suivant d'une liste aérée : rattaché au bloc précédent.
      if (/^\s{2,}\S/.test(line) || (prevIsList && LIST.test(line))) {
        current = [blocks.pop()!, ''];
      }
    }
    current.push(line);
  }
  push();
  return blocks;
}

/** Bloc de code Markdown sûr : la clôture est plus longue que toute suite d'accents graves du texte. */
export function fenced(text: string, lang: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang.replace(/[^\w+#-]/g, '')}\n${text}\n${fence}`;
}

export function renderMarkdown(text: string): string {
  return splitBlocks(text).map((block) => renderBlock(block)).join('');
}
