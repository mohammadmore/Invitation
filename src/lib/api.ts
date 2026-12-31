import type { CopyMode, InvitationConfig, Issue, IssueField, Lang } from '../shared/invitation';
import { extOf, NEEDS_TRANSCODE, UPLOAD_RULES, VIDEO_WARN_MB, type UploadKind } from '../shared/uploads';
import { apiUrl } from './paths';
import { local, session } from './storage';
import type { PublicLinkInfo, PublicTracking, Tracking, TrackedLink } from '../shared/tracking';
import type { NotifyLogEntry, NotifySettings, SecretField, SmsSettings } from '../shared/notify';
import type { CheckinGuest, CheckinSettings, ScanStatus, TicketInfo } from '../shared/checkin';

import type { Activity, Attachment, Brief, Feedback, Manage, Member, StudioTemplate } from '../shared/project';
import type { Change } from '../shared/parts';
import type { GuestView, MessageKind, Outreach, SurveyAnswer } from '../shared/guests';

export type { Feedback };
export { inviteUrl, editUrl } from './paths';
export type { UploadKind };

const ADMIN_KEY = 'expo-invite-admin';
const MINE_KEY = 'expo-invite-mine';
const DEVICE_KEY = 'expo-invite-device';
const SESSION_KEY = 'expo-invite-session';

export const getAdminPassword = () => session.get(ADMIN_KEY) || '';
export const setAdminPassword = (p: string) => (p ? void session.set(ADMIN_KEY, p) : session.remove(ADMIN_KEY));

/** Signed in as a member of the studio (kept in this browser until signing out) */
export const setSession = (token: string) => (token ? void local.set(SESSION_KEY, token) : local.remove(SESSION_KEY));
export const hasLogin = () => !!(getAdminPassword() || local.get(SESSION_KEY));
export function signOut() {
  setAdminPassword('');
  setSession('');
}

/** Client pages: token sent with their uploads. */
let clientAuth: { id: string; token: string } | null = null;
export const setClientAuth = (a: typeof clientAuth) => (clientAuth = a);

/** Credentials for the invitation currently being edited (sent with uploads/updates). */
let editAuth: { id: string; token: string } | null = null;
export const setEditAuth = (a: typeof editAuth) => (editAuth = a);

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  const admin = getAdminPassword();
  if (admin) {
    h['x-admin-password'] = admin;
    const device = local.get(DEVICE_KEY);
    if (device) h['x-device'] = device;
  }
  const member = local.get(SESSION_KEY);
  if (member) h['x-session'] = member;
  if (clientAuth) {
    h['x-edit-id'] = clientAuth.id;
    h['x-access-token'] = clientAuth.token;
  }
  if (editAuth) {
    h['x-edit-id'] = editAuth.id;
    h['x-edit-token'] = editAuth.token;
  }
  return h;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public field?: IssueField,
    public issues?: Issue[],
    /** On a 409 edit conflict: the record as it is now on the server */
    public conflictRecord?: RecordView,
    /** On a 409 of a live setting (links, notifications, check-in): its current value */
    public liveConflict?: unknown,
    /** Machine-readable reason ("day", "ended", …) */
    public code?: string,
  ) {
    super(message);
  }
}

/** `access`: token of a preview / check-in / report link (in a header, so it doesn't end up in server logs). */
async function request<T>(method: string, path: string, body?: unknown, access?: string): Promise<T> {
  let res: Response;
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: { ...authHeaders(), ...(access ? { 'x-access-token': access } : {}), ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: payload,
      // A save started while the page is being closed should still arrive (browsers allow up to 64 KB).
      keepalive: method !== 'GET' && document.hidden && (payload?.length ?? 0) < 20_000,
    });
  } catch {
    throw new ApiError('ارتباط با سرور برقرار نشد؛ اتصال اینترنت را بررسی کنید.', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `خطا (${res.status})`, res.status, data.field, data.issues, data.conflict ? data.record : undefined, data.liveConflict, data.code);
  return data as T;
}

export interface ServerMeta {
  adminRequired: boolean;
  /** Members have their own accounts */
  team?: boolean;
  videoProcessing: boolean;
  smsReady?: boolean;
}

export type RecordStatus = 'draft' | 'published' | 'changed';

