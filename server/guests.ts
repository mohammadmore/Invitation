// The guest list, messages to guests (invitation, reminder, thank-you), a guest's own answer
// and the survey after the event.

import express from 'express';
import crypto from 'node:crypto';
import { eventEnded, zonedToUtc } from '../src/shared/calendar';
import { GUEST_CODE_RE, guestsFromRows, MESSAGE_LABEL, parseRows, sanitizeOutreach, type MessageKind, type SurveyAnswer } from '../src/shared/guests';
import { TICKET_RE } from '../src/shared/checkin';
import { formatMobile, renderTemplate } from '../src/shared/notify';
import { isShown, type InvitationConfig } from '../src/shared/invitation';
import { isRealDate, phoneKey, smsSafeName } from '../src/shared/text';
import { mapLimit, readJson, writeJson } from './store';
import { withAnswers } from './guestList';
import { BULK } from './smsQueue';
import type { Context } from './index';
import { attending, type LiveRecord, type Rsvp } from './types';

const SEND_MAX = 1000;
const HOUR = 3_600_000;
/** A reminder that is this late (app was asleep, or switched on afterwards) isn't sent any more. */
const REMINDER_LATE_MAX = 12 * HOUR;
const THANKS_LATE_MAX = 72 * HOUR;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayText = (day: string) => (day ? new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${day}T12:00:00Z`)) : '');
const hourIn = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date())) % 24;

export function guestRoutes(c: Context) {
  const { api, limit, clean, guestLists } = c;
  const small = express.json({ limit: '16kb' });

  // ---------- a guest's own answer

  /** Confirmation a guest may see and change: by its secret, its ticket or their personal link. */
  async function ownRsvp(rec: LiveRecord, token: string): Promise<{ rsvp?: Rsvp; guestId?: string; name?: string }> {
    if (!token) return {};
    const list = await c.readRsvps(rec.id);
    const code = token.toUpperCase();
    const invited = GUEST_CODE_RE.test(code) ? await guestLists.byCode(rec.id, code) : undefined;
    const rsvp = list.find(r => !r.walkIn && ((r.key && c.safeEqual(r.key, token)) || (TICKET_RE.test(code) && r.ticket === code) || (invited && r.guestId === invited.id)));
    return { rsvp, guestId: invited?.id ?? rsvp?.guestId, name: rsvp?.name ?? invited?.name };
  }

  async function whoIs(rec: LiveRecord, code: string, key: string) {
    for (const token of [code, key]) {
      if (typeof token !== 'string' || token.length > 64) continue;
      const { rsvp: r, name } = await ownRsvp(rec, token);
      if (!name) continue;
      return { name, token, answer: r ? { attending: attending(r), day: r.day, count: r.count, ticket: attending(r) ? (r.ticket ?? '') : '', visited: !!r.checkedInAt } : null };
    }
    return null;
  }

  /** The guest changes the day or number of people, cancels, or comes after all. */
  api.post('/invitations/:slug/rsvp/mine', limit('rsvp-mine', 30, 60_000), small, async (req, res) => {
    const rec = await c.publishedRecord(req.params.slug.toLowerCase());
    const config = rec?.published;
    if (!rec || !config) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
    if (eventEnded(config)) return res.status(410).json({ error: 'این نمایشگاه به پایان رسیده است.', code: 'ended' });
    const { rsvp } = await ownRsvp(rec, c.accessToken(req).slice(0, 64));
    if (!rsvp) return res.status(404).json({ error: 'پاسخ شما پیدا نشد.', code: 'closed' });
    const day = clean(req.body?.day, 20);
    const { startDate, endDate } = config.event;
    if (day && (!isRealDate(day) || (startDate && (day < startDate || day > (endDate || startDate))))) return res.status(400).json({ error: 'روز انتخاب‌شده در بازه نمایشگاه نیست.', code: 'day' });
    const out = await c.updateRsvps(rec.id, list => {
      const r = list.find(x => x.id === rsvp.id);
      if (!r) return null;
      if (r.checkedInAt) return 'visited' as const;
      const before = { ...r };
      if (req.body?.attending === false) r.status = 'no';
      else {
        delete r.status;
        r.day = day;
        r.count = Math.min(20, Math.max(1, Math.round(Number(req.body?.count) || 1)));
        if (rec.checkin.enabled) r.ticket ||= c.newTicketCode(new Set(list.map(x => x.ticket ?? '')));
        // Another day: remind them again before that one.
        if (r.day !== before.day) delete r.remindedAt;
      }
      r.changedAt = new Date().toISOString();
      return { before, after: { ...r } };
    });
    if (!out) return res.status(404).json({ error: 'پاسخ شما پیدا نشد.', code: 'closed' });
    if (out === 'visited') return res.status(409).json({ error: 'حضور شما در غرفه ثبت شده است.', code: 'visited' });
    c.countAnswer(rec.id, out.before, out.after);
    const coming = attending(out.after);
    if (coming !== attending(out.before)) tellCompany(rec, config, out.after, coming).catch(console.error);
    res.json({ ok: true, attending: coming, ticket: coming ? (out.after.ticket ?? '') : '' });
  });

  /** The people who heard about the confirmation also hear about the change. */
  async function tellCompany(rec: LiveRecord, config: InvitationConfig, r: Rsvp, coming: boolean) {
    const n = rec.notify;
    if (!n.enabled) return;
    const fmt = (await c.getSettings()).numberFormat;
    const rep = r.repId ? rec.tracking.reps.find(x => x.id === r.repId) : undefined;
    const to = new Set(n.extraNumbers.split(/[\s,،;]+/).map(x => formatMobile(x, fmt)).filter(Boolean));
    const mobile = n.toRep && rep && (formatMobile(rep.phone, fmt) || formatMobile(rep.whatsapp, fmt));
    if (mobile) to.add(mobile);
    if (!to.size) return;
    const message = `${coming ? 'حضور دوباره' : 'انصراف از حضور'} — ${config.event.title}\n${r.name}${r.org ? ` — ${r.org}` : ''}\nتلفن: ${r.phone || '—'}${r.day ? `\nروز: ${dayText(r.day)}` : ''}`;
    await c.smsQueue.queue({ recordId: rec.id, logId: `change-${r.id}-${Date.now().toString(36)}`, to, message });
  }

  // ---------- the list

  const view = async (rec: LiveRecord) => withAnswers(await guestLists.read(rec.id), await c.readRsvps(rec.id));
  const smsState = async () => {
    const s = await c.getSettings();
    return { smsReady: s.provider !== 'none', leftToday: Math.max(0, s.dailyLimit - (await c.smsQueue.sentToday())), baseUrl: c.baseUrl() };
  };

  api.get('/records/:id/guests', async (req, res) => {
    const rec = await c.editable(req, res);
    if (rec) res.set('Cache-Control', 'no-store').json({ guests: await view(rec), ...(await smsState()) });
  });

  api.post('/records/:id/guests', express.json({ limit: '1mb' }), async (req, res) => {
    const rec = await c.editable(req, res);
    if (!rec) return;
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.filter(Array.isArray) : parseRows(String(req.body?.text ?? ''));
    const link = rec.tracking.links.some(l => l.code === req.body?.link) ? String(req.body.link) : '';
    const out = await guestLists.add(rec.id, guestsFromRows(rows), c.byOf(req) || 'استودیو', link);
    if (!out) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
    res.json({ ...out, guests: await view(rec) });
  });

  api.put('/records/:id/guests/:gid', small, async (req, res) => {
    const rec = await c.editable(req, res);
    if (!rec) return;
    const name = clean(req.body?.name, 120);
    if (!name) return res.status(400).json({ error: 'نام مهمان خالی است.' });
    const ok = await guestLists.update(rec.id, list => {
      const g = list.find(x => x.id === req.params.gid);
      if (!g) return false;
      Object.assign(g, { name, phone: clean(req.body?.phone, 40), org: clean(req.body?.org, 120) });
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'این مهمان پیدا نشد.' });
    res.json({ guests: await view(rec) });
  });

  api.post('/records/:id/guests/remove', express.json({ limit: '256kb' }), async (req, res) => {
    const rec = await c.editable(req, res);
    if (!rec) return;
    const ids = new Set<unknown>(Array.isArray(req.body?.ids) ? req.body.ids : []);
    await guestLists.update(rec.id, list => {
      const keep = list.filter(g => !ids.has(g.id));
      if (keep.length === list.length) return false;
      list.splice(0, list.length, ...keep);
      return true;
    });
    res.json({ guests: await view(rec) });
  });

  // ---------- messages

  const linkOf = (base: string, slug: string, r: { code?: string; link?: string; key?: string; ticket?: string }) => {
    const page = `${base}/${slug}`;
    return r.code ? `${page}${r.link ? `/${r.link}` : ''}?g=${r.code}` : r.key ? `${page}?r=${r.key}` : r.ticket ? `${page}/t/${r.ticket}` : page;
  };
  const varsOf = (config: InvitationConfig, guest: string, link: string, day: string) => ({
    guest,
    link,
    company: config.company.name,
    event: config.event.title,
    when: dayText(day) || (isShown(config, 'date') ? config.event.dateLabel : ''),
    location: isShown(config, 'location') ? config.event.location : '',
    booth: isShown(config, 'booth') ? config.event.booth : '',
  });

  api.post('/records/:id/guests/send', limit('guest-send', 60, HOUR), express.json({ limit: '256kb' }), async (req, res) => {
    const rec = await c.editable(req, res);
    if (!rec) return;
    const kind: MessageKind = req.body?.kind in MESSAGE_LABEL ? req.body.kind : 'invite';
    const ids = new Set<unknown>((Array.isArray(req.body?.ids) ? req.body.ids : []).slice(0, SEND_MAX));
    const config = rec.published;
    if (!config) return res.status(400).json({ error: 'اول دعوتنامه را منتشر کنید؛ لینک‌ها قبل از انتشار کار نمی‌کنند.' });
    const at = new Date().toISOString();

    // Sent by hand (WhatsApp, Telegram, …): only noted.
    if (req.body?.manual === true) {
      await guestLists.mark(rec.id, ids as Set<string>, kind, { at, status: 'manual', detail: 'ارسال دستی' });
      return res.json({ queued: 0, noPhone: 0, guests: await view(rec), ...(await smsState()) });
    }
    const sms = await c.getSettings();
    const base = c.baseUrl(req);
    if (sms.provider === 'none') return res.status(400).json({ error: 'پنل پیامک در تنظیمات سامانه تنظیم نشده است. می‌توانید لینک‌ها را از واتس‌اپ بفرستید.' });
    if (!base) return res.status(400).json({ error: 'آدرس سایت (PUBLIC_URL) تنظیم نشده است.' });
    const text = clean(String(req.body?.text ?? '').replace(/\n/g, '\u2028'), 600).replace(/\u2028/g, '\n') || rec.outreach.inviteText;
    if (kind !== 'thanks' && !text.includes('{link}')) return res.status(400).json({ error: 'متن پیام باید {link} داشته باشد؛ بدون آن مهمان لینک خود را نمی‌گیرد.' });

    // Chosen and marked in one step, so two people pressing "send" don't text anyone twice.
    const items: { logId: string; to: string; message: string }[] = [];
    let noPhone = 0;
    const run = Date.now().toString(36);
    await guestLists.update(rec.id, list => {
      for (const g of list) {
        if (!ids.has(g.id) || g.sent[kind]?.status === 'pending') continue;
        if (g.sent[kind] && g.sent[kind].status !== 'failed' && req.body?.again !== true) continue;
        const to = formatMobile(g.phone, sms.numberFormat);
        if (!to) {
          noPhone++;
          continue;
        }
        g.sent = { ...g.sent, [kind]: { at, status: 'pending', detail: '' } };
        items.push({ logId: `${BULK}${kind}-${g.id}-${run}`, to, message: renderTemplate(text, varsOf(config, g.name, linkOf(base, config.slug, g), '')) });
      }
      return items.length > 0;
    });
    await c.smsQueue.queueBulk(rec.id, items);
    res.json({ queued: items.length, noPhone, guests: await view(rec), ...(await smsState()) });
  });

  /** Called by the SMS queue when a bulk message is finished. */
  async function onSmsResult(recordId: string, logId: string, ok: boolean, detail: string) {
    const [, kind, guestId] = logId.match(/^bulk-(invite|reminder|thanks)-([0-9a-f]{12})-/) ?? [];
    if (guestId) await guestLists.mark(recordId, new Set([guestId]), kind as MessageKind, { at: new Date().toISOString(), status: ok ? 'sent' : 'failed', detail });
  }

  api.get('/records/:id/outreach', async (req, res) => {
    const rec = await c.editable(req, res);
    if (rec) res.set('Cache-Control', 'no-store').json({ ...rec.outreach, rev: rec.liveRev.outreach });
  });
  api.put('/records/:id/outreach', small, (req, res) => c.saveLive(req, res, 'outreach', () => sanitizeOutreach(req.body?.outreach), (o, rev) => ({ ...o, rev })));

  // ---------- reminder and thank-you, sent on their own

  async function runRecord(rec: LiveRecord, now: number) {
    const config = rec.published;
    const { reminder, thanks } = rec.outreach;
    const base = c.baseUrl();
    if (!config || !base || !config.event.startDate) return;
    const tz = config.event.timezone;
    const at = (day: string, hour: number) => zonedToUtc(day, `${String(hour).padStart(2, '0')}:00`, tz);
    const { startDate, endDate, endTime } = config.event;

    const remind = (r: Rsvp) => {
      const day = r.day || startDate;
      const due = at(addDays(day, -reminder.daysBefore), reminder.hour);
      return attending(r) && !r.walkIn && !r.checkedInAt && !r.remindedAt && now >= due && now < due + REMINDER_LATE_MAX && now < zonedToUtc(day, endTime || '23:59', tz) && Date.parse(r.changedAt ?? r.at) < due;
    };
    const thank = (r: Rsvp) => {
      const due = at(addDays(endDate || startDate, 1), thanks.hour);
      return attending(r) && !r.thankedAt && now >= due && now < due + THANKS_LATE_MAX && (rec.checkin.enabled ? !!r.checkedInAt : true);
    };
    const jobs = [
      ...(reminder.enabled ? [{ kind: 'reminder' as const, field: 'remindedAt' as const, due: remind, text: reminder.text }] : []),
      ...(thanks.enabled ? [{ kind: 'thanks' as const, field: 'thankedAt' as const, due: thank, text: thanks.text }] : []),
    ];
    const fmt = (await c.getSettings()).numberFormat;
    for (const job of jobs) {
      if (!(await c.readRsvps(rec.id)).some(job.due)) continue;
      const guests = new Map((await guestLists.read(rec.id)).map(g => [g.id, g]));
      const items: { logId: string; to: string; message: string }[] = [];
      const done = new Set<string>();
      const stamp = new Date(now).toISOString();
      // Marked before anything is sent: after a crash a message may be missing, but nobody gets two.
      await c.updateRsvps(rec.id, list => {
        // Numbers were typed in by visitors: one message per number, however often it was entered.
        const reached = new Set(list.filter(r => r[job.field]).map(r => `${phoneKey(r.phone)}|${job.kind === 'reminder' ? r.day : ''}`));
        for (const r of list.filter(job.due)) {
          r[job.field] = stamp;
          const to = formatMobile(r.phone, fmt);
          const key = `${phoneKey(r.phone)}|${job.kind === 'reminder' ? r.day : ''}`;
          if (!to || reached.has(key) || items.length >= SEND_MAX) continue;
          reached.add(key);
          const g = r.guestId ? guests.get(r.guestId) : undefined;
          if (g) done.add(g.id);
          const link = linkOf(base, config.slug, g ?? { key: r.key, ticket: r.ticket });
          items.push({ logId: `${BULK}${job.kind}-${g?.id ?? `r${r.id}`}-${now.toString(36)}`, to, message: renderTemplate(job.text, varsOf(config, g?.name ?? (smsSafeName(r.name) || 'مهمان'), link, job.kind === 'reminder' ? r.day : '')) });
        }
      });
      if (done.size) await guestLists.mark(rec.id, done, job.kind, { at: stamp, status: 'pending', detail: '' });
      await c.smsQueue.queueBulk(rec.id, items);
    }
  }

  let running = false;
  async function runAll() {
    if (running || (await c.getSettings()).provider === 'none') return;
    running = true;
    try {
      await c.withLock('outreach', async () => {
        await mapLimit(await c.recordIds(), 4, async id => {
          try {
            const rec = await c.readLive(id);
            if (!rec?.published || !(rec.outreach.reminder.enabled || rec.outreach.thanks.enabled)) return;
            const hour = hourIn(rec.published.event.timezone);
            if (hour >= 8 && hour < 22) await runRecord(rec, Date.now());
          } catch (e) {
            console.error(`[outreach] ${id}:`, e);
          }
        });
      });
    } finally {
      running = false;
    }
  }
  const start = () => {
    const tick = () => runAll().catch(e => console.error('[outreach]', e));
    setTimeout(tick, 2_000).unref();
    setInterval(tick, Number(process.env.OUTREACH_EVERY_MS) || 60_000).unref();
  };

  // ---------- survey after the event

  const SURVEY_MAX = 5000;
  api.post('/invitations/:slug/survey', limit('survey', 20, HOUR), small, async (req, res) => {
    const rec = await c.publishedRecord(req.params.slug.toLowerCase());
    const config = rec?.published;
    if (!rec || !config?.after.enabled || !config.after.survey || !eventEnded(config)) return res.status(404).json({ error: 'نظرسنجی فعال نیست.' });
    const rating = Math.round(Number(req.body?.rating));
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'امتیاز را انتخاب کنید.' });
    const token = c.accessToken(req).slice(0, 64);
    const { rsvp, guestId, name } = await ownRsvp(rec, token);
    const rid = typeof req.body?.rid === 'string' && /^[\w-]{8,64}$/.test(req.body.rid) ? req.body.rid : crypto.randomUUID();
    const from = guestId ? `g:${guestId}` : rsvp ? `r:${rsvp.id}` : `b:${rid}`;
    const ok = await c.withLock(`survey-${rec.id}`, async () => {
      const list = ((await readJson<SurveyAnswer[]>(c.surveyFile(rec.id))) ?? []).filter(a => a.from !== from);
      if (list.length >= SURVEY_MAX) return false;
      const answer: SurveyAnswer = { id: crypto.randomBytes(5).toString('hex'), at: new Date().toISOString(), rating, comment: clean(req.body?.comment, 1000), name: name ?? clean(req.body?.name, 120), from };
      await writeJson(c.surveyFile(rec.id), [answer, ...list], { pretty: false });
      return true;
    });
    res.status(ok ? 201 : 429).json(ok ? { ok: true } : { error: 'ظرفیت نظرسنجی پر شده است.' });
  });

  return { whoIs, onSmsResult, start };
}
