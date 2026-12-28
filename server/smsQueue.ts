// SMS queue: every message is written to the invitation's notification log first and sent
// from there. Unsent messages survive a restart, and only one process sends each of them.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { NotifyLogEntry, SmsSettings } from '../src/shared/notify';
import { sendSms } from './sms';
import { tehranDay } from '../src/shared/tracking';
import { readJson, writeJson } from './store';

/** Queue bookkeeping kept with a pending log entry. */
interface QueueEntry extends NotifyLogEntry {
  /** Recipients still to be served (the others already got the message) */
  left?: string[];
  /** Not before this time (ms) */
  nextAt?: number;
  /** A process is sending it right now, until this time at the latest */
  claimedUntil?: number;
  /** Pointless after this time (e.g. "your guest is at the booth") */
  expiresAt?: number;
}

const PER_INVITATION_HOURLY = 60;
const RETRY_DELAYS = [10_000, 60_000, 300_000];
const LOG_MAX = 200;
/** A message that couldn't be sent for this long is given up. */
const MAX_AGE_MS = 6 * 3_600_000;
const SWEEP_MS = 60_000;

export interface QueueRequest {
  recordId: string;
  logId: string;
  to: Set<string>;
  message: string;
  noRecipientReason?: string;
  expiresAt?: number;
}