export interface RecordSummary {
  id: string;
  slug: string;
  company: string;
  event: string;
  status: RecordStatus;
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
  newBrief: boolean;
  /** Part of its data can't be read on the server (damaged file) */
  damaged?: 'invitation' | 'rsvps';
}

export interface TrashItem {
  key: string;
  id: string;
  company: string;
  event: string;
  slug: string;
  deletedAt: string;
  until: string;
  rsvps: number;
}

export interface RecordView extends RecordSummary {
  draft: InvitationConfig;
  previewToken: string;
  publishedAt: string | null;
  publishedSlug: string;
  feedback: Feedback[];
  clientToken: string;
  /** Several tracked links are in use */
  trackingOn: boolean;
  approved: boolean;
  manage: Manage;
  brief: Brief;
  activity: Activity[];
}

export interface HistoryEntry {
  id: string;
  at: string;
  kind: 'auto' | 'publish' | 'before-restore' | 'conflict';
  revision: number;
  company: string;
  event: string;
  draft: InvitationConfig;
  by: string;
  /** What changed after this version */
  changes: string[];
}

export interface Rsvp {
  id: string;
  at: string;
  name: string;
  phone: string;
  org: string;
  day: string;
  count: number;
  guest: string;
  lang: Lang;
  status?: 'no';
  guestId?: string;
  link?: string;
  repId?: string;
  repName?: string;
  channel?: string;
  via?: string;
  referral?: boolean;
  utm?: string;
  ticket?: string;
  checkedInAt?: string;
  checkedInBy?: string;
  visits?: number;
  walkIn?: boolean;
}

export type DayCounters = Record<string, number>;
export interface Stats {
  totals: DayCounters;
  days: Record<string, DayCounters>;
  /** Per link key ("code", "_" = main link, "+ref" suffix = shared by guests) per day */
  links: Record<string, Record<string, DayCounters>>;
  /** Per "utm_source / utm_campaign" totals */
  utm: Record<string, DayCounters>;
}

export interface RepReport {
  company: string;
  event: string;
  slug: string;
  eventDates: { start: string; end: string };
  rep: { id: string; name: string; title: string };
  theme?: { primary: string; accent: string };
  links: TrackedLink[];
  stats: Stats;
  rsvps: Rsvp[];
}

/** Install health (settings page) */
export interface Health {
  ip: string;
  ipOk: boolean;
  node: string;
  nodeOk: boolean;
  dataDir: string;
  dataWritable: boolean;
  /** Build date and commit of the installed release */
  version: string;
  dataOutsideApp: boolean;
  dataNotPublic: boolean;
  publicUrl: string;
  basePath: string;
  passwordStrong: boolean;
  ffmpeg: boolean;
  sms: boolean;
  /** Data files that can't be read (recovered: their previous version is used) */
  damaged: { file: string; at: string; recovered: boolean }[];
}

export interface StudioSettings {
  notifySms: boolean;
  numbers: string;
  requireApproval: boolean;
}

export interface SettingsView {
  sms: SmsSettings;
  studio: StudioSettings;
  sentToday: number;
  damaged: boolean;
}

/** A live setting together with its revision (see useLiveSettings) */
interface Live<T> {
  value: T;
  rev: number;
}
const live = <T extends object>({ rev, ...value }: T & { rev: number }): Live<T> => ({ value: value as unknown as T, rev });

/** Save a live setting; on a conflict the error carries the current version in the same shape. */
async function saveLive<R, T>(path: string, body: object, view: (r: R) => Live<T>): Promise<Live<T>> {
  try {
    return view(await request<R>('PUT', path, body));
  } catch (e) {
    if (e instanceof ApiError && e.liveConflict) e.liveConflict = view(e.liveConflict as R);
    throw e;
  }
}

export interface Who {
  ok: boolean;
  admin: boolean;
  /** Any member of the studio (or the main admin) */
  staff: boolean;
  name: string;
  memberId: string;
  device?: string;
}

/** The guest behind a personal link or an earlier answer */
export interface Me {
  name: string;
  token: string;
  answer: { attending: boolean; day: string; count: number; ticket: string; visited: boolean } | null;
}

