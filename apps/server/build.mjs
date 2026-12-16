// Bundle du serveur : un fichier CommonJS (dist/server.cjs, base de l'exécutable autonome Node SEA)
// et l'interface d'administration construite par Vite (dist/web).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const skipWeb = process.argv.includes('--no-web');

const result = await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // Modules optionnels de ws (accélération native) : absents, ws utilise sa version JavaScript.
  external: ['bufferutil', 'utf-8-validate'],
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: `// Monolith Harness Server ${pkg.version}` },
  metafile: true,
  legalComments: 'linked',
  logLevel: 'info',
});
// Fichiers source qui composent le serveur : leur empreinte dit si une modification le touche (publication).
writeFileSync('dist/inputs.json', JSON.stringify(Object.keys(result.metafile.inputs).sort(), null, 2));

if (!skipWeb) {
  rmSync('dist/web', { recursive: true, force: true });
  execFileSync(process.execPath, [fileURLToPath(new URL('../../node_modules/vite/bin/vite.js', import.meta.url)), 'build', '--config', 'web/vite.config.ts'], { stdio: 'inherit', cwd: fileURLToPath(new URL('.', import.meta.url)) });
}
