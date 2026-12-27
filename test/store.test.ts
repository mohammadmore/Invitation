import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createStats, UTM_OTHER } from '../server/stats';
import { createLocks, DamagedFileError, readJson, writeJson } from '../server/store';
import { sleep, tempDir } from './helpers';

test('a damaged file falls back to its previous version and is never treated as empty', async () => {
  const f = path.join(await tempDir(), 'x.json');
  assert.equal(await readJson(f), undefined);
  await writeJson(f, [1]);
  await writeJson(f, [1, 2]);
  await fs.writeFile(f, '[1, 2');
  assert.deepEqual(await readJson(f), [1]);
  await fs.writeFile(`${f}.bak`, '');
  await assert.rejects(readJson(f), DamagedFileError);
});

test('writing over a damaged file sets it aside instead of destroying it', async () => {
  const dir = await tempDir();
  const f = path.join(dir, 'x.json');
  await fs.writeFile(f, '{"half":');
  await assert.rejects(readJson(f), DamagedFileError);
  await writeJson(f, { ok: true });
  assert.deepEqual(await readJson(f), { ok: true });
  const aside = (await fs.readdir(dir)).find(n => n.includes('.damaged-'));
  assert.ok(aside);
  assert.equal(await fs.readFile(path.join(dir, aside), 'utf8'), '{"half":');
});

test('locks exclude each other between separate lock managers (= processes)', async () => {
  const dir = await tempDir();
  const locks = [createLocks(dir), createLocks(dir), createLocks(dir)];
  let inside = 0;
  let total = 0;
  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      locks[i % 3]('same', async () => {
        assert.equal(++inside, 1);
        const read = total;
        await sleep(2);
        total = read + 1;
        inside--;
      }),
    ),
  );
  assert.equal(total, 30);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('a failed action releases its lock', async () => {
  const withLock = createLocks(await tempDir());
  await assert.rejects(withLock('a', async () => Promise.reject(new Error('x'))));
  assert.equal(await withLock('a', async () => 7), 7);
});

test('statistics: two processes add up, odd names are harmless, sources are limited', async () => {
  const dir = await tempDir();
  const locks = await tempDir();
  const make = () => createStats({ dir, withLock: createLocks(locks), exists: async () => true });
  const [a, b] = [make(), make()];
  for (let i = 0; i < 5; i++) {
    a.bump('one', 'view', { utm: '__proto__' });
    b.bump('one', 'view', { link: 'constructor' });
  }
  for (let i = 0; i < 300; i++) a.bump('two', 'view', { utm: `s${i}` });
  await Promise.all([a.flush(), b.flush()]);
  await Promise.all([a.flush(), b.flush()]);
  const one = await a.read('one');
  assert.equal(Object.values(one.days).reduce((n, d) => n + (d.view ?? 0), 0), 10);
  assert.equal(({} as any).view, undefined);
  const two = await b.read('two');
  assert.ok(Object.keys(two.utm).length <= 201 && UTM_OTHER in two.utm);
});
