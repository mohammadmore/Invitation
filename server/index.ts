import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile, spawnSync } from 'node:child_process';
import {
  DEFAULT_FOOTER,
  RESERVED_SLUGS,
  SLUG_RE,
  copyInvitation,
  fillPlaceholders,
  isShown,
  publicVersion,
  sanitizeInvitation,
  validateForPublish,
  type InvitationConfig,
  type Lang,
} from '../src/shared/invitation';
import { eventEnded, icsContent } from '../src/shared/calendar';
import { repVcardContent, vcardContent } from '../src/shared/vcard';
import { CODE_RE, channelLabel, emptyTracking, everOwnedBy, MAX_LINKS, MAX_REPS, publicLink, publicTracking, repOfLinkOn, sanitizeTracking, tehranDay, withLinkOwners, type Tracking } from '../src/shared/tracking';
import {
  DEFAULT_NOTIFY,
  DEFAULT_SMS_SETTINGS,
  formatMobile,
  maskSmsSettings,
  parseNumbers,
  renderTemplate,
  sanitizeNotify,
  sanitizeSmsSettings,
  type SmsSettings,
} from '../src/shared/notify';
import { changesBetween } from '../src/shared/parts';
import { DEFAULT_OUTREACH, GUEST_CODE_RE, sanitizeOutreach } from '../src/shared/guests';
import { DEFAULT_MANAGE, EMPTY_BRIEF, sanitizeBrief, sanitizeManage, type Member } from '../src/shared/project';
import { chooseDataDir, passwordFromFile } from './setup';
import { createGuestLists } from './guestList';
import { createTeam } from './team';
import { attending, type FeedbackRecord, type InvitationRecord, type LiveRecord, type Rsvp, type Snapshot } from './types';
import { projectRoutes } from './project';
import { guestRoutes } from './guests';
import { createSmsQueue } from './smsQueue';
import { createStats, statTotals, type DayStats } from './stats';
import { cleanTmp, createLocks, DamagedFileError, damagedFiles, mapLimit, readJson, writeJson } from './store';
import { isRealDate, phoneKey, searchKey, smsSafeName } from '../src/shared/text';
import { newTicketCode, sanitizeCheckin, TICKET_RE, type CheckinGuest, type TicketInfo } from '../src/shared/checkin';
import { extOf, NEEDS_TRANSCODE, UPLOAD_RULES, type UploadKind } from '../src/shared/uploads';

// Node 18 has no global WebCrypto by default; shared code (src/shared/tracking.ts) uses it.
if (!(globalThis as any).crypto) (globalThis as any).crypto = crypto.webcrypto;

// ---------------------------------------------------------------- configuration

const isProd = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
/** URL prefix the app is served under, e.g. "/in" for https://studio.asvashop.com/in/ */
const BASE_PATH = ('/' + (process.env.BASE_PATH ?? '/in').replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '');
/** Optional canonical public URL (e.g. https://studio.asvashop.com/in) used in link previews. */
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.DEFAULT_PUBLIC_URL || '').replace(/\/+$/, '');
const APP_ROOT = path.resolve(
  process.env.APP_ROOT || (typeof __dirname !== 'undefined' && path.basename(__dirname) === 'dist-server' ? path.join(__dirname, '..') : process.cwd()),
);
const DATA_DIR = chooseDataDir(APP_ROOT);
const INVITES_DIR = path.join(DATA_DIR, 'invitations');
const RSVP_DIR = path.join(DATA_DIR, 'rsvp');
const STATS_DIR = path.join(DATA_DIR, 'stats');
const NOTIFY_DIR = path.join(DATA_DIR, 'notify');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const OPS_DIR = path.join(DATA_DIR, 'checkin-ops');
const TRASH_DIR = path.join(DATA_DIR, 'trash');
const LOCKS_DIR = path.join(DATA_DIR, 'locks');
const GUESTS_DIR = path.join(DATA_DIR, 'guests');
const SURVEY_DIR = path.join(DATA_DIR, 'surveys');
const TEMPLATES_FILE = path.join(DATA_DIR, 'templates.json');
const ALLOW_OPEN_ACCESS = process.env.ALLOW_OPEN_ACCESS === 'true';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (isProd && !ALLOW_OPEN_ACCESS ? passwordFromFile(DATA_DIR) : '');
const UPLOAD_QUOTA_MB = Number(process.env.UPLOAD_QUOTA_MB) || 3000;
const UPLOAD_GRACE_DAYS = Number(process.env.UPLOAD_GRACE_DAYS) || 7;
/** Deleted invitations can be restored by the admin for this many days. */
const TRASH_DAYS = Number(process.env.TRASH_DAYS) || 30;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const TRUST_PROXY = process.env.TRUST_PROXY ?? 'loopback';

if (isProd && !ADMIN_PASSWORD && !ALLOW_OPEN_ACCESS) throw new Error('no admin password'); // (can't happen: one was just created)

for (const dir of [INVITES_DIR, RSVP_DIR, STATS_DIR, NOTIFY_DIR, UPLOADS_DIR, OPS_DIR, TRASH_DIR, LOCKS_DIR, GUESTS_DIR, SURVEY_DIR]) mkdirSync(dir, { recursive: true });

/** Named locks shared by all processes that use this data folder. */
const withLock = createLocks(LOCKS_DIR);