export interface ClientView {
  company: string;
  event: string;
  logo: string;
  theme: { primary: string; accent: string };
  stage: string;
  due: string;
  status: 'draft' | 'published';
  slug: string;
  previewToken: string;
  revision: number;
  approved: boolean;
  feedback: Feedback[];
  brief: Brief;
  missing: string[];
  can: { guests: boolean; report: boolean };
}

export interface Report {
  company: string;
  event: string;
  logo: string;
  location: string;
  booth: string;
  dateLabel: string;
  theme: { primary: string; accent: string };
  at: string;
  totals: DayCounters;
  days: Record<string, DayCounters>;
  checkin: boolean;
  guests: { total: number; sent: number; opened: number; yes: number; no: number };
  rsvp: { answers: number; people: number; declined: number; byDay: Record<string, number> };
  visits: { total: number; people: number; walkIn: number };
  reps: { name: string; answers: number; visits: number }[];
  survey: SurveyAnswer[];
  people: { name: string; org: string; phone: string; day: string; count: number; visited: boolean }[];
}

export interface GuestsView {
  guests: GuestView[];
  smsReady: boolean;
  leftToday: number;
  /** Address used in messages; '' = not configured */
  baseUrl: string;
}
export interface AddedGuests {
  added: number;
  skipped: number;
  full: number;
  guests: GuestView[];
}

const at = (id: string, rest = '') => `records/${encodeURIComponent(id)}${rest}`;
const client = (id: string, rest = '') => `client/${encodeURIComponent(id)}${rest}`;

