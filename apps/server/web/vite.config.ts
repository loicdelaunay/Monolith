import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { DEFAULT_SETTINGS, messages } from '../../../packages/contracts/src/index.ts';

/**
 * Liste des skills (identifiants, noms et descriptions en français) générée à la construction : l'interface
 * n'embarque pas toutes les traductions, et l'empreinte du serveur ne change que si ces textes changent.
 */
function skillsModule(): Plugin {
  const names = messages.fr.skills.names as Record<string, string>;
  const desc = messages.fr.skills.desc as Record<string, string>;
  const list = Object.keys(DEFAULT_SETTINGS.skills.enabled).map((id) => ({ id, name: names[id] ?? id, desc: desc[id] ?? '' }));
  return {
    name: 'monolith-skills',
    resolveId: (id) => (id === 'virtual:skills' ? '\0virtual:skills' : null),
    load: (id) => (id === '\0virtual:skills' ? `export default ${JSON.stringify(list)};` : null),
  };
}

// Interface d'administration du serveur : construite dans dist/web, intégrée à l'exécutable autonome.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/',
  plugins: [vue(), skillsModule()],
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    sourcemap: false,
  },
  server: { proxy: { '/api': 'http://127.0.0.1:5800', '/ws': { target: 'ws://127.0.0.1:5800', ws: true } } },
});
