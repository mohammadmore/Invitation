// File storage helpers: durable atomic writes with a one-step backup, detection of damaged
// files, and locks that also work between several server processes (Passenger may run more
// than one copy of the app on the same data folder).

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/** A data file exists but can't be read as JSON, and there is no usable backup of it. */
export class DamagedFileError extends Error {
  status = 503;
  constructor(public file: string) {
    super(`damaged data file: ${file}`);
  }
}

/** Files found damaged since start (shown to the admin on the settings page). */
export const damagedFiles = new Map<string, { at: string; recovered: boolean }>();

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

async function parseFile(file: string): Promise<{ state: 'ok'; data: any } | { state: 'missing' } | { state: 'damaged' }> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if (isMissing(e)) return { state: 'missing' };
    throw e; // no permission, disk error, …: not the same as "no data yet"
  }
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? { state: 'ok', data } : { state: 'damaged' };
  } catch {
    return { state: 'damaged' };
  }
}

/**
 * Read a JSON file. undefined = the file doesn't exist. A damaged file is never treated as
 * empty: the previous version (.bak) is used, or a DamagedFileError is thrown.
 */
export async function readJson<T = any>(file: string): Promise<T | undefined> {
  const main = await parseFile(file);
  if (main.state === 'ok') {
    damagedFiles.delete(file);
    return main.data;
  }
  if (main.state === 'missing') return undefined;
  const backup = await parseFile(`${file}.bak`);
  const recovered = backup.state === 'ok';
  if (damagedFiles.get(file)?.recovered !== recovered) {
    console.error(`[data] ${file} is damaged; ${recovered ? 'using its previous version (.bak)' : 'no usable backup'}`);
    damagedFiles.set(file, { at: new Date().toISOString(), recovered });
  }
  if (backup.state === 'ok') return backup.data;
  throw new DamagedFileError(file);
}

export interface WriteOptions {
  pretty?: boolean;
  mode?: number;
  /** Flush to disk before replacing the old version (skip for data that is written often and is not critical) */
  sync?: boolean;
}

/**
 * Write-then-rename, so a crash or restart mid-write (e.g. Passenger recycling the app)
 * never leaves a half-written file behind: readers see either the old or the new version.
 * The version being replaced is kept as <file>.bak; a damaged one is set aside, not erased.
 */
export async function writeJson(file: string, data: unknown, { pretty = true, mode, sync = true }: WriteOptions = {}) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await fs.open(tmp, 'w', mode);
    try {
      await handle.writeFile(pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data));
      if (sync) await handle.sync();
    } finally {
      await handle.close();
    }
    if (damagedFiles.has(file)) {
      await fs.rename(file, `${file}.damaged-${Date.now()}`).catch(() => {});
      damagedFiles.delete(file);
    } else {
      // Hard link: keeps the old content without copying it.
      await fs.rm(`${file}.bak`, { force: true });
      await fs.link(file, `${file}.bak`).catch(e => (isMissing(e) ? undefined : fs.copyFile(file, `${file}.bak`))); // (some file systems have no hard links)
    }
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** Remove temporary files left behind by a crash (older than an hour). */
export async function cleanTmp(dir: string) {
  for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
    if (!f.endsWith('.tmp') && !f.includes('.lock.')) continue;
    const full = path.join(dir, f);
    const st = await fs.stat(full).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 3_600_000) await fs.rm(full, { force: true });
  }
}

/** Run `fn` over `items`, at most `size` at a time. */
export async function mapLimit<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------- locks

const HEARTBEAT_MS = 3_000;
/** A lock file nobody refreshed for this long belongs to a process that died. */
const STALE_MS = 15_000;
const WAIT_MAX_MS = 40_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Named locks: calls with the same name run one after another, both inside this process
 * (a queue) and across processes (a lock file that the holder keeps fresh).
 */
export function createLocks(dir: string) {
  const queues = new Map<string, Promise<unknown>>();

  async function acquire(name: string): Promise<() => Promise<void>> {
    const file = path.join(dir, `${name}.lock`);
    const token = `${process.pid}:${crypto.randomUUID()}`;
    const started = Date.now();
    for (let tries = 0; ; tries++) {
      try {
        await fs.writeFile(file, token, { flag: 'wx' });
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      await breakStale(file);
      if (Date.now() - started > WAIT_MAX_MS) throw new Error(`lock "${name}" is busy`);
      await sleep(Math.min(100, 4 + tries * 4) * (0.5 + Math.random()));
    }
    const beat = setInterval(() => {
      const now = new Date();
      fs.utimes(file, now, now).catch(() => {});
    }, HEARTBEAT_MS);
    beat.unref();
    return async () => {
      clearInterval(beat);
      // Only remove our own lock (it may have been taken over if this process was frozen).
      if ((await fs.readFile(file, 'utf8').catch(() => '')) === token) await fs.rm(file, { force: true });
    };
  }

  async function breakStale(file: string) {
    const st = await fs.stat(file).catch(() => null);
    if (!st || Date.now() - st.mtimeMs < STALE_MS) return;
    const seen = await fs.readFile(file, 'utf8').catch(() => null);
    if (seen === null) return;
    const aside = `${file}.${crypto.randomUUID()}`;
    try {
      await fs.rename(file, aside);
    } catch {
      return; // someone else was faster
    }
    // If another process replaced the stale lock in the meantime, give its lock back.
    if ((await fs.readFile(aside, 'utf8').catch(() => seen)) !== seen) await fs.link(aside, file).catch(() => {});
    await fs.rm(aside, { force: true });
  }

  return function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(name) ?? Promise.resolve()).then(async () => {
      const release = await acquire(name);
      try {
        return await fn();
      } finally {
        await release();
      }
    });
    const settled = run.catch(() => {});
    queues.set(name, settled);
    settled.then(() => queues.get(name) === settled && queues.delete(name));
    return run;
  };
}
