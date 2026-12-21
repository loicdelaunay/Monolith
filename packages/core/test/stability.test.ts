import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MessagePart, ToolCallRecord } from '@monolith/contracts';
import { grepFiles, walkFiles } from '../src/tools/file-search.ts';
import { tempHarness } from './helpers.ts';
import { RESTORE_MARKER } from '../src/services/ops.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const harness = () => {
  const t = tempHarness();
  cleanups.push(t.cleanup);
  return t;
};
const tool = (id: string, status: ToolCallRecord['status']): MessagePart => ({
  type: 'tool',
  call: { id, name: 'read_file', family: 'sources', effects: [], arguments: '{}', target: 'a.ts', status, result: status === 'done' ? 'contenu' : null, display: null, permission: null, startedAt: null, finishedAt: null },
});

describe('réponse en cours : enregistrement élément par élément', () => {
  it('n’écrit que les éléments modifiés, relit la réponse entière, puis l’écrit une fois à la fin', async () => {
    const h = harness().harness;
    const c = await h.call('conversations.create', { projectId: null, title: 'Longue' });
    const parts: MessagePart[] = [];
    const m = h.messages.create({ conversationId: c.id, role: 'assistant', status: 'streaming', parts });
    const written = () => h.db.get<{ n: number }>('SELECT total_changes() AS n')!.n;
    for (let i = 0; i < 200; i++) parts.push(tool(`c${i}`, 'done'));
    h.messages.saveParts(m.id, parts);
    // Un outil terminé : une seule ligne écrite, quelle que soit la longueur de la réponse.
    parts.push(tool('c200', 'running'));
    let before = written();
    h.messages.saveParts(m.id, parts);
    expect(written() - before).toBe(1);
    parts[200] = tool('c200', 'done');
    before = written();
    h.messages.saveParts(m.id, parts);
    h.messages.saveParts(m.id, parts);
    expect(written() - before).toBe(1);
    // Texte qui grandit sur place.
    parts.push({ type: 'text', text: 'Bon' });
    h.messages.saveParts(m.id, parts);
    (parts[201] as { text: string }).text += 'jour';
    h.messages.saveParts(m.id, parts);
    expect(h.messages.get(m.id).parts).toEqual(parts);
    expect(h.messages.list(c.id)[0]!.parts).toHaveLength(202);
    // Bifurcation pendant la réponse : le contenu actuel est copié.
    const copy = await h.call('conversations.create', { projectId: null, title: 'Copie' });
    h.messages.copyTo(c.id, copy.id, null);
    expect(h.messages.list(copy.id)[0]!.parts).toEqual(parts);
    const final = h.messages.finish(m.id, { status: 'complete', parts, usage: null, error: null, durationMs: 1, firstTokenMs: null });
    expect(final.parts).toEqual(parts);
    expect(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM message_live_parts')!.n).toBe(0);
    expect(h.conversations.search('bonjour').map((r) => r.conversationId)).toContain(c.id);
  });

  it('arrêt brutal : contenu partiel retrouvé au redémarrage, outil en cours marqué interrompu', async () => {
    const t = harness();
    const c = await t.harness.call('conversations.create', { projectId: null, title: 'Coupée' });
    const m = t.harness.messages.create({ conversationId: c.id, role: 'assistant', status: 'streaming', parts: [] });
    t.harness.messages.saveParts(m.id, [{ type: 'text', text: 'Je regarde le fichier' }, tool('c1', 'done'), tool('c2', 'running')]);
    // Second moteur sur les mêmes données : ce que ferait un redémarrage après un plantage.
    const again = tempHarness(t.dir);
    cleanups.push(again.cleanup);
    const r = again.harness.messages.get(m.id);
    expect(r.status).toBe('interrupted');
    expect(r.parts.map((p) => (p.type === 'tool' ? p.call.status : p.type))).toEqual(['text', 'done', 'interrupted']);
    expect(again.harness.conversations.search('regarde')).toHaveLength(1);
  });

  it('message supprimé pendant la réponse : aucune erreur, aucun reste', async () => {
    const h = harness().harness;
    const c = await h.call('conversations.create', { projectId: null, title: 'Supprimée' });
    const m = h.messages.create({ conversationId: c.id, role: 'assistant', status: 'streaming', parts: [] });
    h.messages.saveParts(m.id, [tool('c1', 'done')]);
    h.conversations.delete(c.id);
    expect(() => h.messages.saveParts(m.id, [tool('c1', 'done'), tool('c2', 'done')])).not.toThrow();
    expect(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM message_live_parts')!.n).toBe(0);
  });
});

describe('recherche de fichiers dans un thread séparé', () => {
  it('parcours : dossiers ignorés, motif, profondeur, boucle de liens', async () => {
    const { dir } = harness();
    const root = join(dir, 'projet');
    for (const d of ['src/lib', 'node_modules/x']) mkdirSync(join(root, d), { recursive: true });
    for (const f of ['a.ts', 'src/b.ts', 'src/lib/c.md', 'node_modules/x/d.ts']) writeFileSync(join(root, f), 'Bonjour\nle MONDE\n');
    // Lien vers un dossier parent (« junction » sous Windows : aucun droit particulier nécessaire).
    symlinkSync(root, join(root, 'src', 'boucle'), 'junction');
    expect((await walkFiles(root, { max: 100 })).paths).toEqual(['a.ts', 'src/b.ts', 'src/lib/c.md']);
    expect((await walkFiles(root, { max: 100, pattern: '**/*.ts' })).paths).toEqual(['a.ts', 'src/b.ts']);
    expect((await walkFiles(root, { max: 100, pattern: 'node_modules/**/*.ts' })).paths).toEqual(['node_modules/x/d.ts']);
    expect((await walkFiles(root, { max: 100, includeDirs: true, recursive: false })).paths).toEqual(['a.ts', 'src/']);
    expect(await walkFiles(root, { max: 1 })).toEqual({ paths: ['a.ts'], truncated: true });
    expect((await grepFiles(root, /^le m/i, { maxHits: 10, glob: '**/*.ts' })).hits).toEqual([
      { path: 'a.ts', line: 2, text: 'le MONDE' },
      { path: 'src/b.ts', line: 2, text: 'le MONDE' },
    ]);
    expect((await grepFiles(root, 'Monde', { maxHits: 2 })).hits).toHaveLength(2);
  });

  it('expression régulière explosive : arrêtée au délai, moteur disponible pendant ce temps, recherche suivante normale', async () => {
    const { dir } = harness();
    const root = join(dir, 'regex');
    mkdirSync(root);
    writeFileSync(join(root, 'a.txt'), `${'a'.repeat(60)}!`);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    await expect(grepFiles(root, /^(a+)+$/, { maxHits: 1, timeoutMs: 1000 })).rejects.toThrow(/trop coûteuse/);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(15);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await expect(grepFiles(root, /^(a+)+$/, { maxHits: 1, signal: controller.signal })).rejects.toThrow();
    // Plus de recherches que de threads : toutes aboutissent.
    const many = await Promise.all(Array.from({ length: 12 }, () => grepFiles(root, 'aaa', { maxHits: 1 })));
    expect(many.every((r) => r.hits.length === 1)).toBe(true);
  });
});

describe('sauvegarde quotidienne et base illisible', () => {
  it('une par jour, les plus anciennes supprimées, les manuelles jamais ; 0 : désactivée', async () => {
    const h = harness().harness;
    const dir = h.layout.backups;
    await h.call('conversations.create', { projectId: null, title: 'À garder' });
    expect(await h.backups.runDaily(0)).toBeNull();
    const manual = await h.call('backup.create');
    const first = await h.backups.runDaily(2);
    expect(first).toMatchObject({ kind: 'auto' });
    expect(await h.backups.runDaily(2)).toBeNull();
    // Trois jours plus tard : seules les deux dernières restent.
    for (let day = 3; day >= 1; day--) {
      for (const b of h.backups.list()) if (b.kind === 'auto') utimesSync(join(dir, b.name), new Date(Date.parse(b.createdAt) - 86_400_000), new Date(Date.parse(b.createdAt) - 86_400_000));
      expect(await h.backups.runDaily(2)).not.toBeNull();
    }
    const kinds = h.backups.list().map((b) => b.kind);
    expect(kinds.filter((k) => k === 'auto')).toHaveLength(2);
    expect(h.backups.list().map((b) => b.name)).toContain(manual.name);
    expect(existsSync(join(dir, first!.name))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.includes('.partial'))).toEqual([]);
  });

  it('base illisible : la dernière sauvegarde qui s’ouvre est proposée, puis restaurée ; le fichier abîmé est gardé', async () => {
    const t = harness();
    const { database, backups } = t.harness.layout;
    await t.harness.call('conversations.create', { projectId: null, title: 'Retrouvée' });
    const good = (await t.harness.backups.runDaily(3))!;
    await t.harness.close();
    for (const ext of ['-wal', '-shm']) rmSync(`${database}${ext}`, { force: true });
    writeFileSync(database, 'ceci n’est pas une base'.repeat(200));
    // Copie abîmée plus récente : ignorée.
    writeFileSync(join(backups, 'monolith-manual-abimee.sqlite'), 'illisible'.repeat(100));
    let error: { code?: string; details?: Record<string, unknown> } = {};
    try {
      tempHarness(t.dir);
    } catch (e) {
      error = e as typeof error;
    }
    expect(error).toMatchObject({ code: 'storage', details: { unreadable: true, backupDir: backups, backup: { name: good.name } } });
    writeFileSync(join(backups, RESTORE_MARKER), JSON.stringify({ name: good.name }));
    const again = tempHarness(t.dir);
    cleanups.push(again.cleanup);
    expect((await again.harness.call('conversations.list', {})).map((c) => c.title)).toEqual(['Retrouvée']);
    expect(readdirSync(backups).some((f) => f.startsWith('monolith-manual-avant-restauration-'))).toBe(true);
  });
});
