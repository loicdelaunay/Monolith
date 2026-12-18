import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { tempHarness } from './helpers.ts';
import { guessLanguage } from '../src/services/speech.ts';
import { speechDependencies } from '../src/local/ai-manifests.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('synthèse vocale', () => {
  it('langue de la réponse : français ou anglais, à égalité celle par défaut', () => {
    expect(guessLanguage('Voici la réponse : le serveur redémarre dans trois secondes et il est prêt.')).toBe('fr');
    expect(guessLanguage('Here is the answer: the server restarts in three seconds and it is ready.')).toBe('en');
    expect(guessLanguage('OK 42', 'en')).toBe('en');
    expect(guessLanguage('OK 42', 'fr')).toBe('fr');
  });

  it('PyTorch CPU : version « +cpu » sous Linux seulement', () => {
    expect(speechDependencies('linux')).toContain('torch==2.16.0+cpu');
    expect(speechDependencies('win32')).toContain('torch==2.16.0');
    expect(speechDependencies('win32')).toContain('pocket-tts==4.0.1');
  });

  it('API d’une connexion (/audio/speech, MP3) ; voix du système jouée par l’interface ; Pocket TTS absent signalé ; réglages validés', async () => {
    const seen: { url?: string; auth?: string; body: Record<string, unknown> }[] = [];
    const mp3 = Buffer.from('ID3fake-mp3-data');
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) as Record<string, unknown> });
        res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(mp3);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const t = tempHarness();
    cleanups.push(t.cleanup);
    const h = t.harness;
    // Par défaut : voix du système, prête, jouée par l'interface.
    expect(await h.call('speech.status')).toMatchObject({ engine: 'system', ready: true });
    await expect(h.call('speech.synthesize', { text: 'Bonjour' })).rejects.toThrow(/interface/);
    // Pocket TTS pas installé : erreur claire, rien n'est téléchargé.
    await h.call('settings.update', { speech: { engine: 'local' } });
    expect(await h.call('speech.status')).toMatchObject({ engine: 'local', ready: false });
    await expect(h.call('speech.synthesize', { text: 'Bonjour' })).rejects.toThrow(/non installé/);
    // Voix inconnue ou moteur invalide : ignorés.
    await h.call('settings.update', { speech: { localVoiceFr: 'cosette', engine: 'nope' as never } });
    expect((await h.call('settings.get')).speech).toMatchObject({ engine: 'local', localVoiceFr: 'estelle' });
    // API compatible OpenAI.
    const p = await h.call('providers.create', { name: 'Mistral', kind: 'openai-compatible', preset: 'custom', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, apiKey: 'sk-test-speech' });
    await h.call('settings.update', { speech: { engine: 'api', apiProviderId: p.id, apiModel: 'voxtral-mini-tts-2603', apiVoice: '' } });
    expect(await h.call('speech.status')).toMatchObject({ engine: 'api', ready: true, label: 'Mistral / voxtral-mini-tts-2603' });
    const r = await h.call('speech.synthesize', { text: '  Bonjour, je suis Monolith.  ' });
    expect(r).toMatchObject({ format: 'mp3', engine: 'api', sampleRate: null });
    expect(Buffer.from(r.audioBase64, 'base64').equals(mp3)).toBe(true);
    expect(seen[0]).toMatchObject({ url: '/v1/audio/speech', auth: 'Bearer sk-test-speech', body: { model: 'voxtral-mini-tts-2603', input: 'Bonjour, je suis Monolith.', response_format: 'mp3' } });
    expect(seen[0]!.body).not.toHaveProperty('voice');
    await h.call('settings.update', { speech: { apiVoice: 'alloy' } });
    await h.call('speech.synthesize', { text: 'Hello' });
    expect(seen[1]!.body).toMatchObject({ voice: 'alloy' });
    expect((await h.call('usage.list', {})).filter((u) => u.kind === 'speech' && u.status === 'ok')).toHaveLength(2);
  });
});
