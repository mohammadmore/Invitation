// Visit statistics: aggregated counters only – no IPs or personal data.
//
// Each process collects increments in memory and adds them to the file every few seconds
// under a lock, so several processes (or a restart) never overwrite each other's counts.

import path from 'node:path';
import { tehranDay, UNSAFE_KEYS } from '../src/shared/tracking';
import { DamagedFileError, readJson, writeJson } from './store';

export type DayStats = Record<string, number>;
/** days: totals per day · links: per link key per day · utm: per "source / campaign" totals */
export interface StatsFile {
  days: Record<string, DayStats>;
  links: Record<string, Record<string, DayStats>>;
  utm: Record<string, DayStats>;
}

/** Different utm values kept per invitation; anything beyond that is counted as "other". */
const UTM_MAX = 200;
export const UTM_OTHER = '(سایر)';

// Counter keys come from visitors. Objects without a prototype can't be tricked into
// touching Object.prototype with a key such as "__proto__" or "constructor".
const dict = <T>(): Record<string, T> => Object.create(null);
const empty = (): StatsFile => ({ days: dict(), links: dict(), utm: dict() });

const add = (o: DayStats, k: string, n: number) => {
  o[k] = Math.max(0, (o[k] ?? 0) + n);
};
/** Like add, but a pending decrement may be negative until it is merged into the file. */
const addDelta = (o: DayStats, k: string, n: number) => {
  o[k] = (o[k] ?? 0) + n;
};

function mergeCounters(into: DayStats, from: unknown, op: typeof add) {
  if (!from || typeof from !== 'object') return;
  for (const [k, v] of Object.entries(from)) if (typeof v === 'number' && Number.isFinite(v) && !UNSAFE_KEYS.has(k)) op(into, k, v);
}

function merge(into: StatsFile, from: Partial<StatsFile>, op: typeof add) {
  for (const [day, c] of Object.entries(from.days ?? {})) mergeCounters((into.days[day] ??= dict()), c, op);
  for (const [link, days] of Object.entries(from.links ?? {})) {
    if (UNSAFE_KEYS.has(link)) continue;
    for (const [day, c] of Object.entries(days ?? {})) mergeCounters(((into.links[link] ??= dict())[day] ??= dict()), c, op);
  }
  for (const [utm, c] of Object.entries(from.utm ?? {})) {
    const key = into.utm[utm] || Object.keys(into.utm).length < UTM_MAX ? utm : UTM_OTHER;
    if (!UNSAFE_KEYS.has(key)) mergeCounters((into.utm[key] ??= dict()), c, op);
  }
  return into;
}

export function statTotals(days: Record<string, DayStats>) {
  const totals: DayStats = dict();
  for (const day of Object.values(days)) mergeCounters(totals, day, add);
  return totals;
}

export function createStats(opts: { dir: string; withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>; exists: (id: string) => Promise<boolean> }) {
  const pending = new Map<string, StatsFile>();
  const fileOf = (id: string) => path.join(opts.dir, `${id}.json`);

  async function readFile(id: string): Promise<StatsFile> {
    let raw: any;
    try {
      raw = await readJson(fileOf(id));
    } catch (e) {
      // Counters are not worth failing a page for; the next write sets the damaged file aside.
      if (!(e instanceof DamagedFileError)) throw e;
    }
    // Earlier format was just { day: counters }
    return merge(empty(), raw?.days ? raw : { days: raw ?? {} }, add);
  }

  /** Current counters, including increments of this process that aren't on disk yet. */
  async function read(id: string): Promise<StatsFile> {
    const s = await readFile(id);
    const p = pending.get(id);
    return p ? merge(s, p, add) : s;
  }

  function bump(id: string, type: string, { link = '', utm = '', at, by = 1 }: { link?: string; utm?: string; at?: Date; by?: number } = {}) {
    // Offline check-ins are counted on the day they actually happened.
    const day = tehranDay(at);
    let p = pending.get(id);
    if (!p) pending.set(id, (p = empty()));
    addDelta((p.days[day] ??= dict()), type, by);
    if (link && !UNSAFE_KEYS.has(link)) addDelta(((p.links[link] ??= dict())[day] ??= dict()), type, by);
    if (utm && !UNSAFE_KEYS.has(utm)) {
      const key = p.utm[utm] || Object.keys(p.utm).length < UTM_MAX ? utm : UTM_OTHER;
      addDelta((p.utm[key] ??= dict()), type, by);
    }
  }

  async function flushOne(id: string) {
    const delta = pending.get(id);
    if (!delta) return;
    pending.delete(id);
    try {
      await opts.withLock(`stats-${id}`, async () => {
        if (!(await opts.exists(id))) return; // invitation deleted meanwhile
        await writeJson(fileOf(id), merge(await readFile(id), delta, add), { pretty: false, sync: false });
      });
    } catch (e) {
      // Disk full, lock busy, …: keep the counts for the next round.
      pending.set(id, merge(delta, pending.get(id) ?? {}, addDelta));
      throw e;
    }
  }

  async function flush() {
    for (const id of [...pending.keys()]) await flushOne(id).catch(e => console.error(`[stats] ${id}:`, e));
  }

  return { read, bump, flush, forget: (id: string) => pending.delete(id), fileOf };
}