export const api = {
  meta: () => request<ServerMeta>('GET', 'meta'),
  auth: async () => {
    const r = await request<Who>('POST', 'auth');
    // Remember this browser as one the admin has used: others' wrong passwords can't lock it out.
    if (r.device && !local.get(DEVICE_KEY)) local.set(DEVICE_KEY, r.device);
    return r;
  },
  login: async (username: string, password: string) => {
    const r = await request<{ session: string; member: Member; device: string }>('POST', 'auth/login', { username, password });
    setSession(r.session);
    if (!local.get(DEVICE_KEY)) local.set(DEVICE_KEY, r.device);
    return r.member;
  },
  team: () => request<{ admin: boolean; me: string; members: Member[] }>('GET', 'team'),
  saveMember: (id: string, m: Partial<Member> & { password?: string }) => request<Member>(id ? 'PUT' : 'POST', id ? `team/${id}` : 'team', m),
  removeMember: (id: string) => request<{ ok: boolean }>('DELETE', `team/${id}`),
  changePassword: async (current: string, next: string) => setSession((await request<{ session: string }>('POST', 'team/password', { current, next })).session),
  templates: () => request<StudioTemplate[]>('GET', 'templates'),
  saveTemplate: (recordId: string, name: string) => request<StudioTemplate[]>('POST', 'templates', { recordId, name }),
  removeTemplate: (id: string) => request<StudioTemplate[]>('DELETE', `templates/${id}`),
  // ----- working with the client
  saveManage: (id: string, patch: Partial<Omit<Manage, 'client'>> & { client?: Partial<Manage['client']> }) => request<{ manage: Manage; activity: Activity[] }>('PUT', at(id, '/manage'), patch),
  renewClientLinks: (id: string) => request<{ clientToken: string; previewToken: string }>('POST', at(id, '/client-links'), {}),
  briefSeen: (id: string, seen = true) => request<{ brief: Brief }>('POST', at(id, '/brief/seen'), { seen }),
  replyFeedback: (id: string, fid: string, message: string) => request<{ feedback: Feedback[] }>('POST', at(id, `/feedback/${fid}/reply`), { message }),
  client: (id: string, token: string) => request<ClientView>('GET', client(id), undefined, token),
  sendBrief: (id: string, token: string, brief: Omit<Brief, 'at' | 'seen'>) => request<{ brief: Brief }>('PUT', client(id, '/brief'), brief, token),
  clientGuests: (id: string, token: string) => request<{ guests: GuestView[]; rsvps: Rsvp[] }>('GET', client(id, '/guests'), undefined, token),
  addClientGuests: (id: string, token: string, rows: string[][]) => request<AddedGuests>('POST', client(id, '/guests'), { rows }, token),
  removeClientGuest: (id: string, token: string, gid: string) => request<{ guests: GuestView[] }>('DELETE', client(id, `/guests/${gid}`), undefined, token),
  /** `token`: the client's; without it, as the editor */
  report: (id: string, token = '') => (token ? request<Report>('GET', client(id, '/report'), undefined, token) : request<Report>('GET', at(id, '/report'))),
  // ----- guest list and messages
  guests: (id: string) => request<GuestsView>('GET', at(id, '/guests')),
  addGuests: (id: string, rows: string[][], link: string) => request<AddedGuests>('POST', at(id, '/guests'), { rows, link }),
  saveGuest: (id: string, gid: string, g: { name: string; phone: string; org: string }) => request<{ guests: GuestView[] }>('PUT', at(id, `/guests/${gid}`), g),
  removeGuests: (id: string, ids: string[]) => request<{ guests: GuestView[] }>('POST', at(id, '/guests/remove'), { ids }),
  sendToGuests: (id: string, body: { ids: string[]; kind: MessageKind; text?: string; manual?: boolean; again?: boolean }) => request<GuestsView & { queued: number; noPhone: number }>('POST', at(id, '/guests/send'), body),
  outreach: async (id: string) => live(await request<Outreach & { rev: number }>('GET', at(id, '/outreach'))),
  saveOutreach: (id: string, outreach: Outreach, baseRev: number, force = false) => saveLive(at(id, '/outreach'), { outreach, baseRev, force }, (r: Outreach & { rev: number }) => live<Outreach>(r)),
  // ----- guests
  changeAnswer: (slug: string, token: string, body: { attending: boolean; day: string; count: number }) =>
    request<{ attending: boolean; ticket: string }>('POST', `invitations/${encodeURIComponent(slug)}/rsvp/mine`, body, token),
  survey: (slug: string, token: string, body: { rating: number; comment: string; name: string; rid: string }) => request<{ ok: boolean }>('POST', `invitations/${encodeURIComponent(slug)}/survey`, body, token),
  slugAvailable: (slug: string, ownId?: string) =>
    request<{ available: boolean; valid: boolean }>('GET', `slug/${encodeURIComponent(slug)}${ownId ? `?id=${encodeURIComponent(ownId)}` : ''}`),
  /** Published invitation (guests) */
  get: (slug: string, link = '', who: { g?: string; r?: string } = {}) => {
    const q = new URLSearchParams(Object.entries({ link, g: who.g ?? '' }).filter(([, v]) => v)).toString();
    return request<{ config: InvitationConfig; ended?: boolean; link: PublicLinkInfo | null; tracking: PublicTracking; me: Me | null }>('GET', `invitations/${encodeURIComponent(slug)}${q ? `?${q}` : ''}`, undefined, who.r);
  },
  /** Draft preview for the client (read-only token) */
  preview: (id: string, token: string) => request<{ config: InvitationConfig; published: boolean; updatedAt: string; revision: number; approved: boolean; feedback: Feedback[]; changes: Change[]; changesSince: string }>('GET', `preview/${encodeURIComponent(id)}`, undefined, token),
  sendFeedback: (id: string, token: string, body: { name: string; message: string; approved: boolean; revision: number; part?: string; files?: Attachment[] }) =>
    request<{ ok: boolean; outdated: boolean; approved: boolean; feedback: Feedback[] }>('POST', `preview/${encodeURIComponent(id)}/feedback`, body, token),
  replyAsClient: (id: string, token: string, fid: string, body: { name: string; message: string; files?: Attachment[] }) =>
    request<{ feedback: Feedback[] }>('POST', `preview/${encodeURIComponent(id)}/feedback/${fid}/reply`, body, token),
  rsvp: (slug: string, body: { name: string; phone: string; org: string; day: string; count: number; guest: string; lang: Lang; rid?: string; link?: string; via?: string; utm?: string; g?: string; attending?: boolean }) =>
    request<{ ok: boolean; ticket: string; key: string }>('POST', `invitations/${encodeURIComponent(slug)}/rsvp`, body),
  ticket: (slug: string, code: string) => request<TicketInfo>('GET', `invitations/${encodeURIComponent(slug)}/ticket/${encodeURIComponent(code)}`),
  checkinList: (id: string, k: string) =>
    request<{ company: string; event: string; startDate: string; endDate: string; timezone: string; theme?: { primary: string; accent: string }; guests: CheckinGuest[] }>('GET', `checkin/${encodeURIComponent(id)}`, undefined, k),
  checkinScan: (id: string, k: string, body: { ticket?: string; rsvpId?: string; staff: string }) =>
    request<{ status: ScanStatus; guest: CheckinGuest | null }>('POST', `checkin/${encodeURIComponent(id)}/scan`, body, k),
  checkinUndo: (id: string, k: string, rsvpId: string) => request<{ guest: CheckinGuest | null }>('POST', `checkin/${encodeURIComponent(id)}/undo`, { rsvpId }, k),
  checkinWalkin: (id: string, k: string, body: { name: string; phone: string; org: string; count: number; staff: string }) =>
    request<{ guest: CheckinGuest }>('POST', `checkin/${encodeURIComponent(id)}/walkin`, body, k),
  checkinSettings: async (id: string) => live(await request<CheckinSettings & { rev: number }>('GET', `records/${encodeURIComponent(id)}/checkin`)),
  saveCheckinSettings: (id: string, checkin: CheckinSettings, baseRev: number, opts: { force?: boolean; renewToken?: boolean } = {}) =>
    saveLive(`records/${encodeURIComponent(id)}/checkin`, { checkin, baseRev, ...opts }, (r: CheckinSettings & { rev: number }) => live<CheckinSettings>(r)),
  list: () => request<RecordSummary[]>('GET', 'records'),
  getRecord: (id: string) => request<RecordView>('GET', `records/${encodeURIComponent(id)}`),
  createRecord: (config: InvitationConfig, stage = '') => request<RecordView & { editToken: string; slugConflict: boolean }>('POST', 'records', { config, stage }),
  saveRecord: (id: string, config: InvitationConfig, baseRevision?: number, force = false) =>
    request<RecordView & { slugConflict: boolean }>('PUT', `records/${encodeURIComponent(id)}`, { config, baseRevision, force }),
  publish: (id: string, config: InvitationConfig, baseRevision?: number, skipApproval = false) => request<RecordView>('POST', `records/${encodeURIComponent(id)}/publish`, { config, baseRevision, skipApproval }),
  history: (id: string) => request<HistoryEntry[]>('GET', `records/${encodeURIComponent(id)}/history`),
  restore: (id: string, source: { id: string } | { source: 'published' }) => request<RecordView>('POST', `records/${encodeURIComponent(id)}/restore`, source),
  /** Keep an edit that is about to be discarded in the history */
  snapshot: (id: string, config: InvitationConfig, baseRevision?: number) => request<{ ok: boolean }>('POST', `records/${encodeURIComponent(id)}/snapshot`, { config, baseRevision }),
  duplicate: (id: string, mode: CopyMode) => request<RecordView & { editToken: string }>('POST', `records/${encodeURIComponent(id)}/duplicate`, { mode }),
  resolveFeedback: (id: string, fid: string, resolved: boolean) => request<{ feedback: Feedback[] }>('POST', `records/${encodeURIComponent(id)}/feedback/${fid}`, { resolved }),
  rsvps: (id: string) => request<Rsvp[]>('GET', `records/${encodeURIComponent(id)}/rsvps`),
  deleteRsvp: (id: string, rid: string) => request<{ ok: boolean }>('DELETE', `records/${encodeURIComponent(id)}/rsvps/${rid}`),
  stats: (id: string) => request<Stats>('GET', `records/${encodeURIComponent(id)}/stats`),
  tracking: async (id: string) => live(await request<Tracking & { rev: number }>('GET', `records/${encodeURIComponent(id)}/tracking`)),
  saveTracking: (id: string, tracking: Tracking, baseRev: number, force = false) =>
    saveLive(`records/${encodeURIComponent(id)}/tracking`, { tracking, baseRev, force }, (r: Tracking & { rev: number }) => live<Tracking>(r)),
  settings: () => request<SettingsView>('GET', 'settings'),
  health: () => request<Health>('GET', 'health'),
  /** `clear`: stored secrets to delete (an empty field alone means "keep the stored value") */
  saveSettings: (sms: SmsSettings, clear: SecretField[] = []) => request<SettingsView>('PUT', 'settings', { sms: { ...sms, clear } }),
  saveStudio: (studio: StudioSettings) => request<SettingsView>('PUT', 'settings', { studio }),
  testSms: (to: string, message: string) => request<{ ok: boolean; status: number; detail: string }>('POST', 'settings/test-sms', { to, message }),
  notify: (id: string) => request<{ notify: NotifySettings; rev: number; smsReady: boolean; numberFormat: 'local' | 'intl'; log: NotifyLogEntry[] }>('GET', `records/${encodeURIComponent(id)}/notify`),
  saveNotify: (id: string, notify: NotifySettings, baseRev: number, force = false) =>
    saveLive(`records/${encodeURIComponent(id)}/notify`, { notify, baseRev, force }, (r: { notify: NotifySettings; rev: number }): Live<NotifySettings> => ({ value: r.notify, rev: r.rev })),
  testNotify: (id: string) => request<{ log: NotifyLogEntry[] }>('POST', `records/${encodeURIComponent(id)}/notify/test`),
  repReport: (id: string, repId: string, token: string) => request<RepReport>('GET', `rep-report/${encodeURIComponent(id)}?rep=${encodeURIComponent(repId)}`, undefined, token),
  unpublish: (id: string) => request<RecordView>('POST', `records/${encodeURIComponent(id)}/unpublish`),
  /** Move to the trash (the admin can restore it for a while) */
  remove: (id: string) => request<{ ok: boolean; restorableDays: number }>('DELETE', `records/${encodeURIComponent(id)}`),
  trash: () => request<TrashItem[]>('GET', 'trash'),
  restoreTrash: (key: string) => request<{ ok: boolean; slugLost: boolean }>('POST', `trash/${encodeURIComponent(key)}/restore`),
  purgeTrash: (key: string) => request<{ ok: boolean }>('DELETE', `trash/${encodeURIComponent(key)}`),
  /** Admin only: issue a new edit link (the old one stops working). */
  resetToken: (id: string) => request<{ editToken: string }>('POST', `records/${encodeURIComponent(id)}/token`),
};

