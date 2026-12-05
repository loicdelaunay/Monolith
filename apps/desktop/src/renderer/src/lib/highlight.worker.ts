import type { HighlighterCore } from 'shiki/core';

/**
 * Coloration syntaxique hors du thread d'interface : l'analyse d'un bloc de code prend de quelques
 * millisecondes à plusieurs dizaines ; faite dans la page, elle bloquait l'affichage à l'ouverture
 * d'une longue conversation et à chaque fragment reçu d'un bloc en cours d'écriture.
 */
export interface HighlightRequest {
  id: number;
  code: string;
  lang: string;
  dark: boolean;
}
export interface HighlightReply {
  id: number;
  /** null : langage inconnu, erreur, ou demande remplacée par une version plus récente du même bloc. */
  html: string | null;
  unknown?: boolean;
  superseded?: boolean;
}

let highlighter: Promise<HighlighterCore> | null = null;
const languages = new Map<string, Promise<boolean>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('shiki/themes/github-light.mjs'),
      import('shiki/themes/github-dark-default.mjs'),
    ]);
    return createHighlighterCore({ themes: [light.default, dark.default], langs: [], engine: createJavaScriptRegexEngine() });
  })();
  return highlighter;
}

function ensureLang(lang: string): Promise<boolean> {
  let loading = languages.get(lang);
  if (!loading) {
    loading = (async () => {
      const [{ bundledLanguages }, h] = await Promise.all([import('shiki/langs'), getHighlighter()]);
      const loader = (bundledLanguages as Record<string, unknown>)[lang] as (() => Promise<{ default: unknown }>) | undefined;
      if (!loader) return false;
      await h.loadLanguage((await loader()).default as never);
      return true;
    })().catch(() => false);
    languages.set(lang, loading);
  }
  return loading;
}

const queue: HighlightRequest[] = [];
let running = false;

async function run(): Promise<void> {
  running = true;
  while (queue.length) {
    const job = queue.shift()!;
    // Bloc en cours d'écriture : une version plus longue du même code attend déjà, celle-ci est inutile.
    if (queue.some((next) => next.lang === job.lang && next.dark === job.dark && next.code.length > job.code.length && next.code.startsWith(job.code))) {
      self.postMessage({ id: job.id, html: null, superseded: true } satisfies HighlightReply);
      continue;
    }
    let reply: HighlightReply = { id: job.id, html: null };
    try {
      if (await ensureLang(job.lang)) reply.html = (await getHighlighter()).codeToHtml(job.code, { lang: job.lang, theme: job.dark ? 'github-dark-default' : 'github-light' });
      else reply.unknown = true;
    } catch {
      reply = { id: job.id, html: null };
    }
    self.postMessage(reply);
    // Laisse arriver les demandes reçues pendant l'analyse avant de choisir la suivante.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  running = false;
}

self.onmessage = (e: MessageEvent<HighlightRequest>) => {
  queue.push(e.data);
  if (!running) void run();
};
