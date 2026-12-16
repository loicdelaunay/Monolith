// Exécutable autonome du serveur (Node SEA) : bundle CommonJS + interface web intégrés au binaire de Node.
// Produit dist/MonolithHarness-Server-v<version>-<plateforme>[.exe] et vérifie qu'il démarre (--version).
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const platform = process.platform === 'win32' ? 'win-x64.exe' : process.platform === 'linux' ? 'linux-x64' : process.platform === 'darwin' ? 'macos' : null;
if (!platform) throw new Error(`Plateforme non prise en charge : ${process.platform}`);
if (process.arch !== 'x64' && platform !== 'macos') throw new Error(`Architecture non prise en charge : ${process.arch} (x64 attendu)`);

if (!process.argv.includes('--no-build')) execFileSync(process.execPath, [join(root, 'build.mjs')], { cwd: root, stdio: 'inherit' });
if (!existsSync(join(dist, 'server.cjs')) || !existsSync(join(dist, 'web', 'index.html'))) throw new Error('Bundle absent : lancez d’abord npm run build -w @monolith/server');

// Interface d'administration : chaque fichier devient un asset « web/<chemin> ».
const assets = {};
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else assets[`web/${relative(join(dist, 'web'), full).split(sep).join('/')}`] = full;
  }
};
walk(join(dist, 'web'));

const blob = join(dist, 'sea-prep.blob');
const config = join(dist, 'sea-config.json');
writeFileSync(config, JSON.stringify({ main: join(dist, 'server.cjs'), output: blob, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false, assets }, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });

const exe = join(dist, `MonolithHarness-Server-v${pkg.version}-${platform}`);
rmSync(exe, { force: true });
copyFileSync(process.execPath, exe);
if (process.platform !== 'win32') chmodSync(exe, 0o755);
// Windows : la signature de node.exe devient invalide une fois le binaire modifié ; elle est retirée si signtool est présent.
if (process.platform === 'win32') {
  try {
    execFileSync('signtool', ['remove', '/s', exe], { stdio: 'ignore' });
  } catch {
    /* signtool absent : binaire non signé, fonctionnel */
  }
}
const postject = join(root, '..', '..', 'node_modules', 'postject', 'dist', 'cli.js');
execFileSync(process.execPath, [postject, exe, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])], { stdio: 'inherit' });
rmSync(blob, { force: true });

const out = execFileSync(exe, ['--version'], { encoding: 'utf8', timeout: 30_000 }).trim();
if (!out.startsWith(pkg.version)) throw new Error(`L’exécutable annonce « ${out} » au lieu de ${pkg.version}`);
console.log(`Exécutable autonome : ${exe} (${(statSync(exe).size / 1024 / 1024).toFixed(1)} Mo) — ${out}`);