// ------------------------------------------------------------------ uploads

let metaCache: Promise<ServerMeta> | null = null;
export const serverMeta = () =>
  (metaCache ??= api.meta().catch(() => {
    metaCache = null; // ask again next time instead of remembering a network error
    return { adminRequired: false, videoProcessing: false } as ServerMeta;
  }));

export interface UploadResult {
  url: string;
  /** Poster frame for videos (generated by the server or captured in the browser) */
  poster?: string;
  /** Non-blocking notice to show the user */
  note?: string;
}

const mb = (bytes: number) => bytes / 1024 / 1024;
const faNum = (n: number) => n.toLocaleString('fa-IR', { maximumFractionDigits: 1 });

function rawUpload(file: Blob, name: string, kind: UploadKind, onProgress?: (pct: number) => void): Promise<{ url: string; poster?: string; transcoded?: boolean }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(`uploads?kind=${kind}&name=${encodeURIComponent(name)}`));
    Object.entries(authHeaders()).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: any = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.url) resolve(data);
      else reject(new Error(data.error || (xhr.status === 413 ? 'حجم فایل بیش از حد مجاز است' : `خطا در بارگذاری (${xhr.status})`)));
    };
    xhr.onerror = () => reject(new Error('ارتباط با سرور برقرار نشد'));
    xhr.send(file);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise(res => canvas.toBlob(res, type, quality));
}

