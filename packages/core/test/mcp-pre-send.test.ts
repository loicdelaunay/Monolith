import { afterEach, describe, expect, it } from 'vitest';
import { tempHarness } from './helpers.ts';

/**
 * Bouton d'envoi grisé pendant de longues secondes : avant chaque envoi en mode Agent, les serveurs MCP
 * actifs étaient attendus jusqu'à leur délai d'initialisation (60 s), et un serveur en échec était
 * réessayé à chaque message. L'attente est désormais bornée et un échec récent n'est pas rejoué.
 */
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function setup(script: string) {
  const t = tempHarness();
  cleanups.push(t.cleanup);
  const h = t.harness;
  const c = await h.call('conversations.create', { projectId: null });
  await h.call('mcp.create', { name: 'lent', transport: 'stdio', config: { command: process.execPath, args: ['-e', script] }, enabled: true });
  return { h, mcp: t.harness.mcp, conversationId: c.id };
}

describe('connexion des serveurs MCP avant un envoi', () => {
  it('n’attend pas plus que la limite un serveur qui ne répond pas', async () => {
    const { mcp, conversationId } = await setup('setInterval(() => {}, 1e9)');
    const t0 = Date.now();
    const errors = await mcp.ensureConnected(conversationId, process.cwd(), 300);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(errors).toEqual([expect.stringContaining('lent : connexion toujours en cours')]);
  });

  it('ne rejoue pas à chaque envoi un serveur qui vient d’échouer', async () => {
    const { mcp, h, conversationId } = await setup('process.exit(3)');
    const first = await mcp.ensureConnected(conversationId, process.cwd(), 10_000);
    expect(first).toEqual([expect.stringContaining('s’est arrêté (code 3)')]);
    const t0 = Date.now();
    const second = await mcp.ensureConnected(conversationId, process.cwd(), 10_000);
    expect(Date.now() - t0).toBeLessThan(100);
    expect(second).toEqual([expect.stringMatching(/s’est arrêté \(code 3\).*nouvel essai automatique dans \d+ s/)]);
    // La connexion manuelle (Réglages › MCP) n'est pas concernée.
    const [server] = await h.call('mcp.list');
    await expect(h.call('mcp.connect', { id: server!.id })).rejects.toThrow('code 3');
  });
});