export function createSmsQueue(opts: {
  dir: string;
  dayFile: string;
  withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  exists: (recordId: string) => Promise<boolean>;
  settings: () => Promise<SmsSettings>;
}) {
  const fileOf = (id: string) => path.join(opts.dir, `${id}.json`);
  const readLog = async (id: string): Promise<QueueEntry[]> => {
    const list = await readJson<QueueEntry[]>(fileOf(id)).catch(() => undefined);
    return Array.isArray(list) ? list : [];
  };
  const timers = new Map<string, { at: number; timer: NodeJS.Timeout }>();

  function updateLog(id: string, fn: (list: QueueEntry[]) => QueueEntry[]) {
    return opts.withLock(`notify-${id}`, async () => {
      if (!(await opts.exists(id))) return; // invitation deleted meanwhile
      const list = fn(await readLog(id));
      // Trim the log, but never a message that is still waiting to be sent.
      await writeJson(fileOf(id), list.filter((e, i) => i < LOG_MAX || e.status === 'pending'), { sync: false });
    });
  }

  // ---------- daily cap across all invitations (protects the panel's credit)

  async function sentToday(): Promise<number> {
    const d = await readJson<{ day: string; count: number }>(opts.dayFile).catch(() => undefined);
    return d?.day === tehranDay() ? Number(d.count) || 0 : 0;
  }
  /** Take `n` messages from today's allowance; false if that would exceed the cap. */
  function reserve(n: number, dailyLimit: number): Promise<boolean> {
    return opts.withLock('sms-day', async () => {
      const count = await sentToday();
      if (n > 0 && count + n > dailyLimit) return false;
      await writeJson(opts.dayFile, { day: tehranDay(), count: Math.max(0, count + n) }, { sync: false });
      return true;
    });
  }

  /** Send now, within the daily cap (used directly by the "test SMS" button). */
  async function sendWithinCap(to: string[], message: string) {
    const settings = await opts.settings();
    if (!(await reserve(to.length, settings.dailyLimit))) return { capped: true as const };
    const result = await sendSms(settings, to, message);
    const failedTo = result.ok ? [] : (result.failedTo ?? to);
    if (failedTo.length) await reserve(-failedTo.length, settings.dailyLimit);
    return { capped: false as const, result, failedTo };
  }

  // ---------- queue

  async function attempt(id: string, entry: QueueEntry) {
    const { left, nextAt: _n, claimedUntil: _c, ...base } = entry;
    const outcome = await sendWithinCap(left ?? entry.to, entry.message);
    let next: QueueEntry;
    if (outcome.capped) {
      next = { ...base, status: 'skipped', detail: 'سقف روزانه ارسال پیامک (تنظیمات سامانه) پر شده است.' };
    } else {
      const { result, failedTo } = outcome;
      const attempts = entry.attempts + 1;
      const partly = failedTo.length && failedTo.length < entry.to.length ? ` (${failedTo.join('، ')})` : '';
      if (!failedTo.length) next = { ...base, attempts, status: 'sent', detail: result.detail || 'ارسال شد' };
      else if (attempts <= RETRY_DELAYS.length) {
        next = { ...base, attempts, status: 'pending', left: failedTo, nextAt: Date.now() + RETRY_DELAYS[attempts - 1], detail: `تلاش ${attempts} ناموفق${partly}: ${result.detail}` };
      } else next = { ...base, attempts, status: 'failed', detail: `${result.detail || `HTTP ${result.status}`}${partly}` };
    }
    await updateLog(id, list => list.map(e => (e.id === entry.id ? next : e)));
    if (next.nextAt) schedule(id, next.nextAt);
  }

  function schedule(id: string, at: number) {
    const current = timers.get(id);
    if (current && current.at <= at) return;
    if (current) clearTimeout(current.timer);
    const timer = setTimeout(
      () => {
        timers.delete(id);
        pump(id).catch(e => console.error('[sms]', e));
      },
      Math.max(0, at - Date.now()) + 50,
    );
    timer.unref();
    timers.set(id, { at, timer });
  }

  /** Send everything of an invitation that is due. */
  async function pump(id: string) {
    const now = Date.now();
    const due: QueueEntry[] = [];
    let later = Infinity;
    if (!(await readLog(id)).some(e => e.status === 'pending')) return;
    await updateLog(id, list =>
      list.map(e => {
        if (e.status !== 'pending') return e;
        const wait = Math.max(e.nextAt ?? 0, e.claimedUntil ?? 0);
        if (wait > now) {
          later = Math.min(later, wait);
          return e;
        }
        if (now > (e.expiresAt ?? Date.parse(e.at) + MAX_AGE_MS)) {
          const { left: _l, nextAt: _n, claimedUntil: _c, ...rest } = e;
          return { ...rest, status: 'failed' as const, detail: `مهلت ارسال گذشت. ${e.detail}`.trim() };
        }
        const claimed = { ...e, claimedUntil: now + 60_000 + (e.left ?? e.to).length * 16_000 };
        due.push(claimed);
        return claimed;
      }),
    );
    for (const e of due) await attempt(id, e);
    if (later !== Infinity) schedule(id, later);
  }

  /** Log + send one SMS (checks panel, recipients and the hourly cap). */
  async function queue({ recordId, logId, to, message, noRecipientReason = 'گیرنده‌ای تعیین نشده است.', expiresAt }: QueueRequest) {
    const settings = await opts.settings();
    const entry: QueueEntry = { id: logId, at: new Date().toISOString(), to: [...to], message, status: 'pending', attempts: 0, detail: '', ...(expiresAt ? { expiresAt } : {}) };
    const skip = (detail: string): QueueEntry => ({ ...entry, status: 'skipped', detail });
    await updateLog(recordId, list => {
      const lastHour = list.filter(e => e.status !== 'skipped' && Date.now() - Date.parse(e.at) < 3_600_000).length;
      const item =
        settings.provider === 'none' ? skip('پنل پیامک در تنظیمات سامانه تنظیم نشده است.')
        : !to.size ? skip(noRecipientReason)
        : lastHour >= PER_INVITATION_HOURLY ? skip('سقف ساعتی اعلان این دعوتنامه پر شده است.')
        : entry;
      return [item, ...list.filter(e => e.id !== logId)];
    });
    await pump(recordId);
  }

  /** Pick up messages left behind by a restart or by a process that died. */
  async function sweep() {
    for (const f of await fs.readdir(opts.dir)) {
      if (!f.endsWith('.json')) continue;
      const st = await fs.stat(path.join(opts.dir, f)).catch(() => null);
      if (st && Date.now() - st.mtimeMs < 2 * MAX_AGE_MS) await pump(f.slice(0, -5)).catch(e => console.error('[sms]', e));
    }
  }
  /** One full pass over every log at start (also closes "pending" entries of earlier versions). */
  async function start() {
    for (const f of await fs.readdir(opts.dir)) if (f.endsWith('.json')) await pump(f.slice(0, -5)).catch(e => console.error('[sms]', e));
    setInterval(() => sweep().catch(e => console.error('[sms]', e)), SWEEP_MS).unref();
  }

  return { queue, readLog, sentToday, sendWithinCap, start, fileOf };
}