/**
 * Bounding box of the real content: ignores transparent margins, or margins of the same
 * colour as all four corners (white/coloured padding around a logo). null = nothing to trim.
 */
function contentBox(ctx: CanvasRenderingContext2D, w: number, h: number): { x: number; y: number; w: number; h: number } | null {
  const { data } = ctx.getImageData(0, 0, w, h);
  const px = (x: number, y: number) => (y * w + x) * 4;
  const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
  const transparent = corners.every(i => data[i + 3] < 16);
  const ref = corners[0];
  const near = (i: number, j: number) => Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]) < 36;
  const uniform = !transparent && corners.every(i => near(i, ref) && data[i + 3] > 240);
  if (!transparent && !uniform) return null;
  const isBg = (i: number) => (transparent ? data[i + 3] < 16 : data[i + 3] > 240 && near(i, ref));
  let top = 0, bottom = h - 1, left = 0, right = w - 1;
  const rowBg = (y: number) => { for (let x = 0; x < w; x++) if (!isBg(px(x, y))) return false; return true; };
  const colBg = (x: number) => { for (let y = top; y <= bottom; y++) if (!isBg(px(x, y))) return false; return true; };
  while (top < bottom && rowBg(top)) top++;
  while (bottom > top && rowBg(bottom)) bottom--;
  while (left < right && colBg(left)) left++;
  while (right > left && colBg(right)) right--;
  const bw = right - left + 1, bh = bottom - top + 1;
  if (bw < 4 || bh < 4 || (bw > w * 0.97 && bh > h * 0.97)) return null; // empty image or nothing worth trimming
  const pad = Math.round(Math.max(bw, bh) * 0.03);
  const x = Math.max(0, left - pad), y = Math.max(0, top - pad);
  return { x, y, w: Math.min(w, right + pad + 1) - x, h: Math.min(h, bottom + pad + 1) - y };
}