const ffmpegAvailable = (() => {
  try {
    return spawnSync(FFMPEG, ['-version'], { timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
})();

// ---------------------------------------------------------------- storage
//
// One JSON file per invitation, named by an internal id. Each record keeps the
// working copy ("draft", may be incomplete) and the version guests see
// ("published", only ever written after full validation).

const HISTORY_MAX = 40;
const HISTORY_EVERY_MS = 10 * 60_000;

const ID_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');
const newId = () => `d${crypto.randomBytes(6).toString('hex')}`;
const fileFor = (id: string) => path.join(INVITES_DIR, `${id}.json`);
const recordExists = async (id: string) => !!(await fs.stat(fileFor(id)).catch(() => null));

const claimedSlug = (r: LiveRecord) => r.published?.slug || (SLUG_RE.test(r.draft.slug) ? r.draft.slug : '');

const NO_LIVE_REV = { tracking: 0, notify: 0, checkin: 0, outreach: 0 };

/** A new, unpublished invitation. */
const newRecord = (draft: InvitationConfig, editToken: string, by: Actor | null, extra: Partial<InvitationRecord> = {}): InvitationRecord => {
  const now = new Date().toISOString();
  return {
    id: newId(),
    draft,
    published: null,
    publishedAt: null,
    editTokenHash: sha256(editToken),
    previewToken: newToken(),
    clientToken: newToken(),
    createdAt: now,
    updatedAt: now,
    revision: 1,
    history: [],
    feedback: [],
    tracking: emptyTracking(),
    notify: { ...DEFAULT_NOTIFY },
    checkin: sanitizeCheckin({}, newToken),
    outreach: structuredClone(DEFAULT_OUTREACH),
    liveRev: { ...NO_LIVE_REV },
    manage: { ...structuredClone(DEFAULT_MANAGE), ownerId: by?.id ?? '' },
    brief: structuredClone(EMPTY_BRIEF),
    createdById: by?.id ?? '',
    updatedBy: by?.name ?? '',
    activity: [{ at: now, by: by?.name ?? '', what: 'ساخت دعوتنامه' }],
    clientSeen: null,
    ...extra,
  };
};

function parseRecord(id: string, raw: any): LiveRecord {
  // Tokens missing from files of earlier versions: derived, so they stay the same on every read.
  const derived = (kind: string) => sha256(`${kind}:${id}:${raw.editTokenHash}`).slice(0, 32);
  const checkin = (c: unknown) => sanitizeCheckin(c, () => derived('staff'));
  const project = {
    clientToken: raw.clientToken || derived('client'),
    outreach: sanitizeOutreach(raw.outreach),
    manage: sanitizeManage(raw.manage),
    brief: sanitizeBrief(raw.brief),
    createdById: String(raw.createdById ?? ''),
    updatedBy: String(raw.updatedBy ?? ''),
    activity: Array.isArray(raw.activity) ? raw.activity : [],
    clientSeen: raw.clientSeen?.draft ? { at: String(raw.clientSeen.at), revision: Number(raw.clientSeen.revision) || 0, draft: sanitizeInvitation(raw.clientSeen.draft) } : null,
  };
  if (!raw.draft && raw.config) {
    // Migrate the earlier format ({ config, editTokenHash }): it was published.
    const config = sanitizeInvitation(raw.config);
    return { id, draft: config, published: config, publishedAt: raw.updatedAt, editTokenHash: raw.editTokenHash, previewToken: derived('preview'), createdAt: raw.createdAt, updatedAt: raw.updatedAt, revision: 1, feedback: [], tracking: emptyTracking(), notify: { ...DEFAULT_NOTIFY }, checkin: checkin({}), liveRev: { ...NO_LIVE_REV }, ...project };
  }
  return {
    id,
    draft: sanitizeInvitation(raw.draft),
    published: raw.published ? sanitizeInvitation(raw.published) : null,
    publishedAt: raw.publishedAt ?? null,
    editTokenHash: String(raw.editTokenHash ?? ''),
    previewToken: raw.previewToken || derived('preview'),
    createdAt: raw.createdAt ?? '',
    updatedAt: raw.updatedAt ?? '',
    revision: Number(raw.revision) || 1,
    feedback: Array.isArray(raw.feedback) ? raw.feedback : [],
    tracking: raw.tracking ? sanitizeTracking(raw.tracking) : emptyTracking(),
    notify: sanitizeNotify(raw.notify),
    checkin: checkin(raw.checkin),
    liveRev: { ...NO_LIVE_REV, ...(raw.liveRev ?? {}) },
    ...project,
  };
}

/** Full record including its history, for changing it. Throws if the file is damaged. */
async function readRecord(id: string): Promise<InvitationRecord | null> {
  if (!ID_RE.test(id)) return null;
  const raw = await readJson(fileFor(id));
  if (!raw) return null;
  const history = Array.isArray(raw.history) ? raw.history.map((h: Snapshot) => ({ ...h, draft: sanitizeInvitation(h.draft) })) : [];
  return { ...parseRecord(id, raw), history };
}

const fileSig = async (file: string) => {
  const st = await fs.stat(file).catch(() => null);
  return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : '';
};

/** Most recently used records, so a busy invitation isn't read and checked again on every visit. */
const liveCache = new Map<string, { sig: string; rec: LiveRecord }>();
const LIVE_CACHE_MAX = 200;

/** Record without history, for reading only (cached; never modify the result). */
async function readLive(id: string): Promise<LiveRecord | null> {
  if (!ID_RE.test(id)) return null;
  const sig = await fileSig(fileFor(id));
  if (!sig) {
    liveCache.delete(id);
    return null;
  }
  let entry = liveCache.get(id);
  if (entry?.sig !== sig) {
    const raw = await readJson(fileFor(id));
    if (!raw) return null;
    entry = { sig, rec: parseRecord(id, raw) };
  }
  liveCache.delete(id);
  liveCache.set(id, entry);
  if (liveCache.size > LIVE_CACHE_MAX) liveCache.delete(liveCache.keys().next().value!);
  return entry.rec;
}

// ----- index of addresses, kept in step with the folder (other processes write to it too)

interface IndexEntry {
  sig: string;
  /** Addresses this record holds (published, or reserved by its draft) */
  slugs: string[];
  published: boolean;
  createdAt: string;
  damaged: boolean;
}
const recordIndex = new Map<string, IndexEntry>();
/** slug -> id of the record that owns it */
const slugIndex = new Map<string, string>();
/** Folder time stamp the index is known to be complete for */
let indexedDirTime = -1;
let indexing: Promise<void> | null = null;

function rebuildSlugIndex() {
  slugIndex.clear();
  const entries = [...recordIndex].sort(([, a], [, b]) => Number(b.published) - Number(a.published) || a.createdAt.localeCompare(b.createdAt));
  for (const [id, e] of entries) for (const slug of e.slugs) if (!slugIndex.has(slug)) slugIndex.set(slug, id);
}

const indexEntry = (rec: LiveRecord, sig: string): IndexEntry => ({ sig, slugs: [claimedSlug(rec)].filter(Boolean), published: !!rec.published, createdAt: rec.createdAt, damaged: false });

async function scanRecords() {
  const started = Date.now();
  const dirTime = (await fs.stat(INVITES_DIR)).mtimeMs;
  const ids = (await fs.readdir(INVITES_DIR)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(id => ID_RE.test(id));
  const known = new Set(ids);
  let changed = false;
  for (const id of recordIndex.keys()) if (!known.has(id)) changed = recordIndex.delete(id) || changed;
  await mapLimit(ids, 16, async id => {
    const sig = await fileSig(fileFor(id));
    if (!sig || recordIndex.get(id)?.sig === sig) return;
    changed = true;
    try {
      const rec = await readLive(id);
      if (rec) recordIndex.set(id, indexEntry(rec, sig));
    } catch (e) {
      if (!(e instanceof DamagedFileError)) throw e;
      // Its content is unusable for now, but its address must not be given to anyone else.
      const text = await fs.readFile(fileFor(id), 'utf8').catch(() => '');
      const slugs = [...text.matchAll(/"slug":\s*"([^"]+)"/g)].map(m => m[1]).filter(s => SLUG_RE.test(s));
      recordIndex.set(id, { sig, slugs: [...new Set(slugs)], published: true, createdAt: '', damaged: true });
    }
  });
  if (changed) rebuildSlugIndex();
  // A write in the very moment of the scan may not have moved the time stamp: look again next time.
  indexedDirTime = dirTime < started - 100 ? dirTime : -1;
}

/** Bring the address index up to date. `fresh`: also cover changes made during a running scan. */
async function syncIndex(fresh = false): Promise<void> {
  if (fresh && indexing) await indexing.catch(() => {});
  if (indexing) return indexing;
  if (indexedDirTime >= 0 && (await fs.stat(INVITES_DIR)).mtimeMs === indexedDirTime) return;
  indexing ??= scanRecords().finally(() => (indexing = null));
  return indexing;
}

async function writeRecord(rec: InvitationRecord) {
  await writeJson(fileFor(rec.id), rec);
  liveCache.delete(rec.id);
  recordIndex.set(rec.id, indexEntry(rec, await fileSig(fileFor(rec.id))));
  rebuildSlugIndex();
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Keep the previous draft in the history (at most one automatic snapshot per 10 minutes). */
function withHistory(rec: InvitationRecord, kind: Snapshot['kind'], force = false, by = rec.updatedBy): Snapshot[] {
  const last = rec.history[0];
  if (last && sameJson(last.draft, rec.draft)) return rec.history;
  if (!force && kind === 'auto' && last && Date.now() - Date.parse(last.at) < HISTORY_EVERY_MS) return rec.history;
  return [{ at: new Date().toISOString(), kind, revision: rec.revision, draft: rec.draft, by }, ...rec.history].slice(0, HISTORY_MAX);
}
const ACTIVITY_MAX = 150;
const EDIT_LOG_GAP_MS = 30 * 60_000;
/** Add a line to the invitation's log. Edits by the same person in a row are one line. */
function withActivity(rec: LiveRecord, by: string, what: string): Pick<InvitationRecord, 'activity' | 'updatedBy'> {
  const at = new Date().toISOString();
  const last = rec.activity[0];
  const repeat = what === EDITED && last?.what === EDITED && last.by === by && Date.now() - Date.parse(last.at) < EDIT_LOG_GAP_MS;
  return { updatedBy: by, activity: repeat ? rec.activity : [{ at, by, what }, ...rec.activity].slice(0, ACTIVITY_MAX) };
}
const EDITED = 'ویرایش';

/** Identifies a history entry; unlike its position it doesn't change when newer ones are added. */
const snapshotId = (h: Snapshot) => sha256(`${h.at}|${h.kind}|${h.revision}|${JSON.stringify(h.draft)}`).slice(0, 16);

async function publishedRecord(slug: string): Promise<LiveRecord | null> {
  await syncIndex();
  const id = slugIndex.get(slug);
  const rec = id ? await readLive(id) : null;
  return rec?.published && rec.published.slug === slug ? rec : null;
}

/** Serialises changes to records and slug claims (across processes), so two saves can't grab the same address. */
function withSlugLock<T>(fn: () => Promise<T>): Promise<T> {
  return withLock('records', async () => {
    await syncIndex(true);
    return fn();
  });
}

let uploadsBytes = 0;
async function dirSize(dir: string) {
  let total = 0;
  for (const f of await fs.readdir(dir)) total += (await fs.stat(path.join(dir, f)).catch(() => ({ size: 0 }))).size;
  return total;
}

const uploadsIn = (text: string) => [...text.matchAll(/uploads\/([A-Za-z0-9][A-Za-z0-9._-]*)/g)].map(m => m[1]);

/**
 * Delete uploads no invitation (current, earlier or in the trash) mentions any more. Files
 * younger than the grace period are kept: they may belong to a wizard session that hasn't
 * saved yet. If any invitation can't be read, nothing is deleted at all.
 */
async function collectGarbage(graceMs = UPLOAD_GRACE_DAYS * 86_400_000, only?: Set<string>) {
  const used = new Set<string>();
  // Taken from the raw text of every version on disk, so nothing that can still be restored loses its files.
  for (const f of await fs.readdir(INVITES_DIR)) {
    if (f.endsWith('.tmp')) continue;
    const text = await fs.readFile(path.join(INVITES_DIR, f), 'utf8').catch(() => '');
    uploadsIn(text).forEach(u => used.add(u));
    if (!f.endsWith('.json')) continue;
    try {
      await readJson(path.join(INVITES_DIR, f));
    } catch {
      console.warn(`[gc] skipped: ${f} is damaged and its files can't be determined`);
      uploadsBytes = await dirSize(UPLOADS_DIR);
      return;
    }
  }
  try {
    uploadsIn(JSON.stringify((await readJson(TEMPLATES_FILE)) ?? '')).forEach(u => used.add(u));
  } catch {
    console.warn('[gc] skipped: templates.json is damaged');
    return;
  }
  for (const key of await fs.readdir(TRASH_DIR)) uploadsIn(await fs.readFile(path.join(TRASH_DIR, key, 'invitation.json'), 'utf8').catch(() => '')).forEach(u => used.add(u));
  const now = Date.now();
  let removed = 0;
  for (const f of await fs.readdir(UPLOADS_DIR)) {
    if (used.has(f) || (only && !only.has(f))) continue;
    const full = path.join(UPLOADS_DIR, f);
    const st = await fs.stat(full).catch(() => null);
    if (!st || now - st.mtimeMs < graceMs) continue;
    await fs.rm(full, { force: true });
    removed++;
  }
  uploadsBytes = await dirSize(UPLOADS_DIR);
  if (removed) console.log(`[gc] removed ${removed} unused upload(s)`);
}

// ---------------------------------------------------------------- rate limiting (in-memory)

const buckets = new Map<string, { times: number[]; windowMs: number }>();
function hit(key: string, windowMs: number): number {
  const now = Date.now();
  const times = (buckets.get(key)?.times ?? []).filter(t => now - t < windowMs);
  times.push(now);
  buckets.set(key, { times, windowMs });
  return times.length;
}
function count(key: string, windowMs: number): number {
  const now = Date.now();
  return (buckets.get(key)?.times ?? []).filter(t => now - t < windowMs).length;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (!b.times.some(t => now - t < b.windowMs)) buckets.delete(k);
}, 600_000).unref();

const clientIp = (req: Request) => req.ip || req.socket.remoteAddress || 'unknown';

const TOO_MANY = 'تعداد درخواست‌ها زیاد است؛ کمی بعد دوباره تلاش کنید.';
const limit = (name: string, max: number, windowMs: number) => (req: Request, res: Response, next: NextFunction) => {
  if (hit(`${name}:${clientIp(req)}`, windowMs) > max) return res.status(429).json({ error: TOO_MANY });
  next();
};

// ---------------------------------------------------------------- auth

function safeEqual(a: string, b: string) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const AUTH_FAIL_WINDOW = 15 * 60_000;
const AUTH_FAIL_MAX = 10;

/**
 * "Known device" token: given to a browser after a successful admin login. Wrong passwords
 * are counted per known device, or per IP for everyone else – so other people's mistakes on
 * the same office network can't lock out an admin who has logged in from this browser before.
 */
let deviceSecret = '';
const signDevice = (id: string) => crypto.createHmac('sha256', deviceSecret).update(id).digest('hex').slice(0, 32);
const newDeviceToken = () => {
  const id = crypto.randomBytes(9).toString('hex');
  return `${id}.${signDevice(id)}`;
};
function adminFailKey(req: Request) {
  const [id, sig] = String(req.get('x-device') || '').split('.');
  return id && sig && deviceSecret && safeEqual(sig, signDevice(id)) ? `adminfail:device:${id}` : `adminfail:ip:${clientIp(req)}`;
}

/** Who is making the request: a member, or the holder of the main admin password (id ''). */
interface Actor {
  id: string;
  name: string;
  role: Member['role'];
}
const team = createTeam({ file: path.join(DATA_DIR, 'team.json'), withLock, secret: () => deviceSecret, sig: fileSig });
const members = new WeakMap<Request, Member>();
const adminCache = new WeakMap<Request, boolean>();
const isAdmin = (req: Request) => members.get(req)?.role === 'admin' || hasAdminPassword(req);
function hasAdminPassword(req: Request): boolean {
  const cached = adminCache.get(req);
  if (cached !== undefined) return cached;
  const given = String(req.get('x-admin-password') || '');
  let ok = false;
  if (ADMIN_PASSWORD && given && count(adminFailKey(req), AUTH_FAIL_WINDOW) < AUTH_FAIL_MAX) {
    ok = safeEqual(given, ADMIN_PASSWORD);
    if (!ok) hit(adminFailKey(req), AUTH_FAIL_WINDOW); // counted once per request
  }
  adminCache.set(req, ok);
  return ok;
}
/** Creating invitations / uploading is open only when no ADMIN_PASSWORD is configured (dev or ALLOW_OPEN_ACCESS). */
const canCreate = (req: Request) => !ADMIN_PASSWORD || isStaff(req);
/** Any member of the studio */
const isStaff = (req: Request) => members.has(req) || isAdmin(req);
const actorOf = (req: Request): Actor | null => members.get(req) ?? (isAdmin(req) ? { id: '', name: 'مدیر اصلی', role: 'admin' } : null);
const byOf = (req: Request) => actorOf(req)?.name ?? '';
const canEditFooter = canCreate;
function canEdit(req: Request, rec: LiveRecord): boolean {
  // First the edit link (a long random token nobody can guess, so there is nothing to lock out):
  // with a valid one, an outdated admin password in the same browser isn't counted as an attempt.
  const token = String(req.get('x-edit-token') || '');
  return (!!token && safeEqual(sha256(token), rec.editTokenHash)) || isStaff(req);
}
/** Designers may only delete what is theirs. */
function canDelete(req: Request, rec: LiveRecord): boolean {
  const m = members.get(req);
  return canEdit(req, rec) && (!m || m.role === 'admin' || rec.createdById === m.id || rec.manage.ownerId === m.id);
}
/** Token of a preview / booth staff / rep report link (header; ?k= is still accepted for older pages). */
const accessToken = (req: Request) => String(req.get('x-access-token') || req.query.k || '');

// ---------------------------------------------------------------- app

const app = express();
app.disable('x-powered-by');
// Default ("loopback"): trust the proxy hop that sits on this machine. That is a loopback
// address (nginx, Apache) or no address at all: cPanel's Passenger talks to the app over a
// Unix socket. Without the second case every visitor would share one IP, so one person's
// wrong passwords would lock out the admin and the RSVP limit would apply to all guests at once.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
app.set(
  'trust proxy',
  TRUST_PROXY === 'true' ? true : TRUST_PROXY === 'false' ? false : TRUST_PROXY === 'loopback' ? (addr: string, i: number) => i === 0 && (!addr || LOOPBACK.has(addr)) : TRUST_PROXY,
);
app.use(compression());

const api = express.Router();

// Express 4 ignores rejected promises from async handlers: an error (disk full, damaged
// file, …) would become an unhandled rejection and take the whole process down. Every API
// route handler's promise is caught and passed on to the JSON error handler (api.use at the end).
for (const method of ['get', 'post', 'put', 'delete'] as const) {
  const original = api[method].bind(api) as (...args: unknown[]) => unknown;
  (api as any)[method] = (path: unknown, ...handlers: unknown[]) =>
    original(
      path,
      ...handlers.map(h =>
        typeof h === 'function' && h.length < 4
          ? (req: Request, res: Response, next: NextFunction) => {
              try {
                const r = (h as (...a: unknown[]) => unknown)(req, res, next);
                if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(next);
              } catch (e) {
                next(e);
              }
            }
          : h,
      ),
    );
}

// Brute-force protection: too many wrong admin passwords / edit links => temporary block.
api.use((req, res, next) => {
  const password = !!req.get('x-admin-password');
  const token = !!req.get('x-edit-token');
  const passwordBlocked = password && count(adminFailKey(req), AUTH_FAIL_WINDOW) >= AUTH_FAIL_MAX;
  // A request that also carries an edit token can still succeed with that alone.
  if (passwordBlocked && !token) return res.status(429).json({ error: 'تلاش‌های ناموفق زیاد بود؛ ۱۵ دقیقه دیگر دوباره امتحان کنید.' });
  next();
});
api.use(limit('api', 600, 60_000));
api.use((req, _res, next) => {
  const session = String(req.get('x-session') || '');
  if (!session) return next();
  team.fromSession(session).then(m => {
    if (m) members.set(req, m);
    next();
  }, next);
});

api.get('/meta', async (_req, res) => {
  res.json({ adminRequired: !!ADMIN_PASSWORD, team: (await team.list().catch(() => [])).some(m => m.active), videoProcessing: ffmpegAvailable, smsReady: (await getSettings()).provider !== 'none' });
});

api.post('/auth', (req, res) => {
  const admin = isAdmin(req);
  res.json({ ok: canCreate(req), admin, staff: isStaff(req), name: byOf(req), memberId: actorOf(req)?.id ?? '', device: isStaff(req) ? newDeviceToken() : undefined });
});

/** Members sign in with their own name and password (counted like wrong admin passwords). */
api.post('/auth/login', limit('login', 60, 900_000), express.json({ limit: '4kb' }), async (req, res) => {
  const key = adminFailKey(req);
  if (count(key, AUTH_FAIL_WINDOW) >= AUTH_FAIL_MAX) return res.status(429).json({ error: 'تلاش‌های ناموفق زیاد بود؛ ۱۵ دقیقه دیگر دوباره امتحان کنید.' });
  const out = await team.login(String(req.body?.username || '').slice(0, 60), String(req.body?.password || '').slice(0, 200));
  if (!out) {
    hit(key, AUTH_FAIL_WINDOW);
    return res.status(401).json({ error: 'نام کاربری یا رمز نادرست است.' });
  }
  res.json({ session: out.token, member: out.member, device: newDeviceToken() });
});

api.get('/slug/:slug', limit('slug', 120, 60_000), async (req, res) => {
  const slug = req.params.slug.toLowerCase();
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return res.json({ available: false, valid: false });
  await syncIndex();
  const owner = slugIndex.get(slug);
  res.json({ available: !owner || owner === String(req.query.id || ''), valid: true });
});

// ----- public (guests)

const langOf = (req: Request): Lang => (req.query.lang === 'en' ? 'en' : 'fa');

api.get('/invitations/:slug', async (req, res) => {
  const rec = await publishedRecord(req.params.slug.toLowerCase());
  if (!rec) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
  res.set('Cache-Control', 'no-cache');
  res.json({
    config: publicVersion(rec.published!),
    /** Sent separately: the dates themselves may be hidden */
    ended: eventEnded(rec.published!),
    // Unknown or deactivated link codes fall back to the main invitation (link: null), never a 404.
    link: publicLink(rec.tracking, String(req.query.link || '').toLowerCase()),
    tracking: publicTracking(rec.tracking),
    me: await guestApi.whoIs(rec, String(req.query.g || ''), String(req.query.r || req.get('x-access-token') || '')),
  });
});

/** Real .ics download – far more reliable than data: URLs on iPhone and in-app browsers. */
api.get('/invitations/:slug/ics', async (req, res) => {
  const rec = await publishedRecord(req.params.slug.toLowerCase());
  const config = rec && publicVersion(rec.published!);
  if (!config || !config.event.startDate || !isShown(config, 'calendar')) return res.status(404).type('text').send('Not found');
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${config.slug}.ics"`, 'Cache-Control': 'no-cache' });
  res.send(icsContent(config, langOf(req)));
});

/** Organiser's contact card – opens "add contact" on phones. */
api.get('/invitations/:slug/vcard', async (req, res) => {
  const rec = await publishedRecord(req.params.slug.toLowerCase());
  if (!rec) return res.status(404).type('text').send('Not found');
  const config = publicVersion(rec.published!);
  const link = publicLink(rec.tracking, String(req.query.link || '').toLowerCase());
  if (!link?.rep && !isShown(config, 'contact')) return res.status(404).type('text').send('Not found');
  res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${config.slug}${link?.rep ? `-${link.code}` : ''}.vcf"`, 'Cache-Control': 'no-cache' });
  // On a rep's link the saved contact is the rep (with the company as organisation).
  res.send(link?.rep ? repVcardContent(config, link.rep, langOf(req)) : vcardContent(config, langOf(req)));
});

// ----- attendance confirmations (RSVP)

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
const cleanUtm = (v: unknown) => clean(v, 80);
/** Validate a stats key from the browser: "_" or an existing link code, optionally "+ref". */
function linkKey(t: Tracking, raw: unknown): string {
  if (!t.settings.enabled || typeof raw !== 'string') return '';
  const ref = raw.endsWith('+ref');
  const code = ref ? raw.slice(0, -4) : raw;
  if (code !== '_' && !t.links.some(l => l.code === code)) return '';
  return ref && !t.settings.referral ? code : raw;
}

const rsvpFile = (id: string) => path.join(RSVP_DIR, `${id}.json`);
/** The guest list. A damaged file is never treated as empty: the next write would erase every response. */
async function readRsvps(id: string): Promise<Rsvp[]> {
  const list = await readJson<Rsvp[]>(rsvpFile(id));
  if (!list) return []; // no responses yet
  if (!Array.isArray(list)) throw new DamagedFileError(rsvpFile(id));
  return list.map(r => (r.day && !isRealDate(r.day) ? { ...r, day: '' } : r));
}

/** An entry without its internal bookkeeping, as shown to the owner and the reps. */
const rsvpView = ({ opId: _op, opIds: _ops, rid: _rid, key: _key, ...r }: Rsvp) => r;

/** Read-modify-write the RSVP list. `after` runs once the list is safely on disk, still under the lock. */
function updateRsvps<T>(id: string, fn: (list: Rsvp[]) => T | Promise<T>, after?: () => Promise<void>): Promise<T> {
  return withLock(`rsvp-${id}`, async () => {
    const list = await readRsvps(id);
    const out = await fn(list);
    if (!(await recordExists(id))) throw Object.assign(new Error('invitation deleted'), { status: 404 });
    await writeJson(rsvpFile(id), list);
    await after?.();
    return out;
  });
}

/** Per-invitation ceiling, so a flood from many addresses can't fill the disk. */
const RSVP_PER_INVITATION_HOURLY = 1000;

// Mobile operators put thousands of phones behind one address, so the limit is generous per
// hour and only strict for bursts.
api.post('/invitations/:slug/rsvp', limit('rsvp-burst', 20, 60_000), limit('rsvp', 300, 3_600_000), express.json({ limit: '8kb' }), async (req, res) => {
  const slug = req.params.slug.toLowerCase();
  const rec = await publishedRecord(slug);
  const config = rec?.published;
  if (!rec || !config || !config.rsvp.enabled) return res.status(404).json({ error: 'اعلام حضور برای این دعوتنامه فعال نیست.', code: 'closed' });
  if (eventEnded(config)) return res.status(410).json({ error: 'این نمایشگاه به پایان رسیده و اعلام حضور بسته شده است.', code: 'ended' });
  const t = rec.tracking;
  const attrKey = linkKey(t, req.body?.link);
  const attrCode = attrKey.replace(/\+ref$/, '');
  const link = t.links.find(l => l.code === attrCode);
  const repOf = link?.repId ? t.reps.find(r => r.id === link.repId) : undefined;
  const code = String(req.body?.g || '').toUpperCase();
  const invited = GUEST_CODE_RE.test(code) ? await guestLists.byCode(rec.id, code) : undefined;
  const coming = req.body?.attending !== false;
  const name = clean(req.body?.name, 120) || (invited?.name ?? '');
  if (!name) return res.status(400).json({ error: 'نام وارد نشده است.', code: 'name' });
  const day = clean(req.body?.day, 20);
  const { startDate, endDate } = config.event;
  if (day && (!isRealDate(day) || (startDate && (day < startDate || day > (endDate || startDate))))) {
    return res.status(400).json({ error: 'روز انتخاب‌شده در بازه نمایشگاه نیست؛ صفحه را تازه کنید و دوباره انتخاب کنید.', code: 'day' });
  }
  if (hit(`rsvp-inv:${rec.id}`, 3_600_000) > RSVP_PER_INVITATION_HOURLY) return res.status(429).json({ error: TOO_MANY });

  const phone = (config.rsvp.askPhone ? clean(req.body?.phone, 40) : '') || (invited?.phone ?? '');
  // (checked as a string first: a regex would accept a missing value as the text "undefined")
  const rid = typeof req.body?.rid === 'string' && /^[\w-]{8,64}$/.test(req.body.rid) ? req.body.rid : '';
  const people = Math.min(20, Math.max(1, Math.round(Number(req.body?.count) || 1)));
  const { entry, isNew, before } = await updateRsvps(rec.id, list => {
    // The same submission again (lost answer, double tap), the same personal link, or the same person for the same day.
    const same = list.find(
      r => !r.walkIn && ((rid && r.rid === rid) || (invited && r.guestId === invited.id) || (phoneKey(phone).length > 6 && phoneKey(r.phone) === phoneKey(phone) && searchKey(r.name) === searchKey(name) && r.day === day)),
    );
    if (same) {
      const before = { ...same };
      same.key ??= newToken().slice(0, 24);
      if (invited) same.guestId = invited.id;
      if (!same.checkedInAt) {
        same.count = people;
        if (coming) delete same.status;
        else same.status = 'no';
        // Corrected before sending again: the latest version of the same form counts.
        if ((rid && same.rid === rid) || invited) Object.assign(same, { name, phone, day, org: config.rsvp.askCompany ? clean(req.body?.org, 120) : same.org });
      }
      if (rec.checkin.enabled && coming) same.ticket ||= newTicketCode(new Set(list.map(r => r.ticket ?? '')));
      return { entry: { ...same }, isNew: false, before };
    }
    const created: Rsvp = {
      id: crypto.randomBytes(5).toString('hex'),
      key: newToken().slice(0, 24),
      at: new Date().toISOString(),
      name,
      phone,
      org: (config.rsvp.askCompany ? clean(req.body?.org, 120) : '') || (invited?.org ?? ''),
      day,
      count: people,
      guest: clean(req.body?.guest, 120),
      lang: req.body?.lang === 'en' ? 'en' : 'fa',
      ...(coming ? {} : { status: 'no' as const }),
      ...(invited ? { guestId: invited.id } : {}),
      ...(t.settings.enabled
        ? {
            link: attrKey,
            repId: repOf?.id ?? '',
            repName: repOf?.name ?? '',
            channel: link?.channel ?? '',
            via: linkKey(t, req.body?.via),
            referral: attrKey.endsWith('+ref'),
            utm: t.settings.utm ? cleanUtm(req.body?.utm) : '',
          }
        : {}),
      ...(rid ? { rid } : {}),
      ...(rec.checkin.enabled && coming ? { ticket: newTicketCode(new Set(list.map(r => r.ticket ?? ''))) } : {}),
    };
    list.push(created);
    return { entry: created, isNew: true, before: null };
  });
  countAnswer(rec.id, before, entry);
  if (attending(entry) && (!before || !attending(before))) {
    notifyRsvp(rec, config, entry, repOf, link).catch(console.error);
    if (entry.ticket) sendTicketSms(req, rec, config, entry, slug).catch(console.error);
  }
  res.status(isNew ? 201 : 200).json({ ok: true, ticket: attending(entry) ? (entry.ticket ?? '') : '', key: entry.key ?? '' });
});

/** Keep the counters in step with an answer that was given, changed or removed. */
function countAnswer(recordId: string, before: Rsvp | null, after: Rsvp | null) {
  for (const [r, by] of [[before, -1], [after, 1]] as const) {
    if (!r || r.walkIn) continue;
    if (before && after && attending(before) === attending(after)) continue;
    const dims = { link: r.link, utm: r.utm, at: new Date(r.at), by };
    stats.bump(recordId, attending(r) ? 'rsvp' : 'decline', dims);
  }
}

// ----- visit statistics (see stats.ts)

const stats = createStats({ dir: STATS_DIR, withLock, exists: recordExists });
setInterval(() => stats.flush(), 5_000).unref();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stats.flush().finally(() => process.exit(0)));

/** What a guest's browser may report. Confirmations and check-ins are only counted by the server itself. */
const PUBLIC_STAT_TYPES = new Set(['view', 'unique', 'linkUnique', 'enter', 'details', 'gcal', 'ics', 'map', 'boothMap', 'share', 'contact', 'vcard', 'personal', 'en', 'catalog']);

api.post('/invitations/:slug/event', limit('event', 240, 60_000), express.json({ limit: '1kb' }), express.text({ limit: '1kb' }), async (req, res) => {
  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : req.body;
  const type = String(body?.type || '');
  if (!PUBLIC_STAT_TYPES.has(type)) return res.status(204).end();
  const rec = await publishedRecord(req.params.slug.toLowerCase());
  if (rec) {
    const t = rec.tracking;
    if (type === 'view' && GUEST_CODE_RE.test(String(body?.g))) await guestLists.opened(rec.id, String(body.g));
    stats.bump(rec.id, type, { link: linkKey(t, body?.link), utm: t.settings.enabled && t.settings.utm ? cleanUtm(body?.utm) : '' });
  }
  res.status(204).end();
});

/** Client preview of an unpublished draft (read-only link shared with the client). */
api.get('/preview/:id', limit('preview', 120, 60_000), async (req, res) => {
  const rec = await readLive(req.params.id);
  if (!rec || !safeEqual(accessToken(req), rec.previewToken)) return res.status(404).json({ error: 'پیش‌نمایش پیدا نشد' });
  res.set('Cache-Control', 'no-store');
  res.json({
    config: rec.draft,
    published: !!rec.published,
    updatedAt: rec.updatedAt,
    revision: rec.revision,
    approved: isApproved(rec),
    feedback: rec.feedback.map(publicFeedback),
    changes: rec.clientSeen ? changesBetween(rec.clientSeen.draft, rec.draft) : [],
    changesSince: rec.clientSeen?.at ?? '',
  });
});

// ----- records (admin / owner)

const json = express.json({ limit: '256kb' });

type RecordSummary = {
  id: string;
  slug: string;
  company: string;
  event: string;
  status: 'draft' | 'published' | 'changed';
  updatedAt: string;
  endDate: string;
  ended: boolean;
  revision: number;
  views: number;
  rsvps: number;
  openFeedback: number;
  approved: boolean;
  stage: string;
  ownerId: string;
  due: string;
  createdById: string;
  updatedBy: string;
  createdAt: string;
  startDate: string;
  /** The client sent information nobody has looked at yet */
  newBrief: boolean;
  /** Data that can't be read right now (damaged file): shown to the admin instead of failing the whole list */
  damaged?: 'invitation' | 'rsvps';
};

const draftHash = (c: InvitationConfig) => sha256(JSON.stringify(c)).slice(0, 24);
/** The client approved exactly this version, and raised nothing new since. */
function isApproved(r: LiveRecord): boolean {
  const i = r.feedback.findIndex(f => f.approved);
  if (i < 0 || r.feedback.slice(0, i).some(f => !f.resolved)) return false;
  return r.feedback[i].revision === r.revision || r.feedback[i].hash === draftHash(r.draft);
}
const publicFeedback = ({ hash: _h, ...f }: FeedbackRecord) => f;

async function summarize(r: LiveRecord): Promise<RecordSummary> {
  const totals = statTotals((await stats.read(r.id)).days);
  let rsvps: Rsvp[] | null = null;
  try {
    rsvps = await readRsvps(r.id);
  } catch (e) {
    if (!(e instanceof DamagedFileError)) throw e;
  }
  return {
    id: r.id,
    slug: claimedSlug(r),
    company: r.draft.company.name,
    event: r.draft.event.title,
    status: !r.published ? 'draft' : sameJson(r.published, r.draft) ? 'published' : 'changed',
    updatedAt: r.updatedAt,
    endDate: r.draft.event.endDate,
    ended: eventEnded(r.draft),
    revision: r.revision,
    views: totals.view ?? 0,
    rsvps: rsvps?.filter(attending).length ?? 0,
    ...(rsvps ? {} : { damaged: 'rsvps' as const }),
    openFeedback: r.feedback.filter(f => !f.resolved).length,
    approved: isApproved(r),
    stage: r.manage.stage,
    ownerId: r.manage.ownerId,
    due: r.manage.due,
    createdById: r.createdById,
    updatedBy: r.updatedBy,
    createdAt: r.createdAt,
    startDate: r.draft.event.startDate,
    newBrief: !!r.brief.at && !r.brief.seen,
  };
}

const recordView = async (r: LiveRecord) => ({
  ...(await summarize(r)),
  draft: r.draft,
  previewToken: r.previewToken,
  publishedAt: r.publishedAt,
  publishedSlug: r.published?.slug ?? '',
  feedback: r.feedback.map(publicFeedback),
  clientToken: r.clientToken,
  trackingOn: r.tracking.settings.enabled,
  approved: isApproved(r),
  manage: r.manage,
  brief: r.brief,
  activity: r.activity,
});

api.get('/records', async (req, res) => {
  if (!isStaff(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  await syncIndex();
  const list = await mapLimit([...recordIndex.keys()], 8, async (id): Promise<RecordSummary | null> => {
    try {
      const rec = await readLive(id);
      return rec && (await summarize(rec));
    } catch (e) {
      if (!(e instanceof DamagedFileError)) throw e;
      return { id, slug: recordIndex.get(id)?.slugs[0] ?? '', company: '', event: '', status: 'draft', updatedAt: '', endDate: '', ended: false, revision: 0, views: 0, rsvps: 0, openFeedback: 0, approved: false, stage: 'design', ownerId: '', due: '', createdById: '', updatedBy: '', createdAt: '', startDate: '', newBrief: false, damaged: 'invitation' };
    }
  });
  res.json(list.filter((r): r is RecordSummary => !!r).sort((a, b) => Number(b.damaged === 'invitation') - Number(a.damaged === 'invitation') || b.updatedAt.localeCompare(a.updatedAt)));
});

/**
 * Apply a draft from the wizard. Never rejects incomplete data – the admin's work is always
 * kept. If the requested address belongs to another invitation, everything else is saved and
 * the address is left empty (reported back as slugConflict).
 */
function applyDraft(req: Request, rec: LiveRecord | null, input: unknown): { draft: InvitationConfig; slugConflict: boolean } {
  const draft = sanitizeInvitation(input);
  if (!canEditFooter(req)) draft.footer = rec ? rec.draft.footer : { ...DEFAULT_FOOTER };
  if (rec?.published) draft.slug = rec.published.slug; // published address is permanent
  let slugConflict = false;
  if (SLUG_RE.test(draft.slug)) {
    const owner = slugIndex.get(draft.slug);
    if (RESERVED_SLUGS.has(draft.slug) || (owner && owner !== rec?.id)) {
      slugConflict = true;
      draft.slug = '';
    }
  }
  return { draft, slugConflict };
}

api.post('/records', limit('create', 60, 3_600_000), json, async (req, res) => {
  if (!canCreate(req)) return res.status(401).json({ error: 'رمز مدیر نادرست است' });
  const editToken = newToken();
  const result = await withSlugLock(async () => {
    const { draft, slugConflict } = applyDraft(req, null, req.body?.config);
    const rec = newRecord(draft, editToken, actorOf(req));
    rec.manage.requireApproval = (await getStudio()).requireApproval;
    if (req.body?.stage === 'brief') rec.manage.stage = 'brief';
    await writeRecord(rec);
    return { rec, slugConflict };
  });
  res.status(201).json({ ...(await recordView(result.rec)), editToken, slugConflict: result.slugConflict });
});

api.get('/records/:id', async (req, res) => {
  const rec = await readLive(req.params.id);
  if (!rec) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
  if (!canEdit(req, rec)) return res.status(401).json({ error: 'اجازه ویرایش این دعوتنامه را ندارید' });
  res.json(await recordView(rec));
});

/** Someone else saved since this client loaded the draft (unless it explicitly overwrites). */
const conflictOf = async (req: Request, rec: LiveRecord) => {
  const base = req.body?.baseRevision;
  if (base === undefined || req.body?.force === true || Number(base) === rec.revision) return null;
  return { status: 409, body: { error: 'این دعوتنامه در جای دیگری تغییر کرده است.', conflict: true, record: await recordView(rec) } };
};

api.put('/records/:id', json, async (req, res) => {
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه ویرایش این دعوتنامه را ندارید' } };
    const conflict = await conflictOf(req, rec);
    if (conflict) return conflict;
    const { draft, slugConflict } = applyDraft(req, rec, req.body?.config);
    if (sameJson(draft, rec.draft)) return { status: 200, body: { ...(await recordView(rec)), slugConflict } };
    const next = { ...rec, draft, history: withHistory(rec, 'auto'), revision: rec.revision + 1, updatedAt: new Date().toISOString(), ...withActivity(rec, byOf(req), EDITED) };
    await writeRecord(next);
    return { status: 200, body: { ...(await recordView(next)), slugConflict } };
  });
  res.status(out.status).json(out.body);
});

api.post('/records/:id/publish', json, async (req, res) => {
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه انتشار این دعوتنامه را ندارید' } };
    const conflict = await conflictOf(req, rec);
    if (conflict) return conflict;
    // Save the latest wizard state first (if sent), then validate it.
    const { draft, slugConflict } = req.body?.config ? applyDraft(req, rec, req.body.config) : { draft: rec.draft, slugConflict: false };
    const changed = !sameJson(draft, rec.draft);
    const saved = changed ? { ...rec, draft, history: withHistory(rec, 'auto'), revision: rec.revision + 1, updatedAt: new Date().toISOString() } : rec;
    if (slugConflict) {
      await writeRecord(saved);
      return { status: 409, body: { error: 'این آدرس لینک متعلق به دعوتنامه دیگری است؛ آدرس دیگری انتخاب کنید.', field: 'slug' } };
    }
    const issues = validateForPublish(draft);
    if (issues.length) {
      if (changed) await writeRecord(saved);
      return { status: 400, body: { error: 'اطلاعات دعوتنامه کامل نیست.', issues } };
    }
    const unapproved = saved.manage.requireApproval && !isApproved(saved);
    if (unapproved && !(req.body?.skipApproval === true && isAdmin(req))) {
      if (changed) await writeRecord(saved);
      return { status: 403, body: { error: 'کارفرما هنوز این نسخه را تأیید نکرده است.', code: 'approval', record: await recordView(saved) } };
    }
    const now = new Date().toISOString();
    const log = withActivity(rec, byOf(req), unapproved ? 'انتشار بدون تأیید کارفرما' : rec.published ? 'انتشار تغییرات' : 'انتشار');
    const next: InvitationRecord = { ...saved, ...log, published: draft, publishedAt: now, updatedAt: now, history: withHistory({ ...saved, draft }, 'publish', true) };
    await writeRecord(next);
    return { status: 200, body: await recordView(next) };
  });
  res.status(out.status).json(out.body);
});

/** Take an invitation offline again (it becomes a draft; the address stays reserved). */
api.post('/records/:id/unpublish', async (req, res) => {
  // Under the record lock, like every other read-modify-write (an autosave can't interleave).
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه این کار را ندارید' } };
    const next = { ...rec, draft: { ...rec.draft, slug: rec.published?.slug || rec.draft.slug }, published: null, publishedAt: null, updatedAt: new Date().toISOString(), ...withActivity(rec, byOf(req), 'لغو انتشار'), revision: rec.revision + 1 };
    await writeRecord(next);
    return { status: 200, body: await recordView(next) };
  });
  res.status(out.status).json(out.body);
});

