// Builds release/expo-invite-app and release/expo-invite-app.zip. The zip is extracted in the
// home folder of the host. The server bundle already contains all its dependencies: no
// `npm install` is needed there.
import { execFileSync } from 'node:child_process';
import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://studio.asvashop.com/in').replace(/\/+$/, '');
const run = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], ...opts }).trim();
let commit = '';
try {
  commit = run('git', ['rev-parse', '--short', 'HEAD']);
} catch {
  /* not a git checkout */
}
const version = [new Date().toISOString().slice(0, 10), commit].filter(Boolean).join(' · ');

const out = 'release/expo-invite-app';
rmSync('release', { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync('dist', `${out}/dist`, { recursive: true });
cpSync('dist-server', `${out}/dist-server`, { recursive: true });
copyFileSync('.env.example', `${out}/.env.example`);
copyFileSync('docs/install.html', `${out}/install-guide.html`);
writeFileSync(`${out}/app.js`, readFileSync('scripts/app.cjs', 'utf8').replace('__PUBLIC_URL__', PUBLIC_URL).replace('__VERSION__', version));
writeFileSync(
  `${out}/package.json`,
  JSON.stringify({ name: 'expo-invitation-builder', private: true, type: 'commonjs', main: 'app.js', engines: { node: '>=18' }, scripts: { start: 'node app.js' } }, null, 2) + '\n',
);
try {
  run('zip', ['-qr9', 'expo-invite-app.zip', 'expo-invite-app'], { cwd: 'release' });
  console.log(`release/expo-invite-app.zip is ready for ${PUBLIC_URL} – see docs/install.html.`);
} catch {
  console.log(`${out} is ready for ${PUBLIC_URL} (no "zip" command here: compress this folder yourself) – see docs/install.html.`);
}