/**
 * Resize/re-encode raster images in the browser: keeps uploads small for guests, converts
 * iPhone HEIC photos (where the browser can decode them) to WebP, and optionally trims empty
 * margins around logos so they don't look tiny on the invitation.
 */
async function prepareImage(file: File, maxDim: number, trim = false): Promise<{ blob: Blob; name: string; trimmed: boolean }> {
  const ext = extOf(file.name);
  const isHeic = ext === 'heic' || ext === 'heif' || /heic|heif/.test(file.type);
  if (ext === 'svg' || ext === 'gif') return { blob: file, name: file.name, trimmed: false };

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    if (isHeic) throw new Error('این مرورگر فایل HEIC آیفون را پشتیبانی نمی‌کند؛ لطفاً تصویر را با فرمت JPG یا PNG ذخیره کنید.');
    throw new Error('فایل تصویر قابل خواندن نیست.');
  }
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  if (!trim && !isHeic && scale === 1 && file.size < 400 * 1024) {
    bitmap.close();
    return { blob: file, name: file.name, trimmed: false };
  }
  let canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: trim })!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let trimmed = false;
  if (trim) {
    const box = contentBox(ctx, canvas.width, canvas.height);
    if (box) {
      const cropped = document.createElement('canvas');
      cropped.width = box.w;
      cropped.height = box.h;
      cropped.getContext('2d')!.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      canvas = cropped;
      trimmed = true;
    }
  }
  const webp = await canvasToBlob(canvas, 'image/webp', 0.9);
  if (webp && webp.type === 'image/webp') return { blob: webp, name: 'image.webp', trimmed };
  const png = await canvasToBlob(canvas, 'image/png', 1);
  if (!png) throw new Error('پردازش تصویر ناموفق بود.');
  return { blob: png, name: 'image.png', trimmed };
}

/** Grab a frame of a video in the browser to use as its poster (null if the browser can't decode it). */
function captureVideoFrame(file: File): Promise<Blob | null> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    const done = (b: Blob | null) => {
      URL.revokeObjectURL(url);
      resolve(b);
    };
    const timer = window.setTimeout(() => done(null), 8000);
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.onloadeddata = () => (v.currentTime = Math.min(1, (v.duration || 2) / 2));
    v.onseeked = async () => {
      window.clearTimeout(timer);
      const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
      done(await canvasToBlob(c, 'image/jpeg', 0.8));
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    v.src = url;
  });
}

export type UploadPhase = 'preparing' | 'uploading' | 'processing';