api.post('/records/:id/token', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  const editToken = newToken();
  const found = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return false;
    await writeRecord({ ...rec, editTokenHash: sha256(editToken) });
    return true;
  });
  if (!found) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
  res.json({ editToken });
});

/** Files that make up an invitation besides its uploads, and their names in the trash. */
const dataFilesOf = (id: string): [name: string, file: string][] => [
  ['invitation.json', fileFor(id)],
  ['rsvp.json', rsvpFile(id)],
  ['stats.json', stats.fileOf(id)],
  ['notify.json', smsQueue.fileOf(id)],
  ['checkin-ops.json', opsFile(id)],
  ['guests.json', guestLists.fileOf(id)],
  ['survey.json', path.join(SURVEY_DIR, `${id}.json`)],
];
const TRASH_KEY_RE = /^([a-z0-9][a-z0-9-]*[a-z0-9])\.(\d{10,16})$/;

const moveFile = (from: string, to: string) =>
  fs.rename(from, to).then(
    () => true,
    e => {
      if (e?.code === 'ENOENT') return false;
      throw e;
    },
  );

/** Move an invitation with its responses and statistics to the trash (restorable by the admin). */
api.delete('/records/:id', async (req, res) => {
  const out = await withSlugLock(async () => {
    const id = req.params.id;
    let rec: LiveRecord | null = null;
    try {
      rec = await readRecord(id);
    } catch (e) {
      if (!(e instanceof DamagedFileError) || !isAdmin(req)) throw e; // the admin may also remove a damaged one
    }
    if (!rec && !(ID_RE.test(id) && (await recordExists(id)))) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (rec && !canEdit(req, rec)) return { status: 401, body: { error: 'اجازه حذف این دعوتنامه را ندارید' } };
    if (rec && !canDelete(req, rec)) return { status: 403, body: { error: 'فقط مدیر یا مسئول این دعوتنامه می‌تواند آن را حذف کند.' } };
    await stats.flush();
    // Guests may be confirming at this very moment: wait for them before moving the list.
    await withLock(`rsvp-${id}`, async () => {
      const dir = path.join(TRASH_DIR, `${id}.${Date.now()}`);
      await fs.mkdir(dir);
      for (const [name, file] of dataFilesOf(id)) {
        await moveFile(file, path.join(dir, name));
        await moveFile(`${file}.bak`, path.join(dir, `${name}.bak`));
      }
    });
    stats.forget(id);
    liveCache.delete(id);
    recordIndex.delete(id);
    rebuildSlugIndex();
    return { status: 200, body: { ok: true, restorableDays: TRASH_DAYS } };
  });
  res.status(out.status).json(out.body);
});

