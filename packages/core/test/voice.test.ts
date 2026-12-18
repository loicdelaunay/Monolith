import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { tempHarness } from './helpers.ts';
import { wavFromFloat32 } from '../src/services/voice.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Une seconde de signal (440 Hz) en PCM float32 mono 16 kHz. */
const tone = () => {
  const b = Buffer.alloc(16000 * 4);
  for (let i = 0; i < 16000; i++) b.writeFloatLE(Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.5, i * 4);
  return b.toString('base64');
};

describe('reconnaissance vocale', () => {
  it('WAV 16 bits mono 16 kHz', () => {
    const wav = wavFromFloat32(tone());
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBe(44 + 16000 * 2);
  });

  it('API de transcription d’une connexion (multipart), langue imposée ; Whisper local absent signalé', async () => {
    const seen: { url?: string; auth?: string; type?: string; body: string }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d: Buffer) => chunks.push(d));
      req.on('end', () => {
        seen.push({ url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: Buffer.concat(chunks).toString('latin1') });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: ' Bonjour Monolith. ' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    // Whisper local par défaut, pas installé : erreur claire, rien n'est téléchargé.
    expect(await h.call('voice.status')).toMatchObject({ engine: 'local', ready: false, label: 'Whisper tiny (local)' });
    await expect(h.call('voice.transcribe', { audioBase64: tone() })).rejects.toThrow(/non installé/);
    const p = await h.call('providers.create', { name: 'OpenAI', kind: 'openai-compatible', preset: 'custom', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, apiKey: 'sk-test-transcription' });
    await h.call('settings.update', { voice: { engine: 'api', apiProviderId: p.id, apiModel: 'whisper-1', language: 'fr' } });
    expect(await h.call('voice.status')).toMatchObject({ engine: 'api', ready: true, label: 'OpenAI / whisper-1' });
    const r = await h.call('voice.transcribe', { audioBase64: tone() });
    expect(r).toMatchObject({ text: 'Bonjour Monolith.', engine: 'api', model: 'whisper-1', language: 'fr', seconds: 1 });
    expect(seen[0]).toMatchObject({ url: '/v1/audio/transcriptions', auth: 'Bearer sk-test-transcription', type: expect.stringContaining('multipart/form-data') });
    expect(seen[0]!.body).toContain('name="model"\r\n\r\nwhisper-1');
    expect(seen[0]!.body).toContain('name="language"\r\n\r\nfr');
    expect(seen[0]!.body).toContain('RIFF');
    expect((await h.call('usage.list', {})).some((u) => u.kind === 'transcription' && u.status === 'ok')).toBe(true);
  });
});
