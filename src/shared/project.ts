// The studio side of an invitation: members, who is responsible, where the work stands,
// what the client sent, and the reusable studio templates.

import { isRealDate } from './text';
import { sanitizeInvitation, toPlaceholders, type InvitationConfig } from './invitation';

// ---------- members

export type Role = 'admin' | 'designer';
export const ROLES: Record<Role, { label: string; hint: string }> = {
  admin: { label: 'مدیر', hint: 'همه کارها، به‌اضافه تنظیمات پیامک و اعضا' },
  designer: { label: 'طراح', hint: 'ساخت، ویرایش و انتشار؛ فقط دعوتنامه‌های خودش را حذف می‌کند' },
};

export interface Member {
  id: string;
  name: string;
  username: string;
  role: Role;
  mobile: string;
  active: boolean;
  createdAt: string;
}
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,30}$/;
export const PASSWORD_MIN = 8;

// ---------- progress

export const STAGES = [
  { id: 'brief', label: 'منتظر اطلاعات', cls: 'bg-slate-500/20 text-slate-600' },
  { id: 'design', label: 'در حال طراحی', cls: 'bg-sky-500/20 text-sky-700' },
  { id: 'client', label: 'منتظر نظر کارفرما', cls: 'bg-violet-500/20 text-violet-700' },
  { id: 'changes', label: 'اصلاحات کارفرما', cls: 'bg-amber-500/20 text-amber-700' },
  { id: 'approved', label: 'تأییدشده', cls: 'bg-emerald-500/20 text-emerald-700' },
  { id: 'done', label: 'تحویل‌شده', cls: 'bg-slate-500/20 text-slate-600' },
] as const;
export type StageId = (typeof STAGES)[number]['id'];
export const stageOf = (id: string) => STAGES.find(s => s.id === id) ?? STAGES[1];

export interface Manage {
  /** Member responsible ('' = nobody yet) */
  ownerId: string;
  /** Delivery date, YYYY-MM-DD */
  due: string;
  stage: StageId;
  /** Internal note, never shown to the client */
  note: string;
  /** Publishing needs the client's approval of exactly this version */
  requireApproval: boolean;
  /** What the client may do in their own page */
  client: { guests: boolean; report: boolean };
}
export const DEFAULT_MANAGE: Manage = { ownerId: '', due: '', stage: 'design', note: '', requireApproval: false, client: { guests: true, report: true } };

export function sanitizeManage(i: any): Manage {
  return {
    ownerId: typeof i?.ownerId === 'string' && /^[a-z0-9]{0,24}$/.test(i.ownerId) ? i.ownerId : '',
    due: isRealDate(i?.due) ? i.due : '',
    stage: STAGES.some(s => s.id === i?.stage) ? i.stage : DEFAULT_MANAGE.stage,
    note: typeof i?.note === 'string' ? i.note.slice(0, 2000) : '',
    requireApproval: i?.requireApproval === true,
    client: { guests: i?.client?.guests !== false, report: i?.client?.report !== false },
  };
}

export interface Activity {
  at: string;
  /** Name of the person; '' = someone with the edit link */
  by: string;
  what: string;
}

// ---------- client feedback

export interface Attachment {
  url: string;
  name: string;
}
export interface Reply {
  id: string;
  at: string;
  from: 'studio' | 'client';
  name: string;
  message: string;
  files: Attachment[];
}
export interface Feedback {
  id: string;
  at: string;
  name: string;
  message: string;
  approved: boolean;
  /** Draft revision the client was looking at */
  revision: number;
  resolved: boolean;
  /** Part of the page it is about (see parts.ts) */
  part?: string;
  files?: Attachment[];
  replies?: Reply[];
}

// ---------- information the client sends before the design starts

export const BRIEF_FIELDS = [
  { key: 'company', label: 'نام شرکت', path: ['company', 'name'], max: 120 },
  { key: 'tagline', label: 'شعار شرکت', path: ['company', 'tagline'], max: 120 },
  { key: 'event', label: 'نام نمایشگاه', path: ['event', 'title'], max: 120 },
  { key: 'location', label: 'محل برگزاری', path: ['event', 'location'], max: 120 },
  { key: 'booth', label: 'شماره سالن و غرفه', path: ['event', 'booth'], max: 120 },
  { key: 'phone', label: 'تلفن', path: ['contact', 'phone'], max: 40, ltr: true },
  { key: 'whatsapp', label: 'واتس‌اپ', path: ['contact', 'whatsapp'], max: 40, ltr: true },
  { key: 'email', label: 'ایمیل', path: ['contact', 'email'], max: 120, ltr: true },
  { key: 'website', label: 'وب‌سایت', path: ['contact', 'website'], max: 300, ltr: true },
  { key: 'instagram', label: 'اینستاگرام', path: ['contact', 'instagram'], max: 120, ltr: true },
  { key: 'telegram', label: 'تلگرام', path: ['contact', 'telegram'], max: 120, ltr: true },
  { key: 'startDate', label: 'روز شروع', path: ['event', 'startDate'], max: 10, date: true },
  { key: 'endDate', label: 'روز پایان', path: ['event', 'endDate'], max: 10, date: true },
  { key: 'logo', label: 'لوگوی اصلی (افقی)', path: ['company', 'logo'], max: 200, image: true },
  { key: 'icon', label: 'نشان مربعی', path: ['company', 'icon'], max: 200, image: true },
  { key: 'letter', label: 'متن دعوتنامه', path: ['texts', 'letter'], max: 3000, long: true },
] as const satisfies readonly { key: string; label: string; path: readonly [keyof InvitationConfig, string]; max: number; ltr?: boolean; date?: boolean; image?: boolean; long?: boolean }[];
export type BriefKey = (typeof BRIEF_FIELDS)[number]['key'];

