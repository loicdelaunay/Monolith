// Profil isolé de `npm run check:app` : un faux fournisseur, une conversation, un agent avec un dossier, une sauvegarde.
// Usage : node scripts/seed-app-check.ts <dossier-de-données> <port-du-faux-fournisseur> <dossier-de-fichiers>
import { FileProtector, Harness, silentLogger } from '@monolith/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, port, files] = process.argv.slice(2);
mkdirSync(files!, { recursive: true });
writeFileSync(join(files!, 'aiguille.txt'), 'botte de foin\naiguille\n');
const h = new Harness({ host: 'cli', data: { explicit: dir!, exeDir: null }, logger: silentLogger, keyProtector: new FileProtector(), allowFileKeyFallback: true });
const p = await h.call('providers.create', { name: 'Vérification', kind: 'openai-compatible', preset: 'custom', baseUrl: `http://127.0.0.1:${port}/v1` });
await h.call('providers.setModels', { id: p.id, models: [{ id: 'faux', label: 'faux', enabled: true, contextWindow: 100_000, maxOutputTokens: null, source: 'manual', capabilities: { reasoningLevels: [], reasoningSource: 'unknown', rejectedLevels: [], vision: null, tools: true } }] });
await h.call('settings.update', { general: { language: 'fr' }, chat: { defaultProviderId: p.id, defaultModel: 'faux', autoNaming: false, defaultMode: 'chat' }, permissions: { policy: 'allow_all' } });
const project = await h.call('projects.create', { name: 'Projet', icon: 'code', color: '#0f8a7a' });
await h.call('projects.addFolder', { id: project.id, path: files! });
await h.call('conversations.create', { projectId: null, title: 'Vérification' });
const agent = await h.call('conversations.create', { projectId: project.id, title: 'Agent' });
await h.call('conversations.update', { id: agent.id, patch: { mode: 'agent', agentMode: 'execute' } });
await h.call('backup.create');
await h.close();
process.exit(0);