/** Validate, pre-process and upload a file. */
export async function uploadFile(
  file: File,
  kind: UploadKind,
  opts: { onProgress?: (pct: number) => void; onPhase?: (p: UploadPhase) => void; maxImageDim?: number; trim?: boolean } = {},
): Promise<UploadResult> {
  const rule = UPLOAD_RULES[kind];
  const ext = extOf(file.name);
  const meta = await serverMeta();

  if (kind === 'image') {
    if (![...rule.exts, 'heic', 'heif'].includes(ext)) throw new Error(`فرمت تصویر مجاز نیست (${rule.exts.join('، ')}).`);
    if (mb(file.size) > 25) throw new Error('حجم تصویر بیش از ۲۵ مگابایت است.');
    opts.onPhase?.('preparing');
    const { blob, name, trimmed } = await prepareImage(file, opts.maxImageDim ?? 1600, opts.trim);
    if (mb(blob.size) > rule.maxMb) throw new Error(`حجم تصویر بعد از فشرده‌سازی هم بیش از ${faNum(rule.maxMb)} مگابایت است.`);
    opts.onPhase?.('uploading');
    const r = await rawUpload(blob, name, kind, opts.onProgress);
    return { url: r.url, note: trimmed ? 'حاشیه‌های خالی اطراف تصویر به‌طور خودکار حذف شد.' : undefined };
  }

  if (!rule.exts.includes(ext)) throw new Error(`فرمت فایل مجاز نیست. فرمت‌های مجاز: ${rule.exts.join('، ')}`);
  if (mb(file.size) > rule.maxMb) throw new Error(`حجم فایل ${faNum(mb(file.size))} مگابایت است؛ حداکثر ${faNum(rule.maxMb)} مگابایت مجاز است.`);
  if (kind === 'video' && NEEDS_TRANSCODE.includes(ext) && !meta.videoProcessing) {
    throw new Error('فایل MOV روی همه گوشی‌ها پخش نمی‌شود و سرور امکان تبدیل آن را ندارد؛ لطفاً ویدئو را با فرمت MP4 (H.264) خروجی بگیرید.');
  }

  let posterBlob: Blob | null = null;
  if (kind === 'video') {
    opts.onPhase?.('preparing');
    posterBlob = await captureVideoFrame(file);
  }
  opts.onPhase?.('uploading');
  const res = await rawUpload(file, file.name, kind, pct => {
    opts.onProgress?.(pct);
    if (pct === 100 && kind === 'video' && meta.videoProcessing) opts.onPhase?.('processing');
  });

  const result: UploadResult = { url: res.url };
  if (kind === 'video') {
    result.poster = res.poster;
    if (!result.poster && posterBlob) result.poster = (await rawUpload(posterBlob, 'poster.jpg', 'image').catch(() => null))?.url;
    const notes: string[] = [];
    if (!res.transcoded && ext === 'webm') notes.push('فرمت WebM روی برخی آیفون‌ها پخش نمی‌شود؛ MP4 پیشنهاد می‌شود.');
    if (!res.transcoded && mb(file.size) > VIDEO_WARN_MB) notes.push(`حجم ویدئو (${faNum(mb(file.size))} مگابایت) برای مهمانانی که با اینترنت موبایل وارد می‌شوند زیاد است؛ ویدئوی کوتاه‌تر یا فشرده‌تر پیشنهاد می‌شود.`);
    if (res.transcoded) notes.push('ویدئو برای پخش روی همه گوشی‌ها بهینه شد.');
    if (notes.length) result.note = notes.join(' ');
  }
  return result;
}

// ---------- invitations created from this browser ----------

export interface MyInvitation {
  id: string;
  editToken: string;
  slug: string;
  company: string;
  event: string;
  createdAt: string;
}

export function getMyInvitations(): MyInvitation[] {
  const list = local.json<MyInvitation[]>(MINE_KEY);
  // Entries from the earlier format (keyed by slug, no id) can't be used with the new API.
  return Array.isArray(list) ? list.filter(i => i && i.id && i.editToken) : [];
}

export function saveMyInvitation(item: MyInvitation) {
  const list = getMyInvitations().filter(i => i.id !== item.id);
  local.set(MINE_KEY, JSON.stringify([item, ...list]));
}

export function updateMyInvitation(id: string, patch: Partial<MyInvitation>) {
  const list = getMyInvitations();
  const i = list.find(x => x.id === id);
  if (!i) return;
  Object.assign(i, patch);
  local.set(MINE_KEY, JSON.stringify(list));
}

export function forgetMyInvitation(id: string) {
  local.set(MINE_KEY, JSON.stringify(getMyInvitations().filter(i => i.id !== id)));
}

/** Fire-and-forget visit statistics (guests only; never blocks the page). */
export function trackEvent(slug: string, type: string, dims: { link?: string; utm?: string; g?: string } = {}) {
  try {
    const url = apiUrl(`invitations/${encodeURIComponent(slug)}/event`);
    const body = JSON.stringify({ type, ...dims });
    if (navigator.sendBeacon?.(url, new Blob([body], { type: 'application/json' }))) return;
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {
    /* ignore */
  }
}