interface TrashItem {
  key: string;
  id: string;
  company: string;
  event: string;
  slug: string;
  deletedAt: string;
  /** Removed for good after this time */
  until: string;
  rsvps: number;
}

async function trashItems(): Promise<TrashItem[]> {
  const items: TrashItem[] = [];
  for (const key of await fs.readdir(TRASH_DIR)) {
    const m = key.match(TRASH_KEY_RE);
    if (!m) continue;
    const dir = path.join(TRASH_DIR, key);
    const raw = await readJson(path.join(dir, 'invitation.json')).catch(() => undefined);
    const rsvps = await readJson(path.join(dir, 'rsvp.json')).catch(() => undefined);
    const c = raw?.draft ?? raw?.config;
    items.push({
      key,
      id: m[1],
      company: String(c?.company?.name ?? ''),
      event: String(c?.event?.title ?? ''),
      slug: String(raw?.published?.slug ?? c?.slug ?? ''),
      deletedAt: new Date(Number(m[2])).toISOString(),
      until: new Date(Number(m[2]) + TRASH_DAYS * 86_400_000).toISOString(),
      rsvps: Array.isArray(rsvps) ? rsvps.length : 0,
    });
  }
  return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/** Delete a trash item for good, including uploads no other invitation uses. */
async function purgeTrash(key: string) {
  const dir = path.join(TRASH_DIR, key);
  const uploads = new Set(uploadsIn(await fs.readFile(path.join(dir, 'invitation.json'), 'utf8').catch(() => '')));
  await fs.rm(dir, { recursive: true, force: true });
  if (uploads.size) await collectGarbage(0, uploads);
}

async function purgeOldTrash() {
  for (const key of await fs.readdir(TRASH_DIR)) {
    const m = key.match(TRASH_KEY_RE);
    if (m && Date.now() - Number(m[2]) > TRASH_DAYS * 86_400_000) await purgeTrash(key);
  }
}

api.get('/trash', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  res.set('Cache-Control', 'no-store').json(await trashItems());
});

