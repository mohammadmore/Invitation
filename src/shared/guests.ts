// The guest list: people the company invites by name, what was sent to them and what they answered;
// plus the messages that go out on their own (reminder, thank-you).

import { phoneKey, searchKey, toLatinDigits } from './text';

export type MessageKind = 'invite' | 'reminder' | 'thanks';
export const MESSAGE_LABEL: Record<MessageKind, string> = { invite: 'دعوت', reminder: 'یادآوری', thanks: 'تشکر' };

export interface Sent {
  at: string;
  status: 'pending' | 'sent' | 'failed' | 'manual';
  detail: string;
}

export interface Guest {
  id: string;
  /** Personal link: …/<slug>?g=<code> */
  code: string;
  name: string;
  phone: string;
  org: string;
  /** Tracked link (sales rep / channel) their personal link goes through */
  link: string;
  addedAt: string;
  addedBy: string;
  opens: number;
  firstOpenAt: string;
  lastOpenAt: string;
  sent: Partial<Record<MessageKind, Sent>>;
}
export type Answer = '' | 'yes' | 'no' | 'visited';
/** As shown in lists: with the answer taken from the confirmations */
export interface GuestView extends Guest {
  answer: Answer;
}

export const MAX_GUESTS = 3000;
export const GUEST_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

export const guestState = (g: GuestView): { id: string; label: string; cls: string } =>
  g.answer === 'visited' ? { id: 'visited', label: 'به غرفه آمد', cls: 'bg-emerald-600 text-white' }
  : g.answer === 'yes' ? { id: 'yes', label: 'می‌آید', cls: 'bg-emerald-100 text-emerald-800' }
  : g.answer === 'no' ? { id: 'no', label: 'نمی‌آید', cls: 'bg-rose-100 text-rose-800' }
  : g.opens ? { id: 'opened', label: 'دیده، بی‌پاسخ', cls: 'bg-amber-100 text-amber-800' }
  : g.sent.invite?.status === 'failed' ? { id: 'failed', label: 'ارسال نشد', cls: 'bg-rose-100 text-rose-800' }
  : g.sent.invite ? { id: 'sent', label: 'ارسال‌شده، ندیده', cls: 'bg-sky-100 text-sky-800' }
  : { id: 'new', label: 'ارسال نشده', cls: 'bg-slate-200 text-slate-700' };

export interface GuestInput {
  name: string;
  phone: string;
  org: string;
}

const PHONE_CELL = /^[+\d\s()\-.]{7,}$/;
const HEADER = /^(?:ردیف|نام|نام ?و ?نام ?خانوادگی|name|full ?name|شماره|موبایل|تلفن|تلفن همراه|phone|mobile|شرکت|سازمان|company)$/i;

/** Rows from a pasted list or a spreadsheet: finds the phone number by its look, whatever the column order. */
export function guestsFromRows(rows: string[][]): GuestInput[] {
  const out: GuestInput[] = [];
  for (const row of rows) {
    const cells = row.map(c => String(c ?? '').replace(/[\u0000-\u001f]/g, ' ').trim()).filter(Boolean);
    if (!cells.length || cells.some(c => HEADER.test(c))) continue;
    const at = cells.findIndex(c => PHONE_CELL.test(toLatinDigits(c)) && phoneKey(c).length >= 7);
    const phone = at < 0 ? '' : fixPhone(cells[at]);
    // A lone small number is a row number, not a name.
    const rest = cells.filter((c, i) => i !== at && !/^\d+$/.test(toLatinDigits(c)));
    if (rest[0]) out.push({ name: rest[0].slice(0, 120), phone, org: (rest[1] ?? '').slice(0, 120) });
  }
  return out;
}
/** Spreadsheets drop the leading zero of 0912…; put it back. */
const fixPhone = (v: string) => {
  const d = toLatinDigits(v).trim();
  return /^9\d{9}$/.test(d) ? `0${d}` : d.slice(0, 40);
};

/** One guest per line; columns separated by tab, comma or semicolon. Quoted CSV cells are understood. */
export function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  const endCell = () => (row.push(cell), (cell = ''));
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell.trim()) (quoted = true), (cell = '');
    else if (/[\t,،;؛]/.test(ch)) endCell();
    else if (ch === '\n') endCell(), rows.push(row), (row = []);
    else if (ch !== '\r') cell += ch;
  }
  endCell();
  rows.push(row);
  return rows;
}

/** Same person: same phone number, or same name and company when a number is missing. */
export const guestKey = (g: GuestInput) => (phoneKey(g.phone).length > 6 ? `p:${phoneKey(g.phone)}` : `n:${searchKey(g.name)}|${searchKey(g.org)}`);

// ---------- messages

export interface Outreach {
  inviteText: string;
  reminder: { enabled: boolean; daysBefore: number; hour: number; text: string };
  thanks: { enabled: boolean; hour: number; text: string };
}
export const DEFAULT_OUTREACH: Outreach = {
  inviteText: '{guest} گرامی\nاز شما برای بازدید از غرفه {company} در {event} دعوت می‌کنیم.\nدعوتنامه شما:\n{link}',
  reminder: { enabled: false, daysBefore: 1, hour: 10, text: '{guest} گرامی\n{when} در {event} منتظر دیدار شما هستیم.\n{booth}\nتغییر یا انصراف:\n{link}' },
  thanks: { enabled: false, hour: 11, text: '{guest} گرامی\nاز حضور شما در غرفه {company} سپاسگزاریم.\nکاتالوگ و نظر شما:\n{link}' },
};
export const MESSAGE_VARS: [string, string][] = [
  ['{guest}', 'نام مهمان'],
  ['{link}', 'لینک شخصی'],
  ['{company}', 'نام شرکت'],
  ['{event}', 'نام نمایشگاه'],
  ['{when}', 'روز حضور'],
  ['{location}', 'محل'],
  ['{booth}', 'غرفه'],
];

export function sanitizeOutreach(i: any): Outreach {
  const d = DEFAULT_OUTREACH;
  const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.slice(0, 600) : fallback);
  const int = (v: unknown, min: number, max: number, fallback: number) => (Number.isFinite(Number(v)) && v !== undefined && v !== null && v !== '' ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fallback);
  return {
    inviteText: str(i?.inviteText, d.inviteText),
    reminder: { enabled: i?.reminder?.enabled === true, daysBefore: int(i?.reminder?.daysBefore, 0, 14, d.reminder.daysBefore), hour: int(i?.reminder?.hour, 8, 21, d.reminder.hour), text: str(i?.reminder?.text, d.reminder.text) },
    thanks: { enabled: i?.thanks?.enabled === true, hour: int(i?.thanks?.hour, 8, 21, d.thanks.hour), text: str(i?.thanks?.text, d.thanks.text) },
  };
}

export interface SurveyAnswer {
  id: string;
  at: string;
  rating: number;
  comment: string;
  name: string;
  /** Guest or confirmation it came from (one answer each) */
  from: string;
}
