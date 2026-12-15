import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessagePart } from '@monolith/contracts';
import { mockProvider, sseChunk, standardStream, tempHarness, writeFragmented } from './helpers.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

// PNG 1×1 : image renvoyée par le faux rendu de l'interface de bureau.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
type Body = { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] };
const toolStream = (name: string, args: Record<string, unknown>, id: string) =>
  sseChunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }) + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
const tools = (parts: MessagePart[]) => parts.filter((p): p is Extract<MessagePart, { type: 'tool' }> => p.type === 'tool').map((p) => p.call);

/** Conversation en mode Agent sur l'hôte de bureau ; le modèle enchaîne les appels donnés puis répond. */
async function setup(calls: [string, Record<string, unknown>][], opts: { vision?: boolean | null; bridge?: boolean } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'mh-media-'));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'capture.png'), Buffer.from(PIXEL, 'base64'));
  writeFileSync(join(folder, 'demo.mp4'), 'x');
  writeFileSync(join(folder, 'photo.heic'), 'x');
  const rendered: Record<string, unknown>[] = [];
  const bridge = {
    async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
      if (method !== 'media.render') throw new Error(method);
      rendered.push(params);
      const video = params.kind === 'video';
      return { dataBase64: PIXEL, mime: 'image/png', width: 800, height: 600, sourceWidth: 2400, sourceHeight: 1500, region: { x: 10, y: 20, width: 200, height: 100 }, scale: 4, gridStep: params.grid ? 500 : null, duration: video ? 12 : null, times: video ? [0.7, 2, 3.3] : [] } as T;
    },
  };
  const bodies: Body[] = [];
  const mock = await mockProvider((_req, raw, res) => {
    const body = JSON.parse(raw || '{}') as Body;
    bodies.push(body);
    const step = body.messages.filter((m) => m.role === 'tool').length;
    if (step < calls.length) return writeFragmented(res, toolStream(calls[step]![0], calls[step]![1], `c${step}`), 60);
    return writeFragmented(res, standardStream('Vu.'), 60);
  });
  cleanups.push(mock.close);
  const t = tempHarness(undefined, { host: 'desktop', ...(opts.bridge === false ? {} : { hostBridge: bridge }) });
  cleanups.push(t.cleanup);
  const h = t.harness;
  const project = await h.call('projects.create', { name: 'P' });
  await h.call('projects.addFolder', { id: project.id, path: folder });
  const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
  await h.call('providers.setModels', { id: p.id, models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: opts.vision ?? true, tools: true } }] });
  await h.call('settings.update', { chat: { defaultProviderId: p.id, defaultModel: 'm', autoNaming: false }, permissions: { policy: 'allow_all' } });
  const c = await h.call('conversations.create', { projectId: project.id });
  await h.call('conversations.update', { id: c.id, patch: { mode: 'agent', agentMode: 'plan' } });
  const run = async (text: string) => {
    await h.call('chat.send', { conversationId: c.id, input: { text } });
    await h.generation.idle();
    return (await h.call('messages.list', { conversationId: c.id })).filter((m) => m.role === 'assistant').at(-1)!;
  };
  return { h, c, folder, rendered, bodies, run };
}

describe('lire les images et vidéos', () => {
  it('affiche une zone agrandie d’une image des ressources et la transmet au modèle', async () => {
    const { folder, rendered, bodies, run } = await setup([['view_image', { path: 'capture.png', region: { x: 10, y: 20, width: 200, height: 100 }, zoom: 4, grid: true }]]);
    const msg = await run('Regarde le détail');
    const call = tools(msg.parts)[0]!;
    expect(call).toMatchObject({ name: 'view_image', status: 'done', display: { kind: 'image' } });
    expect(call.result).toContain('Image « capture.png » : 2400 × 1500 px. Vue jointe : zone x=10, y=20, 200 × 100 px, agrandie ×4 → 800 × 600 px ; grille tous les 500 px');
    expect(rendered).toEqual([{ path: expect.any(String), kind: 'image', region: { x: 10, y: 20, width: 200, height: 100 }, zoom: 4, grid: true, pixelated: false }]);
    // Chemin résolu dans la portée : même fichier (Windows : nom long, pas le nom court 8.3 du dossier temporaire).
    expect(realpathSync.native(String(rendered[0]!.path))).toBe(realpathSync.native(join(folder, 'capture.png')));
    // Plan : lecture seule, l'outil est proposé ; l'image produite part avec la requête suivante.
    expect(bodies[0]!.tools!.map((t) => t.function.name)).toEqual(expect.arrayContaining(['view_image', 'view_video']));
    expect(JSON.stringify(bodies[1]!.messages)).toContain('data:image/png;base64,');
  });

  it('planche d’images d’une vidéo, image de la conversation et erreurs explicites', async () => {
    const { rendered, run } = await setup([
      ['view_video', { path: 'demo.mp4' }],
      ['view_image', { attachment: 1 }],
      ['view_image', { path: 'photo.heic' }],
      ['view_image', { path: 'demo.mp4' }],
      ['view_image', { path: '../ailleurs.png' }],
      ['view_image', { path: 'capture.png', region: { x: 0, y: 0, width: 0, height: 10 } }],
    ]);
    const calls = tools((await run('Regarde')).parts);
    expect(calls[0]!.result).toContain('Vidéo « demo.mp4 » : 2400 × 1500 px, 12 s. Planche de 3 images jointe');
    expect(rendered[0]).toMatchObject({ kind: 'video', frames: 9, time: null });
    // Image n° 1 de la conversation : la planche qui vient d'être produite.
    expect(calls[1]!).toMatchObject({ status: 'done' });
    expect(calls[1]!.result).toMatch(/^Image « video-\d+\.jpg »/);
    expect(calls.slice(2).map((c) => [c.status, c.result])).toEqual([
      ['error', expect.stringContaining('Format .heic non lu par les décodeurs intégrés')],
      ['error', expect.stringContaining('pas une image prise en charge')],
      ['error', expect.stringMatching(/hors|autoris|portée/i)],
      ['error', expect.stringContaining('Zone invalide')],
    ]);
    expect(rendered).toHaveLength(2);
  });

  it('n’est proposé ni sans interface de bureau ni aux modèles sans vision', async () => {
    const cli = await setup([], { bridge: false });
    await cli.run('Bonjour');
    expect(cli.bodies[0]!.tools?.some((t) => t.function.name.startsWith('view_'))).toBe(false);
    const blind = await setup([], { vision: false });
    await blind.run('Bonjour');
    expect(blind.bodies[0]!.tools?.some((t) => t.function.name.startsWith('view_'))).toBe(false);
  });
});