api.post('/trash/:key/restore', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  const m = req.params.key.match(TRASH_KEY_RE);
  const out = await withSlugLock(async () => {
    const dir = m && path.join(TRASH_DIR, req.params.key);
    if (!m || !dir || !(await fs.stat(dir).catch(() => null))) return { status: 404, body: { error: 'این مورد در حذف‌شده‌ها نیست' } };
    const id = m[1];
    if (await recordExists(id)) return { status: 409, body: { error: 'این دعوتنامه همین حالا موجود است.' } };
    for (const [name, file] of dataFilesOf(id)) {
      await moveFile(path.join(dir, `${name}.bak`), `${file}.bak`);
      await moveFile(path.join(dir, name), file);
    }
    await fs.rm(dir, { recursive: true, force: true });
    const rec = await readRecord(id);
    if (!rec) return { status: 404, body: { error: 'فایل این دعوتنامه پیدا نشد' } };
    // Its address may have been given to another invitation in the meantime.
    const owner = slugIndex.get(claimedSlug(rec));
    const slugLost = !!owner && owner !== id;
    if (slugLost) await writeRecord({ ...rec, draft: { ...rec.draft, slug: '' }, published: null, publishedAt: null, revision: rec.revision + 1, updatedAt: new Date().toISOString() });
    else await syncIndex(true);
    return { status: 200, body: { ok: true, slugLost } };
  });
  res.status(out.status).json(out.body);
});

api.delete('/trash/:key', async (req, res) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  if (!TRASH_KEY_RE.test(req.params.key)) return res.status(404).json({ error: 'این مورد در حذف‌شده‌ها نیست' });
  await purgeTrash(req.params.key);
  res.json({ ok: true });
});

/** Load a record the caller may edit, or send the error response. */
async function editable(req: Request, res: Response): Promise<LiveRecord | null> {
  const rec = await readLive(req.params.id);
  if (!rec) {
    res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
    return null;
  }
  if (!canEdit(req, rec)) {
    res.status(401).json({ error: 'اجازه دسترسی به این دعوتنامه را ندارید' });
    return null;
  }
  return rec;
}

// ----- history

api.get('/records/:id/history', async (req, res) => {
  if (!(await editable(req, res))) return;
  const rec = await readRecord(req.params.id);
  res.set('Cache-Control', 'no-store').json(
    (rec?.history ?? []).map((h, i, list) => ({
      id: snapshotId(h),
      at: h.at,
      kind: h.kind,
      revision: h.revision,
      company: h.draft.company.name,
      event: h.draft.event.title,
      draft: h.draft,
      by: h.by ?? '',
      // What changed from this version to the next newer one
      changes: changesBetween(h.draft, list[i - 1]?.draft ?? rec!.draft).map(c => c.label),
    })),
  );
});

/** Keep an edit that is about to be discarded (edit conflict) in the history, so it can be restored. */
api.post('/records/:id/snapshot', json, async (req, res) => {
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه ویرایش این دعوتنامه را ندارید' } };
    const { draft } = applyDraft(req, rec, req.body?.config);
    const snapshot: Snapshot = { at: new Date().toISOString(), kind: 'conflict', revision: Number(req.body?.baseRevision) || rec.revision, draft };
    if (!rec.history.some(h => sameJson(h.draft, draft))) await writeRecord({ ...rec, history: [snapshot, ...rec.history].slice(0, HISTORY_MAX) });
    return { status: 200, body: { ok: true } };
  });
  res.status(out.status).json(out.body);
});

/** Restore an earlier version (or the published one) as the current draft. The current draft is kept in the history. */
api.post('/records/:id/restore', json, async (req, res) => {
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه ویرایش این دعوتنامه را ندارید' } };
    const source = req.body?.source === 'published' ? rec.published : rec.history.find(h => snapshotId(h) === req.body?.id)?.draft;
    if (!source) return { status: 404, body: { error: 'این نسخه پیدا نشد' } };
    const { draft } = applyDraft(req, rec, source);
    const next = { ...rec, draft, history: withHistory(rec, 'before-restore', true), revision: rec.revision + 1, updatedAt: new Date().toISOString(), ...withActivity(rec, byOf(req), 'بازگردانی نسخه قبلی') };
    await writeRecord(next);
    return { status: 200, body: await recordView(next) };
  });
  res.status(out.status).json(out.body);
});

// ----- copy

api.post('/records/:id/duplicate', limit('create', 60, 3_600_000), json, async (req, res) => {
  if (!canCreate(req)) return res.status(401).json({ error: 'برای ساخت دعوتنامه جدید رمز مدیر لازم است' });
  const rec = await editable(req, res);
  if (!rec) return;
  const mode = req.body?.mode === 'newOrganizer' ? 'newOrganizer' : 'newEvent';
  const editToken = newToken();
  const draft = sanitizeInvitation(copyInvitation(rec.draft, mode));
  if (!canEditFooter(req)) draft.footer = { ...DEFAULT_FOOTER };
  // Same organiser → keep its sales reps, links and tracking options (new report tokens).
  const tracking = mode === 'newEvent' ? sanitizeTracking({ ...rec.tracking, reps: rec.tracking.reps.map(r => ({ ...r, reportToken: '' })), links: rec.tracking.links.map(({ owners: _o, ...l }) => l) }) : emptyTracking();
  const notify = mode === 'newEvent' ? rec.notify : { ...DEFAULT_NOTIFY };
  // Check-in options carry over for the same organiser, but always with a new staff link.
  const checkin = sanitizeCheckin(mode === 'newEvent' ? { ...rec.checkin, staffToken: '' } : {}, newToken);
  const outreach = structuredClone(mode === 'newEvent' ? rec.outreach : DEFAULT_OUTREACH);
  outreach.reminder.enabled = outreach.thanks.enabled = false; // never text a new event's guests unasked
  const copy = newRecord(draft, editToken, actorOf(req), { tracking, notify, checkin, outreach });
  copy.manage.requireApproval = rec.manage.requireApproval;
  await withSlugLock(() => writeRecord(copy));
  res.status(201).json({ ...(await recordView(copy)), editToken });
});

// ----- RSVP & stats for the owner

api.get('/records/:id/rsvps', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  res.set('Cache-Control', 'no-store').json((await readRsvps(rec.id)).map(rsvpView));
});

api.delete('/records/:id/rsvps/:rid', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  const removed = await updateRsvps(rec.id, list => {
    const i = list.findIndex(r => r.id === req.params.rid);
    return i < 0 ? null : list.splice(i, 1)[0];
  });
  if (removed) {
    // Keep the counters in step with the list.
    countAnswer(rec.id, removed, null);
    if (removed.checkedInAt) countArrival(rec.id, removed, new Date(removed.checkedInAt), -1);
  }
  res.json({ ok: true });
});

api.get('/records/:id/stats', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  const s = await stats.read(rec.id);
  res.set('Cache-Control', 'no-store').json({ totals: statTotals(s.days), ...s });
});

// ----- system settings (SMS panel) – admin only, stored on the server, never hard-coded

/** How the studio itself is told about its clients' messages. */
interface StudioSettings {
  /** Text the member responsible, and these numbers, when a client comments, approves or sends information */
  notifySms: boolean;
  numbers: string;
  /** Default for new invitations */
  requireApproval: boolean;
}
const sanitizeStudio = (i: any): StudioSettings => ({ notifySms: i?.notifySms !== false, numbers: typeof i?.numbers === 'string' ? i.numbers.slice(0, 500) : '', requireApproval: i?.requireApproval === true });

let settingsCache: { sig: string; sms: SmsSettings; studio: StudioSettings } | null = null;
const getSettings = async () => (await loadSettings()).sms;
const getStudio = async () => (await loadSettings()).studio;
/** Current settings (re-read when the file changed: another process may have saved them). */
async function loadSettings(): Promise<NonNullable<typeof settingsCache>> {
  const sig = await fileSig(SETTINGS_FILE);
  if (settingsCache?.sig === sig) return settingsCache;
  let raw: any;
  try {
    raw = await readJson(SETTINGS_FILE);
  } catch (e) {
    // Damaged without a backup: SMS is off until the admin enters the settings again (the page says so).
    if (!(e instanceof DamagedFileError)) throw e;
  }
  const sms = raw?.sms ? sanitizeSmsSettings(raw.sms, { ...DEFAULT_SMS_SETTINGS, ...raw.sms, custom: { ...DEFAULT_SMS_SETTINGS.custom, ...raw.sms.custom } }) : { ...DEFAULT_SMS_SETTINGS };
  return (settingsCache = { sig, sms, studio: sanitizeStudio(raw?.studio) });
}
const settingsView = async (sms: SmsSettings) => ({ sms: maskSmsSettings(sms), studio: await getStudio(), sentToday: await smsQueue.sentToday(), damaged: damagedFiles.has(SETTINGS_FILE) });
/** Settings hold credentials: admin only (or local development without an admin password). */
const canManageSettings = (req: Request) => (ADMIN_PASSWORD ? isAdmin(req) : !isProd);