export interface Brief {
  /** '' = not sent yet */
  at: string;
  name: string;
  values: Partial<Record<BriefKey, string>>;
  /** Anything else: wishes, colours, references */
  note: string;
  files: Attachment[];
  /** The studio has dealt with it */
  seen: boolean;
}
export const EMPTY_BRIEF: Brief = { at: '', name: '', values: {}, note: '', files: [], seen: true };

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export function sanitizeFiles(v: unknown, max = 10): Attachment[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(f => typeof f?.url === 'string' && /^uploads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.url))
    .slice(0, max)
    .map(f => ({ url: f.url, name: text(f.name, 120) || f.url.slice(8) }));
}
export function sanitizeBrief(i: any): Brief {
  // The invitation's own rules decide what is a usable value for each field.
  const checked = sanitizeInvitation(BRIEF_FIELDS.reduce<any>((o, f) => ({ ...o, [f.path[0]]: { ...o[f.path[0]], [f.path[1]]: i?.values?.[f.key] } }), {}));
  const values: Brief['values'] = {};
  for (const f of BRIEF_FIELDS) {
    const v = text((checked[f.path[0]] as any)[f.path[1]], f.max);
    if (v && typeof i?.values?.[f.key] === 'string') values[f.key] = v;
  }
  return { at: text(i?.at, 40), name: text(i?.name, 120), values, note: text(i?.note, 3000), files: sanitizeFiles(i?.files, 20), seen: i?.seen !== false };
}

// ---------- studio templates

export interface StudioTemplate {
  id: string;
  name: string;
  by: string;
  at: string;
  /** Design, media and texts only: nothing about a particular company or event */
  config: InvitationConfig;
}

export function templateFrom(src: InvitationConfig): InvitationConfig {
  const names = (t: string) => toPlaceholders(t, src.company.name, src.event.title);
  const enNames = (t: string) => toPlaceholders(t, src.en.companyName, src.en.title);
  const hidden = { ...src.hidden };
  return sanitizeInvitation({
    layout: src.layout,
    theme: src.theme,
    media: src.media,
    rsvp: src.rsvp,
    footer: src.footer,
    after: { ...src.after, message: names(src.after.message), catalogFile: '', catalogUrl: '' },
    texts: { ...src.texts, letter: names(src.texts.letter), shareText: names(src.texts.shareText) },
    event: { badge: src.event.badge, welcomeText: names(src.event.welcomeText), timezone: src.event.timezone },
    en: {
      enabled: src.en.enabled,
      badge: src.en.badge,
      welcomeText: enNames(src.en.welcomeText),
      letter: enNames(src.en.letter),
      shareText: enNames(src.en.shareText),
      enterButton: src.en.enterButton,
      detailsButton: src.en.detailsButton,
      mapButton: src.en.mapButton,
      shareButton: src.en.shareButton,
      guestGreeting: src.en.guestGreeting,
    },
    hidden,
  });
}

/** Put a template's design into an invitation. Texts already written there are kept unless `texts` is set. */
export function applyTemplate(c: InvitationConfig, t: InvitationConfig, texts: boolean): InvitationConfig {
  const pick = (mine: string, theirs: string) => (theirs && (texts || !mine.trim()) ? theirs : mine);
  return {
    ...c,
    layout: t.layout,
    theme: { ...t.theme },
    media: { ...t.media },
    event: { ...c.event, badge: pick(c.event.badge, t.event.badge), welcomeText: pick(c.event.welcomeText, t.event.welcomeText) },
    texts: { ...(texts ? t.texts : c.texts), letter: pick(c.texts.letter, t.texts.letter), shareText: pick(c.texts.shareText, t.texts.shareText) },
    hidden: { ...c.hidden, video: t.hidden.video, music: t.hidden.music },
  };
}
