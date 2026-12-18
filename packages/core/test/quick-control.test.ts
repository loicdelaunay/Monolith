import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { QuickControlStatus } from '@monolith/contracts';
import { tempHarness } from './helpers.ts';
import { UnsupportedError, type DesktopDriver, type DesktopWindow, type UiNode } from '../src/desktop/uia-host.ts';
import { quickCandidates, quotedText } from '../src/quick/quick-control.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const node = (id: string, type: string, name: string, patterns: string[], extra: Partial<UiNode> = {}): UiNode => ({ element_id: id, parent: null, depth: 1, type, name, automation_id: '', class: '', enabled: true, password: false, focusable: true, patterns, bounds: [0, 0, 10, 10], ...extra });

/** Faux bureau : un Bloc-notes avec un champ, un bouton Enregistrer ; journal des actions. */
function fakeDesktop() {
  const log: string[] = [];
  let saved = false;
  const windows: DesktopWindow[] = [
    { window_id: 'w-notes', title: 'Sans titre - Bloc-notes', process: 'notepad', pid: 10, class: 'Notepad', bounds: [0, 0, 800, 600], foreground: true },
    { window_id: 'w-mail', title: 'Boîte de réception - Courrier', process: 'mail', pid: 11, class: 'Mail', bounds: [0, 0, 800, 600], foreground: false },
  ];
  const driver: DesktopDriver = {
    windows: async () => windows,
    inspect: async () => ({
      nodes: [node('e-text', 'Document', 'Zone de texte', ['Value']), node('e-save', 'Button', 'Enregistrer', ['DefaultAction']), node('e-off', 'Button', 'Désactivé', ['Invoke'], { enabled: false }), node('e-pwd', 'Edit', 'Mot de passe', ['Value'], { password: true })],
      truncated: false,
    }),
    act: async (_w, element, action, extra) => {
      // Le bouton n'expose pas Invoke : repli sur un clic physique.
      if (element === 'e-save') throw new UnsupportedError('Invoke');
      log.push(`act ${element} ${action} ${extra.text ?? ''}`.trim());
      return { target: element };
    },
    legacy: async (w, action, extra) => {
      log.push(`legacy ${w} ${action} ${extra.element ?? extra.keys ?? ''}`.trim());
      if (action === 'click' && extra.element === 'e-save') saved = true;
      return {};
    },
    legacyBlockedUntil: () => 0,
    dispose: () => undefined,
  };
  return { driver, log, saved: () => saved };
}

/** Faux Elephant : écrire, puis enregistrer (action risquée ?), puis terminé. */
async function elephant(script: (body: { state: string; questions: Record<string, { type: string; criteria?: Record<string, string> }> }) => Record<string, unknown>) {
  const seen: { state: string; questions: Record<string, { type: string; criteria?: Record<string, string> }> }[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push(body);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ answers: script(body) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen };
}

