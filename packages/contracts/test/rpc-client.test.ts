import { describe, expect, it } from 'vitest';
import { createRpcClient } from '../src/rpc-client.ts';
import { HarnessError } from '../src/errors.ts';

describe('client RPC', () => {
  it('rejette les appels en cours quand le moteur est remplacé (ils n’auraient jamais de réponse)', async () => {
    let reset = () => {};
    let deliver: (m: unknown) => void = () => {};
    const sent: number[] = [];
    const client = createRpcClient({
      send: (m) => void sent.push(m.id),
      onMessage: (l) => void (deliver = l),
      onReset: (l) => void (reset = l),
    });
    const lost = client.call('app.info');
    reset();
    await expect(lost).rejects.toBeInstanceOf(HarnessError);
    await expect(lost).rejects.toMatchObject({ code: 'unavailable' });
    // Les appels suivants passent normalement par le nouveau moteur.
    const next = client.call('app.info');
    deliver({ t: 'result', id: sent.at(-1), ok: true, value: { version: 'x' } });
    await expect(next).resolves.toEqual({ version: 'x' });
  });
});
