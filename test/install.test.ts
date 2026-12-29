// The package as it is installed on a host: extracted in the home folder, without any settings.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { before, test } from 'node:test';
import { tempDir, until } from './helpers';

const ROOT = path.join(import.meta.dirname, '..');
let port = 21_000 + (process.pid % 20_000);

before(() => void execFileSync(process.execPath, ['scripts/release.mjs'], { cwd: ROOT }));

async function install(where = 'expo-invite-app') {
  const home = await tempDir();
  const app = path.join(home, where);
  await fs.cp(path.join(ROOT, 'release/expo-invite-app'), app, { recursive: true });
  return { home, app, data: path.join(home, 'expo-invite-data') };
}
async function run<T>(at: { home: string; app: string }, env: Record<string, string>, fn: (get: (url: string, password?: string) => Promise<Response>) => Promise<T>) {
  const p = ++port;
  const child = spawn(process.execPath, ['app.js'], { cwd: at.app, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: at.home, PORT: String(p), ...env } });
  const get = (url: string, password = '') => fetch(`http://127.0.0.1:${p}/in${url}`, { headers: password ? { 'x-admin-password': password } : {} });
  try {
    await until(() => get('/').then(() => true, () => false), 10_000);
    return await fn(get);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => child.once('exit', r));
  }
}
const password = async (dir: string) => (await fs.readFile(path.join(dir, 'admin-password.txt'), 'utf8')).trim();

test('works without settings: private data folder in the home folder and a generated password', async () => {
  const at = await install();
  await run(at, {}, async get => {
    assert.equal((await get('/')).status, 200);
    const pw = await password(at.data);
    assert.match(pw, /^\w{4}(-\w{4}){3}$/);
    assert.equal((await fs.stat(path.join(at.data, 'admin-password.txt'))).mode & 0o077, 0);
    assert.equal((await get('/api/records')).status, 403);
    const health = (await (await get('/api/health', pw)).json()) as any;
    assert.equal(health.dataDir, at.data);
    assert.equal(health.publicUrl, 'https://studio.asvashop.com/in');
    assert.ok(health.dataOutsideApp && health.passwordStrong && health.version);
  });
  // The owner writes their own password into the file
  await fs.writeFile(path.join(at.data, 'admin-password.txt'), '\uFEFFMy-Own-Password-1\r\n');
  await run(at, {}, async get => assert.equal((await get('/api/records', 'My-Own-Password-1')).status, 200));
});

test('data never lands in a public web folder', async () => {
  const at = await install('public_html/in');
  await run(at, {}, async () => assert.ok(await password(at.data)));
});

test('earlier installations keep their settings and their data', async () => {
  const at = await install();
  const own = path.join(at.home, 'elsewhere');
  await run(at, { DATA_DIR: own, ADMIN_PASSWORD: 'Old-Password-1' }, async get => assert.equal(((await (await get('/api/health', 'Old-Password-1')).json()) as any).dataDir, own));
  await assert.rejects(fs.stat(path.join(own, 'admin-password.txt')));
  await assert.rejects(fs.stat(at.data));
  await fs.mkdir(path.join(at.app, 'data/invitations'), { recursive: true });
  await run(at, { ADMIN_PASSWORD: 'Old-Password-1' }, async get => assert.equal(((await (await get('/api/health', 'Old-Password-1')).json()) as any).dataDir, path.join(at.app, 'data')));
});

test('an incomplete upload is explained on the page', async () => {
  const at = await install();
  await fs.rm(path.join(at.app, 'dist'), { recursive: true });
  await run(at, {}, async get => {
    const r = await get('/');
    assert.equal(r.status, 503);
    assert.match(await r.text(), /دوباره آپلود/);
  });
});
