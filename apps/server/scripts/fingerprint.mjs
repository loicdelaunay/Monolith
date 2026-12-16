// Empreinte du serveur construit (dist/server.cjs et dist/web), sans son numéro de version : elle change
// seulement si une modification touche le serveur. La CI la compare à celle de la dernière release server-v*.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const files = [join(dist, 'server.cjs')];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else files.push(full);
  }
};
walk(join(dist, 'web'));
const hash = createHash('sha256');
for (const f of files) {
  hash.update(relative(dist, f).split(sep).join('/'));
  hash.update('\0');
  const data = readFileSync(f);
  // Le numéro de version n'est pas une modification du serveur.
  hash.update(/\.(cjs|js|html|css|json)$/.test(f) ? Buffer.from(data.toString('utf8').split(version).join('0.0.0-version')) : data);
  hash.update('\0');
}
console.log(hash.digest('hex'));