async function until(h: { call: (m: 'quick.status') => Promise<QuickControlStatus> }, test: (s: QuickControlStatus) => boolean, ms = 5000): Promise<QuickControlStatus> {
  const end = Date.now() + ms;
  for (;;) {
    const s = await h.call('quick.status');
    if (test(s)) return s;
    if (Date.now() > end) throw new Error(`Délai dépassé : ${JSON.stringify(s.state)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Contrôle rapide', () => {
  it('actions proposées : champs, boutons, touches, autres fenêtres ; texte entre guillemets', () => {
    const d = fakeDesktop();
    const c = quickCandidates([node('a', 'Edit', 'Recherche', ['Value']), node('b', 'Button', 'OK', ['Invoke']), node('c', 'Button', 'Grisé', ['Invoke'], { enabled: false }), node('p', 'Edit', 'Mot de passe', ['Value'], { password: true })], [{ window_id: 'x', title: 'Autre', process: 'p', pid: 1, class: '', bounds: null }], { window_id: 'y', title: 'Cible', process: 'q', pid: 2, class: '', bounds: null });
    expect(c.map((x) => x.label)).toEqual(expect.arrayContaining(['Écrire dans le champ « Recherche »', 'Cliquer le bouton « OK »', 'Appuyer sur Entrée', 'Passer à la fenêtre « Autre »', 'La demande est accomplie : s’arrêter']));
    expect(c.some((x) => x.label.includes('Grisé') || x.label.includes('Mot de passe'))).toBe(false);
    expect(quotedText(['écris « bonjour Paris » puis enregistre'])).toBe('bonjour Paris');
    expect(quotedText(['rien'])).toBeNull();
    void d;
  });

  it('écrit le texte demandé, marque une pause avant l’action risquée, termine ; indisponible hors Windows', async () => {
    const d = fakeDesktop();
    let turn = 0;
    const e = await elephant((b) => {
      if (b.questions.vrai) return { vrai: { noul: 0.99 } };
      if (b.questions.risky) return { risky: { noul: b.state.includes('Enregistrer') ? 0.8 : 0.05 } };
      turn++;
      if (turn === 1) return { next: { choice: 'e1', probabilities: { e1: 0.92 } }, done: { noul: 0.02 } };
      if (turn === 2) return { next: { choice: 'e2', probabilities: { e2: 0.88 } }, done: { noul: 0.1 } };
      return { next: { choice: 'done', probabilities: { done: 0.9 } }, done: { noul: 0.95 } };
    });
    const t = tempHarness(undefined, { host: 'desktop', desktopDriver: d.driver, quickControl: { platform: 'win32', settleMs: 0 } });
    cleanups.push(t.cleanup);
    const h = t.harness;
    expect((await h.call('quick.status')).available).toBe(false);
    await h.call('settings.update', { decision: { source: 'local', localUrl: e.url }, quickControl: { confirmDelaySec: 1 } });
    await h.call('decision.test');
    expect(await h.call('quick.status')).toMatchObject({ available: true, reason: null });
    await h.call('quick.start', { instruction: 'Écris « Compte rendu de la réunion » puis enregistre' });
    // Pause avant « Enregistrer » (risque 80 %) : on confirme sans attendre l'échéance.
    const paused = await until(h, (s) => s.state?.phase === 'confirm');
    expect(paused.state!.confirm!.label).toBe('Cliquer le bouton « Enregistrer »');
    await h.call('quick.confirm', { proceed: true });
    const end = await until(h, (s) => s.state?.running === false);
    expect(end.state).toMatchObject({ phase: 'done', message: 'Demande accomplie.', window: 'Sans titre - Bloc-notes' });
    expect(end.state!.steps.map((s) => [s.label, s.by, s.ok])).toEqual([
      ['Écrire dans le champ « Zone de texte » : « Compte rendu de la réunion »', 'decision', true],
      ['Cliquer le bouton « Enregistrer »', 'decision', true],
    ]);
    expect(d.log).toEqual(['act e-text set_value Compte rendu de la réunion', 'legacy w-notes click e-save']);
    expect(d.saved()).toBe(true);
    // Le modèle de décision voit les éléments proposés, jamais le champ de mot de passe.
    const first = e.seen.find((b) => b.questions.next)!;
    expect(Object.values(first.questions.next!.criteria!)).toContain('Cliquer le bouton « Enregistrer »');
    expect(JSON.stringify(first.questions.next!.criteria)).not.toContain('Mot de passe');
    // Hors Windows : indisponible.
    const lin = tempHarness(undefined, { host: 'desktop', desktopDriver: d.driver, quickControl: { platform: 'linux' } });
    cleanups.push(lin.cleanup);
    expect((await lin.harness.call('quick.status')).reason).toMatch(/Windows/);
  });

  it('décision hésitante sans renfort : question à l’utilisateur, consigne, puis arrêt', async () => {
    const d = fakeDesktop();
    const e = await elephant((b) => (b.questions.vrai ? { vrai: { noul: 0.99 } } : { next: { choice: 'e2', probabilities: { e2: 0.3, e1: 0.25, help: 0.25, k_enter: 0.2 } }, done: { noul: 0.1 } }));
    const t = tempHarness(undefined, { host: 'desktop', desktopDriver: d.driver, quickControl: { platform: 'win32', settleMs: 0 } });
    cleanups.push(t.cleanup);
    const h = t.harness;
    await h.call('settings.update', { decision: { source: 'local', localUrl: e.url } });
    await h.call('decision.test');
    await h.call('quick.start', { instruction: 'Range le document' });
    const asked = await until(h, (s) => s.state?.phase === 'needs_help');
    expect(asked.state!.message).toMatch(/pas sûr.*30 %/);
    await h.call('quick.guide', { text: 'clique sur Enregistrer' });
    await until(h, (s) => s.state?.phase === 'needs_help' && s.state.guidance.length === 1);
    const stopped = await h.call('quick.stop');
    expect(stopped.state).toMatchObject({ phase: 'stopped', running: false });
    expect(d.log).toEqual([]);
  });
});