api.get('/settings', async (req, res) => {
  if (!canManageSettings(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  res.set('Cache-Control', 'no-store').json(await settingsView(await getSettings()));
});

/** Install health for the settings page: lets a non-technical admin confirm the setup. */
api.get('/health', async (req, res) => {
  if (!canManageSettings(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  const ip = clientIp(req).replace(/^::ffff:/, '');
  let dataWritable = false;
  try {
    const probe = path.join(DATA_DIR, `.write-test-${crypto.randomUUID()}`);
    await fs.writeFile(probe, 'ok');
    await fs.rm(probe);
    dataWritable = true;
  } catch {
    /* reported below */
  }
  const inside = (dir: string, parent: string) => dir === parent || dir.startsWith(parent + path.sep);
  res.set('Cache-Control', 'no-store').json({
    ip,
    ipOk: !!ip && ip !== 'unknown' && !LOOPBACK.has(ip),
    node: process.versions.node,
    nodeOk: Number(process.versions.node.split('.')[0]) >= 20,
    version: process.env.APP_VERSION || '',
    dataDir: DATA_DIR,
    dataWritable,
    dataOutsideApp: !inside(DATA_DIR, APP_ROOT),
    dataNotPublic: !/[\\/](public_html|www|htdocs)([\\/]|$)/.test(DATA_DIR),
    publicUrl: PUBLIC_URL,
    basePath: BASE_PATH,
    passwordStrong: ADMIN_PASSWORD.length >= 10,
    ffmpeg: ffmpegAvailable,
    sms: (await getSettings()).provider !== 'none',
    damaged: [...damagedFiles].map(([file, d]) => ({ file: path.relative(DATA_DIR, file), ...d })),
  });
});

api.put('/settings', express.json({ limit: '64kb' }), async (req, res) => {
  if (!canManageSettings(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  const sms = await withLock('settings', async () => {
    const now = await loadSettings();
    const next = req.body?.sms ? sanitizeSmsSettings(req.body.sms, now.sms) : now.sms;
    await writeJson(SETTINGS_FILE, { sms: next, studio: req.body?.studio ? sanitizeStudio(req.body.studio) : now.studio }, { mode: 0o600 });
    return next;
  });
  res.json(await settingsView(sms));
});

api.post('/settings/test-sms', limit('smstest', 20, 3_600_000), express.json({ limit: '8kb' }), async (req, res) => {
  if (!canManageSettings(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
  const to = formatMobile(String(req.body?.to || ''), (await getSettings()).numberFormat);
  if (!to) return res.status(400).json({ error: 'شماره موبایل معتبر نیست.' });
  const outcome = await smsQueue.sendWithinCap([to], String(req.body?.message || 'پیام آزمایشی سامانه دعوتنامه').slice(0, 500));
  res.json(outcome.capped ? { ok: false, status: 0, detail: 'سقف روزانه ارسال پیامک پر شده است.' } : outcome.result);
});

// ----- SMS notifications for attendance confirmations

const smsQueue = createSmsQueue({ dir: NOTIFY_DIR, dayFile: path.join(DATA_DIR, 'sms-day.json'), withLock, exists: recordExists, settings: getSettings, onBulkResult: (id, logId, ok, detail) => guestApi.onSmsResult(id, logId, ok, detail) });

async function notifyRsvp(rec: LiveRecord, config: InvitationConfig, entry: Rsvp, rep?: Tracking['reps'][number], link?: Tracking['links'][number]) {
  const n = rec.notify;
  if (!n.enabled) return;
  const fmt = (await getSettings()).numberFormat;
  const to = new Set<string>();
  if (n.toRep && rep) {
    const m = formatMobile(rep.phone, fmt) || formatMobile(rep.whatsapp, fmt);
    if (m) to.add(m);
  }
  for (const m of parseNumbers(n.extraNumbers, fmt)) to.add(m);
  const day = entry.day ? new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${entry.day}T12:00:00Z`)) : 'مشخص نشده';
  const message = renderTemplate(n.template, {
    guest: entry.name,
    org: entry.org ? ` — ${entry.org}` : '',
    phone: entry.phone || '—',
    day,
    count: entry.count.toLocaleString('fa-IR'),
    event: config.event.title,
    company: config.company.name,
    rep: rep?.name || 'شرکت',
    source: link ? `${link.label || link.code} (${channelLabel(link.channel)})${entry.referral ? '، ارجاع' : ''}` : 'لینک اصلی',
  });
  await smsQueue.queue({ recordId: rec.id, logId: entry.id, to, message, noRecipientReason: rep ? 'کارشناس شماره موبایل معتبر ندارد و شماره دیگری هم تعیین نشده است.' : 'گیرنده‌ای تعیین نشده است.' });
}

/** Ticket messages go to a number an anonymous visitor typed in: keep them few per number and per sender. */
const TICKET_SMS_PER_NUMBER_DAILY = 3;
const TICKET_SMS_PER_IP_HOURLY = 30;

/** Guest's own ticket link by SMS (if enabled and they gave a mobile number). */
async function sendTicketSms(req: Request, rec: LiveRecord, config: InvitationConfig, entry: Rsvp, slug: string) {
  if (!rec.checkin.smsTicket) return;
  const m = formatMobile(entry.phone, (await getSettings()).numberFormat);
  if (!m) return;
  if (hit(`ticket-sms:${phoneKey(m)}`, 86_400_000) > TICKET_SMS_PER_NUMBER_DAILY || hit(`ticket-sms-ip:${clientIp(req)}`, 3_600_000) > TICKET_SMS_PER_IP_HOURLY) return;
  // Without PUBLIC_URL the address could only be taken from the request itself, which the sender controls.
  const base = PUBLIC_URL || (isProd ? '' : publicBase(req));
  const message = renderTemplate(rec.checkin.smsTicketTemplate, {
    guest: smsSafeName(entry.name) || 'مهمان',
    company: config.company.name,
    event: config.event.title,
    link: base ? `${base}/${slug}/t/${entry.ticket}` : entry.ticket ?? '',
    code: entry.ticket ?? '',
  });
  await smsQueue.queue({ recordId: rec.id, logId: `ticket-${entry.id}`, to: new Set([m]), message });
}

/** "Your guest is at the booth" SMS to the rep (and optionally the fixed numbers). */
async function sendArrivalSms(rec: LiveRecord, guest: Rsvp) {
  const c = rec.checkin;
  if (!c.notifyRep && !c.notifyExtra) return;
  const fmt = (await getSettings()).numberFormat;
  const to = new Set<string>();
  const rep = guest.repId ? rec.tracking.reps.find(r => r.id === guest.repId) : undefined;
  if (c.notifyRep && rep) {
    const m = formatMobile(rep.phone, fmt) || formatMobile(rep.whatsapp, fmt);
    if (m) to.add(m);
  }
  if (c.notifyExtra) for (const m of parseNumbers(rec.notify.extraNumbers, fmt)) to.add(m);
  if (!to.size) return; // nobody to tell (e.g. guest of the company link) – not worth a log line
  const config = rec.published ?? rec.draft;
  const time = new Intl.DateTimeFormat('fa-IR', { timeZone: config.event.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date());
  const message = renderTemplate(c.arrivalTemplate, {
    guest: guest.name,
    org: guest.org ? ` — ${guest.org}` : '',
    phone: guest.phone || '—',
    count: guest.count.toLocaleString('fa-IR'),
    time,
    company: config.company.name,
    event: config.event.title,
    rep: rep?.name ?? '',
  });
  await smsQueue.queue({ recordId: rec.id, logId: `arrive-${guest.id}-${Date.now().toString(36)}`, to, message, expiresAt: Date.now() + ARRIVAL_SMS_MAX_AGE_MS });
}

const smsInfo = async () => {
  const sms = await getSettings();
  return { smsReady: sms.provider !== 'none', numberFormat: sms.numberFormat };
};

/**
 * Save one of the live settings (links, notifications, check-in). They are changed from several
 * pages, so a save based on an outdated copy is refused unless the user chose to overwrite.
 */
async function saveLive<K extends 'tracking' | 'notify' | 'checkin' | 'outreach'>(
  req: Request,
  res: Response,
  key: K,
  build: (rec: InvitationRecord) => InvitationRecord[K] | { error: string },
  view: (value: InvitationRecord[K], rev: number) => object,
) {
  const out = await withSlugLock(async () => {
    const rec = await readRecord(req.params.id);
    if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
    if (!canEdit(req, rec)) return { status: 401, body: { error: 'اجازه ویرایش این دعوتنامه را ندارید' } };
    const base = req.body?.baseRev;
    if (base !== undefined && req.body?.force !== true && Number(base) !== rec.liveRev[key]) {
      return { status: 409, body: { error: 'این بخش در جای دیگری تغییر کرده است.', liveConflict: view(rec[key], rec.liveRev[key]) } };
    }
    const value = build(rec);
    if ('error' in value) return { status: 400, body: value };
    const rev = rec.liveRev[key] + (sameJson(value, rec[key]) ? 0 : 1);
    if (rev !== rec.liveRev[key]) await writeRecord({ ...rec, [key]: value, liveRev: { ...rec.liveRev, [key]: rev }, updatedAt: new Date().toISOString() });
    return { status: 200, body: view(value, rev) };
  });
  res.status(out.status).json(out.body);
}

api.get('/records/:id/notify', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  res.set('Cache-Control', 'no-store').json({ notify: rec.notify, rev: rec.liveRev.notify, ...(await smsInfo()), log: await smsQueue.readLog(rec.id) });
});

api.put('/records/:id/notify', express.json({ limit: '16kb' }), (req, res) => saveLive(req, res, 'notify', () => sanitizeNotify(req.body?.notify), (notify, rev) => ({ notify, rev })));

/** Send a sample notification with the current template to the configured recipients. */
api.post('/records/:id/notify/test', limit('smstest', 20, 3_600_000), async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  const config = rec.published ?? rec.draft;
  const rep = rec.tracking.reps[0];
  const sample: Rsvp = { id: `test-${crypto.randomBytes(3).toString('hex')}`, at: new Date().toISOString(), name: 'مهمان آزمایشی', phone: '09120000000', org: 'شرکت نمونه', day: config.event.startDate, count: 2, guest: '', lang: 'fa' };
  await notifyRsvp({ ...rec, notify: { ...rec.notify, enabled: true } }, config, sample, rec.notify.toRep ? rep : undefined, rec.tracking.links.find(l => l.repId === rep?.id));
  res.json({ log: await smsQueue.readLog(rec.id) });
});

// ----- booth check-in

/** Guest's ticket page data (anyone with the 8-character code). */
api.get('/invitations/:slug/ticket/:code', limit('ticket', 120, 60_000), async (req, res) => {
  const rec = await publishedRecord(req.params.slug.toLowerCase());
  const code = req.params.code.toUpperCase();
  if (!rec || !TICKET_RE.test(code)) return res.status(404).json({ error: 'بلیت پیدا نشد' });
  const r = (await readRsvps(rec.id)).find(x => x.ticket === code);
  if (!r) return res.status(404).json({ error: 'بلیت پیدا نشد' });
  const c = publicVersion(rec.published!);
  const info: TicketInfo = {
    code,
    name: r.name,
    org: r.org,
    day: r.day,
    count: r.count,
    checkedInAt: r.checkedInAt ?? '',
    cancelled: !attending(r),
    company: c.company.name,
    event: c.event.title,
    location: c.hidden.location ? '' : c.event.location,
    booth: c.hidden.booth ? '' : c.event.booth,
    dateLabel: c.hidden.date ? '' : c.event.dateLabel,
    theme: { primary: c.theme.primary, accent: c.theme.accent, background: c.theme.background },
    logo: c.hidden.logo ? '' : c.company.logo,
  };
  res.set('Cache-Control', 'no-store').json(info);
});

/** Staff access: check-in enabled + the staff token from the check-in link. */
async function staffRecord(req: Request, res: Response): Promise<LiveRecord | null> {
  const rec = await readLive(req.params.id);
  if (!rec || !rec.checkin.enabled || !safeEqual(accessToken(req), rec.checkin.staffToken)) {
    res.status(404).json({ error: 'صفحه ثبت حضور در دسترس نیست' });
    return null;
  }
  return rec;
}

const toGuest = (r: Rsvp): CheckinGuest => ({
  id: r.id,
  name: r.name,
  org: r.org,
  phone: r.phone,
  day: r.day,
  count: r.count,
  ticket: r.ticket ?? '',
  repName: r.repName ?? '',
  channel: r.channel ?? '',
  walkIn: !!r.walkIn,
  checkedInAt: r.checkedInAt ?? '',
  checkedInBy: r.checkedInBy ?? '',
  visits: r.visits ?? 0,
  declined: !attending(r),
});

api.get('/checkin/:id', limit('checkin', 600, 60_000), async (req, res) => {
  const rec = await staffRecord(req, res);
  if (!rec) return;
  const c = rec.published ?? rec.draft;
  res.set('Cache-Control', 'no-store').json({
    company: c.company.name,
    event: c.event.title,
    startDate: c.event.startDate,
    endDate: c.event.endDate,
    timezone: c.event.timezone,
    theme: { primary: c.theme.primary, accent: c.theme.accent },
    guests: (await readRsvps(rec.id)).map(toGuest),
  });
});

// Every staff action is an "operation" with a client-generated id. Operations made while the
// booth was offline are queued on the phone and synced later; the id makes retries safe
// (a lost response never double-counts), and the phone's timestamp is kept as the real time.

interface CheckinOp {
  opId: string;
  type: 'scan' | 'walkin' | 'undo';
  ticket?: string;
  rsvpId?: string;
  name?: string;
  phone?: string;
  org?: string;
  count?: number;
  staff?: string;
  /** When it happened on the phone (ISO) */
  at?: string;
}
interface OpResult {
  opId: string;
  status: 'ok' | 'already' | 'notfound' | 'undone' | 'duplicate' | 'invalid';
  guest: CheckinGuest | null;
}

const opsFile = (id: string) => path.join(OPS_DIR, `${id}.json`);
/** Arrival SMS only if the visit is recent – "your guest is at the booth" an hour later is misleading. */
const ARRIVAL_SMS_MAX_AGE_MS = 45 * 60_000;

/** Accept the phone's timestamp unless it is clearly wrong (future, or older than two weeks). */
function opTime(at: unknown): Date {
  const t = typeof at === 'string' ? Date.parse(at) : NaN;
  const now = Date.now();
  return Number.isFinite(t) && t <= now + 5 * 60_000 && t >= now - 14 * 86_400_000 ? new Date(Math.min(t, now)) : new Date(now);
}

/** Count an arrival (or take it back) on the day it happened. */
function countArrival(recordId: string, guest: Pick<Rsvp, 'walkIn' | 'link' | 'utm'>, at: Date, by: 1 | -1) {
  if (guest.walkIn) stats.bump(recordId, 'walkin', { at, by });
  else stats.bump(recordId, 'checkin', { link: guest.link, utm: guest.utm, at, by });
}

/** Operation ids remembered on each guest entry itself. */
const OPS_PER_GUEST = 12;

async function processOps(rec: LiveRecord, ops: CheckinOp[]): Promise<OpResult[]> {
  const config = rec.published ?? rec.draft;
  const sideEffects: (() => void)[] = [];
  let done: string[] = [];
  const results = await updateRsvps(rec.id, async list => {
    const stored = await readJson<string[]>(opsFile(rec.id)).catch(() => undefined);
    done = Array.isArray(stored) ? stored : [];
    // The ids on the guest entries are saved together with the check-ins themselves, so an
    // operation counts as done exactly when its effect is on disk – even after a crash.
    const seen = new Set([...done, ...list.flatMap(r => [r.opId ?? '', ...(r.opIds ?? [])])]);
    const mark = (g: Rsvp, opId: string) => (g.opIds = [...(g.opIds ?? []), opId].slice(-OPS_PER_GUEST));
    const out: OpResult[] = [];
    for (const op of ops) {
      const opId = String(op.opId || '').slice(0, 64);
      if (!/^[\w-]{8,64}$/.test(opId)) {
        out.push({ opId, status: 'invalid', guest: null });
        continue;
      }
      if (seen.has(opId)) {
        // Already applied (response was lost): report the guest's current state.
        const g = list.find(r => r.opId === opId || r.opIds?.includes(opId) || (op.ticket && r.ticket === String(op.ticket).toUpperCase()) || (op.rsvpId && r.id === op.rsvpId));
        out.push({ opId, status: 'duplicate', guest: g ? toGuest(g) : null });
        continue;
      }
      seen.add(opId);
      done.push(opId);
      const when = opTime(op.at);
      const staff = clean(op.staff, 60);
      if (op.type === 'walkin') {
        const name = clean(op.name, 120);
        if (!name) {
          out.push({ opId, status: 'invalid', guest: null });
          continue;
        }
        const entry: Rsvp = {
          id: crypto.randomBytes(5).toString('hex'),
          at: when.toISOString(),
          name,
          phone: clean(op.phone, 40),
          org: clean(op.org, 120),
          day: new Intl.DateTimeFormat('en-CA', { timeZone: config.event.timezone }).format(when),
          count: Math.min(20, Math.max(1, Math.round(Number(op.count) || 1))),
          guest: '',
          lang: 'fa',
          walkIn: true,
          checkedInAt: when.toISOString(),
          checkedInBy: staff,
          visits: 1,
          opId,
        };
        list.push(entry);
        sideEffects.push(() => countArrival(rec.id, entry, when, 1));
        out.push({ opId, status: 'ok', guest: toGuest(entry) });
        continue;
      }
      const ticket = String(op.ticket || '').toUpperCase();
      const g = list.find(r => (ticket && r.ticket === ticket) || (op.rsvpId && r.id === op.rsvpId));
      if (!g) {
        out.push({ opId, status: 'notfound', guest: null });
        continue;
      }
      if (op.type === 'undo') {
        if (g.checkedInAt) {
          const at = new Date(g.checkedInAt);
          sideEffects.push(() => countArrival(rec.id, g, at, -1));
          delete g.checkedInAt;
          delete g.checkedInBy;
          g.visits = 0;
        }
        mark(g, opId);
        out.push({ opId, status: 'undone', guest: toGuest(g) });
        continue;
      }
      const first = !g.checkedInAt;
      if (!attending(g)) {
        // Had cancelled, but came after all.
        const before = { ...g };
        delete g.status;
        const now = { ...g };
        sideEffects.push(() => countAnswer(rec.id, before, now));
      }
      if (first) {
        g.checkedInAt = when.toISOString();
        g.checkedInBy = staff;
        const guest = { ...g };
        sideEffects.push(() => {
          countArrival(rec.id, guest, when, 1);
          if (Date.now() - when.getTime() <= ARRIVAL_SMS_MAX_AGE_MS) sendArrivalSms(rec, guest).catch(console.error);
        });
      }
      g.visits = (g.visits ?? 0) + 1;
      mark(g, opId);
      out.push({ opId, status: first ? 'ok' : 'already', guest: toGuest(g) });
    }
    return out;
  }, () => writeJson(opsFile(rec.id), done.slice(-5000), { pretty: false, sync: false }));
  sideEffects.forEach(f => f());
  return results;
}

/** Batch endpoint used by the check-in page (online and when syncing an offline queue). */
api.post('/checkin/:id/sync', limit('checkin', 600, 60_000), express.json({ limit: '256kb' }), async (req, res) => {
  const rec = await staffRecord(req, res);
  if (!rec) return;
  const ops = Array.isArray(req.body?.ops) ? (req.body.ops as CheckinOp[]).slice(0, 500) : [];
  res.json({ results: await processOps(rec, ops) });
});

// Single-action endpoints (kept for simple integrations): same processing as /sync.
const singleOp = (type: CheckinOp['type']) => async (req: Request, res: Response) => {
  const rec = await staffRecord(req, res);
  if (!rec) return;
  const [r] = await processOps(rec, [{ ...req.body, type, opId: req.body?.opId || crypto.randomUUID() }]);
  res.status(r.status === 'invalid' ? 400 : 200).json({ status: r.status, guest: r.guest });
};
api.post('/checkin/:id/scan', limit('checkin', 600, 60_000), express.json({ limit: '4kb' }), singleOp('scan'));
api.post('/checkin/:id/undo', limit('checkin', 600, 60_000), express.json({ limit: '4kb' }), singleOp('undo'));
api.post('/checkin/:id/walkin', limit('checkin', 600, 60_000), express.json({ limit: '4kb' }), singleOp('walkin'));

api.get('/records/:id/checkin', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  res.set('Cache-Control', 'no-store').json({ ...rec.checkin, rev: rec.liveRev.checkin });
});

api.put('/records/:id/checkin', express.json({ limit: '16kb' }), (req, res) =>
  saveLive(
    req,
    res,
    'checkin',
    // The staff token only changes through the explicit "new link" action.
    rec => sanitizeCheckin({ ...req.body?.checkin, staffToken: req.body?.renewToken ? '' : rec.checkin.staffToken }, newToken),
    (checkin, rev) => ({ ...checkin, rev }),
  ),
);

// ----- links & sales reps (live settings, effective immediately)

api.get('/records/:id/tracking', async (req, res) => {
  const rec = await editable(req, res);
  if (!rec) return;
  res.set('Cache-Control', 'no-store').json({ ...rec.tracking, rev: rec.liveRev.tracking });
});

api.put('/records/:id/tracking', express.json({ limit: '1mb' }), (req, res) =>
  saveLive(
    req,
    res,
    'tracking',
    rec => {
      const input = req.body?.tracking;
      if (input?.links?.length > MAX_LINKS || input?.reps?.length > MAX_REPS) {
        return { error: `حداکثر ${MAX_LINKS.toLocaleString('fa-IR')} لینک و ${MAX_REPS.toLocaleString('fa-IR')} کارشناس برای هر دعوتنامه ممکن است؛ تغییرات ذخیره نشد.` };
      }
      const tracking = withLinkOwners(sanitizeTracking(input), rec.tracking, tehranDay());
      // Keep existing report tokens (the client never needs to send them back unchanged)
      for (const r of tracking.reps) {
        const old = rec.tracking.reps.find(o => o.id === r.id);
        if (old && !input?.reps?.find((x: any) => x?.id === r.id)?.reportToken) r.reportToken = old.reportToken;
      }
      return tracking;
    },
    (tracking, rev) => ({ ...tracking, rev }),
  ),
);

/** A sales rep's own read-only report: their links, visits and RSVPs only. */
api.get('/rep-report/:id', limit('report', 120, 60_000), async (req, res) => {
  const rec = await readLive(req.params.id);
  const t = rec?.tracking;
  const rep = t?.reps.find(r => r.id === String(req.query.rep || ''));
  if (!rec || !t || !rep || !t.settings.enabled || !t.settings.repDashboards || !safeEqual(accessToken(req), rep.reportToken)) {
    return res.status(404).json({ error: 'گزارش پیدا نشد' });
  }
  // Links the rep has now or had before; each day's visits belong to whoever had the link that day.
  const owned = t.links.filter(l => everOwnedBy(l, rep.id));
  const links = owned.filter(l => l.repId === rep.id).map(({ owners: _o, ...l }) => l);
  const all = await stats.read(rec.id);
  const linkStats: Record<string, Record<string, DayStats>> = {};
  const days: Record<string, DayStats> = {};
  for (const l of owned) {
    for (const key of [l.code, `${l.code}+ref`]) {
      for (const [day, c] of Object.entries(all.links[key] ?? {})) {
        if (repOfLinkOn(l, day) !== rep.id) continue;
        (linkStats[key] ??= {})[day] = c;
        for (const [k, v] of Object.entries(c)) (days[day] ??= {})[k] = (days[day][k] ?? 0) + v;
      }
    }
  }
  const rsvps = (await readRsvps(rec.id)).filter(r => r.repId === rep.id && attending(r)).map(rsvpView);
  const c = rec.published ?? rec.draft;
  res.set('Cache-Control', 'no-store').json({
    company: c.company.name,
    event: c.event.title,
    slug: rec.published?.slug ?? '',
    eventDates: { start: c.event.startDate, end: c.event.endDate },
    rep: { id: rep.id, name: rep.name, title: rep.title },
    theme: { primary: c.theme.primary, accent: c.theme.accent },
    links,
    stats: { totals: statTotals(days), days, links: linkStats, utm: {} },
    rsvps,
  });
});

// ----- project work with the client, guest lists and messages (own files)

const guestLists = createGuestLists({ dir: GUESTS_DIR, withLock, exists: recordExists });

/** What the route files share with this one. */
const context = {
  api,
  limit,
  hit,
  json,
  withLock,
  withSlugLock,
  readLive,
  readRecord,
  writeRecord,
  recordView,
  recordIds: async () => {
    await syncIndex();
    return [...recordIndex.keys()];
  },
  editable,
  canEdit,
  canCreate,
  isAdmin,
  isStaff,
  isApproved,
  draftHash,
  publicFeedback,
  actorOf,
  memberIdOf: (req: Request) => members.get(req)?.id ?? '',
  byOf,
  accessToken,
  safeEqual,
  newToken,
  clean,
  withActivity,
  team,
  getSettings,
  getStudio,
  smsQueue,
  stats,
  publishedRecord,
  readRsvps,
  updateRsvps,
  rsvpView,
  countAnswer,
  newTicketCode,
  saveLive,
  guestLists,
  surveyFile: (id: string) => path.join(SURVEY_DIR, `${id}.json`),
  templatesFile: TEMPLATES_FILE,
  /** Address of the site for links in messages; '' if it isn't configured (never taken from a visitor's request) */
  baseUrl: (req?: Request) => PUBLIC_URL || (!isProd && req ? publicBase(req) : ''),
};
export type Context = typeof context;
const guestApi = guestRoutes(context);
projectRoutes(context);

// ---------------------------------------------------------------- uploads

/** Uploads are allowed for creators, or for the owner of an existing invitation (x-edit-id + x-edit-token). */
async function canUpload(req: Request) {
  if (canCreate(req)) return true;
  const rec = await readLive(String(req.get('x-edit-id') || ''));
  if (!rec) return false;
  if (canEdit(req, rec)) return true;
  // The client may send pictures and documents (information form, comments), a limited number a day.
  const token = accessToken(req);
  const client = safeEqual(token, rec.clientToken) || safeEqual(token, rec.previewToken);
  return client && (req.query.kind === 'image' || req.query.kind === 'doc') && hit(`client-upload:${rec.id}`, 86_400_000) <= 60;
}

function run(cmd: string, args: string[], timeoutMs: number) {
  return new Promise<void>((resolve, reject) => execFile(cmd, args, { timeout: timeoutMs }, err => (err ? reject(err) : resolve())));
}

/** Video conversion takes all the CPU a shared host gives us: one at a time, the rest wait in line. */
let videoQueue: Promise<unknown> = Promise.resolve();
function processVideo(input: string, base: string) {
  const run = videoQueue.then(() => convertVideo(input, base));
  videoQueue = run.catch(() => {});
  return run;
}

/** Convert any uploaded video to a small, universally playable H.264 MP4 and extract a poster frame. */
async function convertVideo(input: string, base: string): Promise<{ video: string; poster?: string } | null> {
  if (!ffmpegAvailable) return null;
  const outName = `${base}.mp4`;
  const posterName = `${base}-poster.jpg`;
  const out = path.join(UPLOADS_DIR, outName);
  try {
    await run(
      FFMPEG,
      ['-y', '-i', input, '-an', '-t', '30', '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2", '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-crf', '28', '-preset', 'veryfast', '-movflags', '+faststart', out],
      240_000,
    );
  } catch (e) {
    console.error('[ffmpeg] transcode failed', e);
    await fs.rm(out, { force: true });
    return null;
  }
  try {
    await run(FFMPEG, ['-y', '-ss', '1', '-i', out, '-frames:v', '1', '-q:v', '5', path.join(UPLOADS_DIR, posterName)], 60_000);
    return { video: outName, poster: posterName };
  } catch {
    return { video: outName };
  }
}

api.post('/uploads', limit('upload', 60, 3_600_000), async (req, res) => {
  if (!(await canUpload(req))) return res.status(401).json({ error: 'اجازه بارگذاری فایل را ندارید' });
  const kind = String(req.query.kind || '') as UploadKind;
  const rule = UPLOAD_RULES[kind];
  const ext = extOf(String(req.query.name || ''));
  if (!rule || !rule.exts.includes(ext)) {
    return res.status(400).json({ error: `فرمت فایل مجاز نیست. فرمت‌های مجاز: ${rule?.exts.join('، ') ?? '-'}` });
  }
  if (kind === 'video' && NEEDS_TRANSCODE.includes(ext) && !ffmpegAvailable) {
    return res.status(400).json({ error: 'سرور امکان تبدیل فایل MOV را ندارد؛ لطفاً ویدئو را با فرمت MP4 بارگذاری کنید.' });
  }
  const maxBytes = rule.maxMb * 1024 * 1024;
  if (Number(req.get('content-length') || 0) > maxBytes) return res.status(413).json({ error: `حداکثر حجم مجاز ${rule.maxMb} مگابایت است` });
  if (uploadsBytes > UPLOAD_QUOTA_MB * 1024 * 1024) return res.status(507).json({ error: 'فضای ذخیره‌سازی سرور پر است؛ با مدیر سامانه تماس بگیرید.' });

  // Stream to disk (never buffer the whole file in memory), aborting once the limit is exceeded.
  const base = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  const name = `${base}.${ext}`;
  const target = path.join(UPLOADS_DIR, name);
  let size = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      cb(size > maxBytes ? Object.assign(new Error('too large'), { code: 'TOO_LARGE' }) : null, chunk);
    },
  });
  try {
    await pipeline(req, counter, createWriteStream(target));
  } catch (e: any) {
    await fs.rm(target, { force: true });
    if (e?.code === 'TOO_LARGE') return res.status(413).json({ error: `حداکثر حجم مجاز ${rule.maxMb} مگابایت است` });
    return res.status(400).json({ error: 'بارگذاری فایل ناقص ماند' });
  }
  if (size === 0) {
    await fs.rm(target, { force: true });
    return res.status(400).json({ error: 'فایل خالی است' });
  }
  uploadsBytes += size;

  if (kind === 'video') {
    const processed = await processVideo(target, base);
    if (processed) {
      if (processed.video !== name) await fs.rm(target, { force: true });
      uploadsBytes = await dirSize(UPLOADS_DIR);
      return res.status(201).json({ url: `uploads/${processed.video}`, poster: processed.poster ? `uploads/${processed.poster}` : undefined, transcoded: true });
    }
    if (NEEDS_TRANSCODE.includes(ext)) {
      await fs.rm(target, { force: true });
      return res.status(422).json({ error: 'تبدیل ویدئو ناموفق بود؛ لطفاً فایل MP4 بارگذاری کنید.' });
    }
  }
  res.status(201).json({ url: `uploads/${name}`, transcoded: false });
});

api.use((_req, res) => res.status(404).json({ error: 'یافت نشد' }));
api.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'حجم درخواست بیش از حد مجاز است' });
  // Malformed JSON, a broken %-escape in the address, … – the request's fault, not ours.
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) return res.status(status).json({ error: status === 404 ? 'یافت نشد' : 'درخواست نامعتبر است.' });
  console.error(`[api] ${req.method} ${req.originalUrl.split('?')[0]}:`, err);
  if (err instanceof DamagedFileError) return res.status(503).json({ error: 'فایل اطلاعات این بخش روی سرور آسیب دیده است؛ چیزی بازنویسی نشد. مدیر سامانه باید آن را از پشتیبان برگرداند.', damaged: true });
  res.status(500).json({ error: 'خطای سرور؛ چند لحظه بعد دوباره تلاش کنید.' });
});

// ---------------------------------------------------------------- HTML (link previews, themed splash, 404s)

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const publicBase = (req: Request) => PUBLIC_URL || `${req.protocol}://${req.get('host')}${BASE_PATH}`;

/** Path relative to the base: "", "builder", "builder/x", "<slug>" */
const relPath = (req: Request) => req.path.replace(/^\/+|\/+$/g, '');

async function renderPage(html: string, req: Request): Promise<{ status: number; html: string }> {
  const rel = relPath(req);
  if (!rel || rel === 'builder' || rel.startsWith('builder/')) return { status: 200, html };
  if (/^(?:preview|checkin|rep|client|report)\/|^(?:settings|team)$/.test(rel)) return { status: 200, html: html.replace('<head>', '<head>\n    <meta name="robots" content="noindex">') };
  const parts = rel.split('/');
  // <slug>/<link code>: tracked link of a published invitation
  const isTicket = parts.length === 3 && parts[1] === 't' && TICKET_RE.test(parts[2].toUpperCase());
  if (isTicket) parts.length = 1;
  if (parts.length > 2 || (parts.length === 2 && !CODE_RE.test(parts[1].toLowerCase()))) return { status: 404, html };
  const slug = decodeURIComponent(parts[0]).toLowerCase();
  const rec = await publishedRecord(slug);
  if (!rec) return { status: 404, html };
  const c = publicVersion(rec.published!); // hidden items stay out of link previews too

  const base = publicBase(req);
  const title = `${c.event.badge || 'دعوتنامه'} ${c.event.title} | ${c.company.name}`;
  const desc = [fillPlaceholders(c.event.welcomeText, c).replace(/\s+/g, ' ').trim(), c.event.dateLabel, c.event.location].filter(Boolean).join(' - ') || title;
  // Messengers can't render SVG previews: prefer the dedicated share image, then raster logos, then the video poster.
  const image = [c.company.shareImage, c.company.logo, c.company.icon, c.media.videoPoster].find(p => p && !p.endsWith('.svg'));
  const tags = [
    `<meta name="description" content="${escapeHtml(desc)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${escapeHtml(c.company.name)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(desc)}">`,
    `<meta property="og:url" content="${escapeHtml(`${base}/${rel}`)}">`,
    image ? `<meta property="og:image" content="${escapeHtml(`${base}/${image}`)}">` : '',
    `<meta name="twitter:card" content="${c.company.shareImage ? 'summary_large_image' : 'summary'}">`,
    `<meta name="theme-color" content="${c.theme.background}">`,
  ]
    .filter(Boolean)
    .join('\n    ');
  html = html
    // Functions, not strings: a name such as "A$&B" must not be read as a replacement pattern.
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(title)}</title>\n    ${tags}`)
    // Splash in the invitation's own colours (no dark flash before a light theme, etc.)
    .replace('--splash-bg:#0f172a', `--splash-bg:${c.theme.background}`)
    .replace('--splash-accent:#38bdf8', `--splash-accent:${c.theme.accent}`);
  return { status: 200, html };
}

/**
 * Browser-side protections for our own pages. Guest pages may be embedded in the company's
 * website; the admin, preview, check-in and report pages may not (clickjacking).
 */
function securityHeaders(html: string, guestPage: boolean) {
  const scripts = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
  const csp = [
    "default-src 'self'",
    ["script-src 'self'", ...scripts].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    'frame-src https: http:', // interactive booth maps live on any site
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    ...(guestPage ? [] : ["frame-ancestors 'self'"]),
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    ...(guestPage ? {} : { 'X-Frame-Options': 'SAMEORIGIN' }),
  };
}

/** Secret behind the "known device" tokens (created once, shared by all processes). */
async function loadDeviceSecret() {
  const file = path.join(DATA_DIR, 'device-secret');
  await fs.writeFile(file, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }).catch(() => {});
  deviceSecret = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
}

const housekeeping = async () => {
  await purgeOldTrash();
  await collectGarbage();
  for (const dir of [DATA_DIR, INVITES_DIR, RSVP_DIR, STATS_DIR, NOTIFY_DIR, OPS_DIR, LOCKS_DIR, GUESTS_DIR, SURVEY_DIR]) await cleanTmp(dir);
};

async function start() {
  await loadDeviceSecret();
  await syncIndex();
  await housekeeping().catch(e => console.error('[cleanup]', e));
  setInterval(() => housekeeping().catch(e => console.error('[cleanup]', e)), 6 * 3_600_000).unref();
  smsQueue.start().catch(e => console.error('[sms]', e));
  guestApi.start();

  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    next();
  });

  let template: (req: Request) => Promise<string>;
  if (!isProd) {
    // Dev: Vite serves /in/src/*, /in/@vite/* and public files itself (it knows the base path).
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', base: `${BASE_PATH}/` });
    app.use(vite.middlewares);
    template = async req => vite.transformIndexHtml(req.originalUrl, await fs.readFile(path.join(APP_ROOT, 'index.html'), 'utf8'));
  }

  // Accept requests with or without the base prefix: works behind nginx (prefix kept) and
  // cPanel/Passenger apps mounted on a sub-URI (prefix may already be stripped).
  if (BASE_PATH) {
    app.use((req, _res, next) => {
      if (req.url === BASE_PATH || req.url.startsWith(`${BASE_PATH}/`) || req.url.startsWith(`${BASE_PATH}?`)) req.url = req.url.slice(BASE_PATH.length) || '/';
      next();
    });
  }

  app.use('/api', api);

  // User uploads: sandboxed so an uploaded SVG can never run script on our origin.
  app.use(
    '/uploads',
    express.static(UPLOADS_DIR, {
      immutable: true,
      maxAge: '365d',
      setHeaders(res, file) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // (browsers can't show a PDF inside a sandboxed page)
        if (UPLOAD_RULES.doc.exts.includes(extOf(file))) res.setHeader('Content-Disposition', 'attachment');
      },
    }),
  );

  if (isProd) {
    const dist = path.join(APP_ROOT, 'dist');
    if (!existsSync(path.join(dist, 'index.html'))) throw new Error(`${dist}/index.html not found – run \`npm run build\` first`);
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
    // The check-in service worker must always be revalidated so updates reach the booth phones.
    app.get('/sw.js', (_req, res) => res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': `${BASE_PATH}/checkin/` }).sendFile(path.join(dist, 'sw.js')));
    app.use(express.static(dist, { index: false, maxAge: '7d' }));
    const html = await fs.readFile(path.join(dist, 'index.html'), 'utf8');
    template = async () => html;
  }

  app.get('*', async (req, res, next) => {
    try {
      if (path.extname(req.path)) return res.status(404).type('text').send('Not found'); // missing file, not a page
      const page = await renderPage(await template(req), req);
      const rel = relPath(req);
      const guestPage = !!rel && !/^(?:builder|preview|checkin|rep|settings)(?:\/|$)/.test(rel);
      if (isProd) res.set(securityHeaders(page.html, guestPage)); // (Vite's dev client needs inline scripts)
      res.status(page.status).set('Cache-Control', 'no-cache').type('html').send(page.html);
    } catch (e) {
      next(e);
    }
  });

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = Number(err?.status) || 500;
    if (status >= 500) console.error(`[page] ${req.path}:`, err);
    const text = status >= 500 ? 'این صفحه موقتاً در دسترس نیست؛ چند دقیقه بعد دوباره تلاش کنید.' : 'آدرس صفحه درست نیست.';
    res.status(status).type('html').send(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>خطا</title><body style="font-family:Tahoma,sans-serif;text-align:center;padding:20vh 1rem">${text}</body></html>`);
  });

  app.listen(PORT as any, () => {
    console.log(`Expo invitation builder on http://localhost:${PORT}${BASE_PATH}/  (data: ${DATA_DIR}, video processing: ${ffmpegAvailable ? 'on' : 'off'})`);
    if (!ADMIN_PASSWORD) console.warn('[warn] ADMIN_PASSWORD is not set – anyone can create invitations and upload files.');
  });
}

// Background work (SMS retries, stats flush, cleanup) must never crash the server either.
process.on('unhandledRejection', err => console.error('[unhandled]', err));

start().catch(err => {
  // Set by the release's app.js: shows the reason on the page.
  const report = (globalThis as any).startupFailed;
  if (report) return report(err);
  console.error(err);
  process.exit(1);
});
