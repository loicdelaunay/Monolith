import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderModel } from '@monolith/contracts';
import { modelName } from '@monolith/contracts';
import { mockProvider, tempHarness } from './helpers.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const caps = { reasoningLevels: [], reasoningSource: 'unknown' as const, rejectedLevels: [], vision: null, tools: null };

/** Fournisseur compatible OpenAI dont le catalogue (`/models`) est modifiable pendant le test. */
async function setup() {
  let catalog: string[] = [];
  const mock = await mockProvider((req, _raw, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url?.endsWith('/models') ? { data: catalog.map((id) => ({ id, object: 'model' })) } : {}));
  });
  cleanups.push(mock.close);
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const p = await h.call('providers.create', { name: 'Mock', kind: 'openai-compatible', preset: 'custom', baseUrl: mock.url });
  return { h, id: p.id, setCatalog: (ids: string[]) => (catalog = ids) };
}

describe('mise à jour des modèles depuis le catalogue', () => {
  it('ajoute ce qui manque, retire ce qui n’existe plus et ne touche pas au reste', async () => {
    const { h, id, setCatalog } = await setup();
    const models: ProviderModel[] = [
      // Gardé tel quel : choix, limites, capacités et alias.
      { id: 'garde', label: 'Gardé', alias: 'Mon modèle', enabled: true, contextWindow: 32_000, maxOutputTokens: 4_000, source: 'catalog', capabilities: { ...caps, reasoningLevels: ['low', 'high'], reasoningSource: 'user' } },
      // Retiré du catalogue du fournisseur.
      { id: 'ancien', label: 'Ancien', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'catalog', capabilities: caps },
      // Ajouté à la main : jamais retiré.
      { id: 'a-la-main', label: 'À la main', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'manual', capabilities: caps },
    ];
    await h.call('providers.setModels', { id, models });
    setCatalog(['garde', 'nouveau-1', 'nouveau-2']);

    const r = await h.call('providers.syncModels', { id });
    expect(r.added).toEqual(['nouveau-1', 'nouveau-2']);
    expect(r.removed).toEqual(['ancien']);
    expect(r.provider.models.map((m) => [m.id, m.enabled])).toEqual([
      ['garde', true],
      ['a-la-main', true],
      ['nouveau-1', false],
      ['nouveau-2', false],
    ]);
    expect(r.provider.models[0]).toEqual(models[0]);
    // Enregistré : relu depuis la base.
    expect((await h.call('providers.list')).find((p) => p.id === id)!.models.map((m) => m.id)).toEqual(['garde', 'a-la-main', 'nouveau-1', 'nouveau-2']);

    // Rien de neuf : aucune écriture.
    const again = await h.call('providers.syncModels', { id });
    expect(again).toMatchObject({ added: [], removed: [] });
  });

  it('ne retire rien quand le fournisseur renvoie un catalogue vide', async () => {
    const { h, id, setCatalog } = await setup();
    await h.call('providers.setModels', { id, models: [{ id: 'm', label: 'm', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'catalog', capabilities: caps }] });
    setCatalog([]);
    await expect(h.call('providers.syncModels', { id })).rejects.toThrow(/catalogue vide/);
    expect((await h.call('providers.list')).find((p) => p.id === id)!.models.map((m) => m.id)).toEqual(['m']);
  });
});

describe('alias de modèle', () => {
  it('est enregistré, nettoyé et affiché à la place du libellé', async () => {
    const { h, id } = await setup();
    const saved = await h.call('providers.setModels', {
      id,
      models: [
        { id: 'a', label: 'Libellé A', alias: '  Rapide  ', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'catalog', capabilities: caps },
        { id: 'b', label: 'Libellé B', alias: '   ', enabled: true, contextWindow: null, maxOutputTokens: null, source: 'catalog', capabilities: caps },
      ],
    });
    expect(saved.models.map((m) => [m.alias, modelName(m)])).toEqual([
      ['Rapide', 'Rapide'],
      [null, 'Libellé B'],
    ]);
    // Conservé par l'actualisation des capacités et la duplication de la connexion.
    const refreshed = await h.call('providers.refreshModels', { id });
    expect(refreshed.models[0]!.alias).toBe('Rapide');
    const copy = await h.call('providers.duplicate', { id });
    expect(copy.models[0]!.alias).toBe('Rapide');
  });
});
