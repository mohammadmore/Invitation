// Working on an invitation together: members, who is responsible, the client's own page,
// comments with replies, information from the client, and studio templates.

import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { validateForPublish } from '../src/shared/invitation';
import { formatMobile, parseNumbers } from '../src/shared/notify';
import { isPart, PARTS } from '../src/shared/parts';
import { sanitizeBrief, sanitizeFiles, sanitizeManage, stageOf, templateFrom, type StudioTemplate } from '../src/shared/project';
import { guestsFromRows, parseRows } from '../src/shared/guests';
import { withAnswers } from './guestList';
import { readJson, writeJson } from './store';
import { statTotals } from './stats';
import type { Context } from './index';
import { attending, type FeedbackRecord, type InvitationRecord, type LiveRecord } from './types';

const MAX_TEMPLATES = 100;
const id = () => crypto.randomBytes(5).toString('hex');

export function projectRoutes(c: Context) {
  const { api, limit, json, clean, withSlugLock, readRecord, writeRecord, readLive } = c;
  const small = express.json({ limit: '32kb' });

  // ---------- members

  api.get('/team', async (req, res) => {
    if (!c.isStaff(req)) return res.status(403).json({ error: 'برای این بخش باید وارد شوید.' });
    const admin = c.isAdmin(req);
    // Colleagues see names (to know who is responsible), not phone numbers or accounts.
    res.set('Cache-Control', 'no-store').json({ admin, me: c.memberIdOf(req), members: (await c.team.list()).map(m => (admin ? m : { ...m, username: '', mobile: '' })) });
  });

  const saveMember = async (req: Request, res: Response) => {
    if (!c.isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
    const target = req.params.id ?? '';
    if (target && target === c.memberIdOf(req) && (req.body?.role !== 'admin' || req.body?.active === false)) {
      return res.status(400).json({ error: 'نمی‌توانید دسترسی خودتان را کم کنید؛ این کار را مدیر دیگری انجام دهد.' });
    }
    const out = await c.team.save(target, req.body);
    if ('error' in out) return res.status(out.status ?? 400).json({ error: out.error });
    res.status(target ? 200 : 201).json(out.member);
  };
  api.post('/team', limit('team', 60, 3_600_000), small, saveMember);
  api.put('/team/:id', limit('team', 60, 3_600_000), small, saveMember);
  api.delete('/team/:id', async (req, res) => {
    if (!c.isAdmin(req)) return res.status(403).json({ error: 'دسترسی مدیر لازم است' });
    if (req.params.id === c.memberIdOf(req)) return res.status(400).json({ error: 'نمی‌توانید خودتان را حذف کنید.' });
    res.json({ ok: await c.team.remove(req.params.id) });
  });
  api.post('/team/password', limit('password', 10, 900_000), small, async (req, res) => {
    const me = c.memberIdOf(req);
    if (!me) return res.status(403).json({ error: 'برای این کار باید با حساب خودتان وارد شوید.' });
    const out = await c.team.changePassword(me, String(req.body?.current ?? '').slice(0, 200), String(req.body?.next ?? '').slice(0, 200));
    if ('error' in out) return res.status(400).json(out);
    res.json({ session: out.token });
  });

  // ---------- telling the studio

  /** Text the member responsible and the studio's numbers. Never holds up the client. */
  async function tellStudio(rec: LiveRecord, what: string, text: string) {
    const [studio, sms, members] = [await c.getStudio(), await c.getSettings(), await c.team.list().catch(() => [])];
    if (!studio.notifySms || sms.provider === 'none') return;
    const to = new Set(parseNumbers(studio.numbers, sms.numberFormat));
    const owner = members.find(m => m.id === rec.manage.ownerId && m.active);
    const mobile = owner && formatMobile(owner.mobile, sms.numberFormat);
    if (mobile) to.add(mobile);
    if (!to.size) return;
    const base = c.baseUrl();
    const message = [`${what} — ${rec.draft.company.name || 'بدون نام'}`, text.replace(/\s+/g, ' ').slice(0, 140), base && `${base}/builder/${rec.id}`].filter(Boolean).join('\n');
    await c.smsQueue.queue({ recordId: rec.id, logId: `studio-${id()}`, to, message });
  }

  type Change = { status: number; body: object; after?: () => unknown };
  /** Change a record under the lock; `allow` decides who may. */
  async function change(req: Request, res: Response, allow: (rec: InvitationRecord) => boolean, fn: (rec: InvitationRecord) => Promise<Change> | Change) {
    const out = await withSlugLock(async (): Promise<Change> => {
      const rec = await readRecord(req.params.id);
      if (!rec) return { status: 404, body: { error: 'دعوتنامه پیدا نشد' } };
      if (!allow(rec)) return { status: 401, body: { error: 'اجازه این کار را ندارید' } };
      return fn(rec);
    });
    res.status(out.status).json(out.body);
    out.after?.();
  }
  const byPreview = (req: Request) => (rec: LiveRecord) => c.safeEqual(c.accessToken(req), rec.previewToken) || c.safeEqual(c.accessToken(req), rec.clientToken);
  const byEditor = (req: Request) => (rec: LiveRecord) => c.canEdit(req, rec);

  // ---------- comments

  /** The client comments on / approves the version they are looking at. */
  api.post('/preview/:id/feedback', limit('feedback', 30, 3_600_000), small, (req, res) =>
    change(req, res, byPreview(req), async rec => {
      const message = clean(req.body?.message, 2000);
      const files = sanitizeFiles(req.body?.files);
      const approved = req.body?.approved === true;
      if (!message && !approved && !files.length) return { status: 400, body: { error: 'متن نظر خالی است' } };
      const revision = Number(req.body?.revision) || rec.revision;
      const current = revision === rec.revision;
      const part = isPart(req.body?.part) ? (req.body.part as string) : '';
      const fb: FeedbackRecord = { id: id(), at: new Date().toISOString(), name: clean(req.body?.name, 120), message, approved, revision, resolved: false, ...(part ? { part } : {}), ...(files.length ? { files } : {}), ...(approved && current ? { hash: c.draftHash(rec.draft) } : {}) };
      const what = approved ? (current ? 'تأیید کارفرما' : 'تأیید کارفرما (برای نسخه قبلی)') : 'نظر کارفرما';
      // An approval of an outdated version isn't the end of the work.
      const stage = approved ? (current ? 'approved' : rec.manage.stage) : 'changes';
      const { activity } = c.withActivity(rec, fb.name || 'کارفرما', what);
      const next: InvitationRecord = { ...rec, feedback: [fb, ...rec.feedback].slice(0, 200), activity, manage: { ...rec.manage, stage }, clientSeen: current ? { at: fb.at, revision, draft: rec.draft } : rec.clientSeen };
      await writeRecord(next);
      return {
        status: 201,
        body: { ok: true, outdated: !current, approved: c.isApproved(next), feedback: next.feedback.map(c.publicFeedback) },
        after: () => tellStudio(next, what, [fb.name, part && `(${PARTS[part].label})`, message].filter(Boolean).join(' ')).catch(console.error),
      };
    }),
  );

  const reply = (from: 'studio' | 'client') => (req: Request, res: Response) =>
    change(req, res, from === 'studio' ? byEditor(req) : byPreview(req), async rec => {
      const message = clean(req.body?.message, 2000);
      const files = sanitizeFiles(req.body?.files);
      const target = rec.feedback.find(f => f.id === req.params.fid);
      if (!target) return { status: 404, body: { error: 'این نظر پیدا نشد' } };
      if (!message && !files.length) return { status: 400, body: { error: 'متن پاسخ خالی است' } };
      const name = clean(req.body?.name, 120) || (from === 'studio' ? c.byOf(req) || 'استودیو' : 'کارفرما');
      const item = { id: id(), at: new Date().toISOString(), from, name, message, files };
      // A client's answer opens the matter again; the studio decides itself when it is done.
      const feedback = rec.feedback.map(f => (f === target ? { ...f, resolved: from === 'client' ? false : f.resolved, replies: [...(f.replies ?? []), item].slice(-50) } : f));
      const next = { ...rec, feedback };
      await writeRecord(next);
      return { status: 201, body: { ok: true, feedback: feedback.map(c.publicFeedback) }, after: () => from === 'client' && tellStudio(next, 'پاسخ کارفرما', `${name}: ${message}`).catch(console.error) };
    });
  api.post('/preview/:id/feedback/:fid/reply', limit('feedback', 30, 3_600_000), small, reply('client'));
  api.post('/records/:id/feedback/:fid/reply', small, reply('studio'));

  api.post('/records/:id/feedback/:fid', small, (req, res) =>
    change(req, res, byEditor(req), async rec => {
      const feedback = rec.feedback.map(f => (f.id === req.params.fid ? { ...f, resolved: req.body?.resolved !== false } : f));
      await writeRecord({ ...rec, feedback });
      return { status: 200, body: { ok: true, feedback: feedback.map(c.publicFeedback) } };
    }),
  );

  // ---------- responsible person, deadline, stage

  api.put('/records/:id/manage', small, (req, res) =>
    change(req, res, byEditor(req), async rec => {
      const manage = sanitizeManage({ ...rec.manage, ...req.body, client: { ...rec.manage.client, ...req.body?.client } });
      const members = await c.team.list().catch(() => []);
      const said: string[] = [];
      if (manage.ownerId !== rec.manage.ownerId) said.push(`مسئول: ${members.find(m => m.id === manage.ownerId)?.name ?? 'بدون مسئول'}`);
      if (manage.stage !== rec.manage.stage) said.push(`وضعیت: ${stageOf(manage.stage).label}`);
      if (manage.due !== rec.manage.due) said.push(manage.due ? 'تغییر مهلت تحویل' : 'حذف مهلت تحویل');
      if (manage.requireApproval !== rec.manage.requireApproval) said.push(manage.requireApproval ? 'انتشار فقط با تأیید کارفرما' : 'انتشار بدون نیاز به تأیید');
      const next = { ...rec, manage, ...(said.length ? { activity: c.withActivity(rec, c.byOf(req), said.join('، ')).activity } : {}) };
      await writeRecord(next);
      return { status: 200, body: { manage, activity: next.activity } };
    }),
  );

  /** New addresses for the client's links (the old ones stop working). */
  api.post('/records/:id/client-links', small, (req, res) =>
    change(req, res, byEditor(req), async rec => {
      const next = { ...rec, clientToken: c.newToken(), previewToken: c.newToken(), activity: c.withActivity(rec, c.byOf(req), 'تعویض لینک‌های کارفرما').activity };
      await writeRecord(next);
      return { status: 200, body: { clientToken: next.clientToken, previewToken: next.previewToken } };
    }),
  );

  // ---------- the client's own page

  async function clientRecord(req: Request, res: Response): Promise<LiveRecord | null> {
    const rec = await readLive(req.params.id);
    if (rec && c.safeEqual(c.accessToken(req), rec.clientToken)) return rec;
    res.status(404).json({ error: 'این صفحه در دسترس نیست؛ لینک جدید را از استودیو بگیرید.' });
    return null;
  }
  const denied = (res: Response) => res.status(403).json({ error: 'این بخش برای شما فعال نشده است.' });

  api.get('/client/:id', limit('client', 240, 60_000), async (req, res) => {
    const rec = await clientRecord(req, res);
    if (!rec) return;
    const d = rec.draft;
    res.set('Cache-Control', 'no-store').json({
      company: d.company.name,
      event: d.event.title,
      logo: d.company.logo,
      theme: { primary: d.theme.primary, accent: d.theme.accent },
      stage: rec.manage.stage,
      due: rec.manage.due,
      status: rec.published ? 'published' : 'draft',
      slug: rec.published?.slug ?? '',
      previewToken: rec.previewToken,
      revision: rec.revision,
      approved: c.isApproved(rec),
      feedback: rec.feedback.map(c.publicFeedback),
      brief: rec.brief,
      missing: validateForPublish(d).filter(i => i.item || i.field === 'company.name' || i.field === 'event.title').map(i => i.message),
      can: rec.manage.client,
    });
  });

  api.put('/client/:id/brief', limit('brief', 30, 3_600_000), small, (req, res) =>
    change(req, res, rec => c.safeEqual(c.accessToken(req), rec.clientToken), async rec => {
      const brief = { ...sanitizeBrief(req.body), at: new Date().toISOString(), seen: false };
      if (!Object.keys(brief.values).length && !brief.note && !brief.files.length) return { status: 400, body: { error: 'هنوز چیزی وارد نشده است.' } };
      const stage = rec.manage.stage === 'brief' ? 'design' : rec.manage.stage;
      const next: InvitationRecord = { ...rec, brief, manage: { ...rec.manage, stage }, activity: c.withActivity(rec, brief.name || 'کارفرما', 'ارسال اطلاعات').activity };
      await writeRecord(next);
      return { status: 200, body: { brief }, after: () => tellStudio(next, 'اطلاعات کارفرما رسید', brief.name).catch(console.error) };
    }),
  );
  api.post('/records/:id/brief/seen', small, (req, res) =>
    change(req, res, byEditor(req), async rec => {
      const brief = { ...rec.brief, seen: req.body?.seen !== false };
      await writeRecord({ ...rec, brief });
      return { status: 200, body: { brief } };
    }),
  );

  const guestView = async (rec: LiveRecord) => withAnswers(await c.guestLists.read(rec.id), await c.readRsvps(rec.id));

  api.get('/client/:id/guests', limit('client', 240, 60_000), async (req, res) => {
    const rec = await clientRecord(req, res);
    if (!rec) return;
    if (!rec.manage.client.guests) return denied(res);
    res.set('Cache-Control', 'no-store').json({ guests: await guestView(rec), rsvps: (await c.readRsvps(rec.id)).map(c.rsvpView) });
  });
  api.post('/client/:id/guests', limit('client-guests', 60, 3_600_000), express.json({ limit: '1mb' }), async (req, res) => {
    const rec = await clientRecord(req, res);
    if (!rec) return;
    if (!rec.manage.client.guests) return denied(res);
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.filter(Array.isArray) : parseRows(String(req.body?.text ?? ''));
    const out = await c.guestLists.add(rec.id, guestsFromRows(rows), 'کارفرما', '');
    if (!out) return res.status(404).json({ error: 'دعوتنامه پیدا نشد' });
    res.json({ ...out, guests: await guestView(rec) });
  });
  /** The client may take someone off the list as long as nothing was sent to them. */
  api.delete('/client/:id/guests/:gid', limit('client', 240, 60_000), async (req, res) => {
    const rec = await clientRecord(req, res);
    if (!rec) return;
    if (!rec.manage.client.guests) return denied(res);
    const ok = await c.guestLists.update(rec.id, list => {
      const i = list.findIndex(g => g.id === req.params.gid && !Object.keys(g.sent).length);
      return i < 0 ? false : list.splice(i, 1).length > 0;
    });
    if (!ok) return res.status(409).json({ error: 'برای این مهمان پیام فرستاده شده است؛ حذف او را از استودیو بخواهید.' });
    res.json({ guests: await guestView(rec) });
  });

  // ---------- final report

  async function report(rec: LiveRecord) {
    const cfg = rec.published ?? rec.draft;
    const [guests, rsvps, stats, survey] = [await guestView(rec), await c.readRsvps(rec.id), await c.stats.read(rec.id), (await readJson(c.surveyFile(rec.id))) ?? []];
    const coming = rsvps.filter(r => attending(r) && !r.walkIn);
    const byDay: Record<string, number> = {};
    for (const r of coming) byDay[r.day] = (byDay[r.day] ?? 0) + r.count;
    const visited = rsvps.filter(r => r.checkedInAt);
    return {
      company: cfg.company.name,
      event: cfg.event.title,
      logo: cfg.company.logo,
      location: cfg.event.location,
      booth: cfg.event.booth,
      dateLabel: cfg.event.dateLabel,
      theme: { primary: cfg.theme.primary, accent: cfg.theme.accent },
      at: new Date().toISOString(),
      totals: statTotals(stats.days),
      days: stats.days,
      checkin: rec.checkin.enabled,
      guests: { total: guests.length, sent: guests.filter(g => g.sent.invite && g.sent.invite.status !== 'failed').length, opened: guests.filter(g => g.opens).length, yes: guests.filter(g => g.answer === 'yes' || g.answer === 'visited').length, no: guests.filter(g => g.answer === 'no').length },
      rsvp: { answers: coming.length, people: coming.reduce((n, r) => n + r.count, 0), declined: rsvps.filter(r => !attending(r)).length, byDay },
      visits: { total: visited.length, people: visited.reduce((n, r) => n + r.count, 0), walkIn: visited.filter(r => r.walkIn).length },
      reps: rec.tracking.settings.enabled ? rec.tracking.reps.map(p => ({ name: p.name, answers: coming.filter(r => r.repId === p.id).length, visits: visited.filter(r => r.repId === p.id).length })) : [],
      survey,
      people: rsvps.filter(attending).map(r => ({ name: r.name, org: r.org, phone: r.phone, day: r.day, count: r.count, visited: !!r.checkedInAt })),
    };
  }
  api.get('/client/:id/report', limit('client', 240, 60_000), async (req, res) => {
    const rec = await clientRecord(req, res);
    if (!rec) return;
    if (!rec.manage.client.report) return denied(res);
    res.set('Cache-Control', 'no-store').json(await report(rec));
  });
  api.get('/records/:id/report', async (req, res) => {
    const rec = await c.editable(req, res);
    if (rec) res.set('Cache-Control', 'no-store').json(await report(rec));
  });

  // ---------- studio templates

  const readTemplates = async (): Promise<StudioTemplate[]> => (await readJson<{ templates?: StudioTemplate[] }>(c.templatesFile))?.templates ?? [];
  const templatesView = (list: StudioTemplate[]) => list.map(t => ({ ...t, config: templateFrom(t.config) }));

  api.get('/templates', async (req, res) => {
    if (!c.canCreate(req)) return res.status(403).json({ error: 'برای این بخش باید وارد شوید.' });
    res.json(templatesView(await readTemplates()));
  });
  api.post('/templates', json, async (req, res) => {
    if (!c.canCreate(req)) return res.status(403).json({ error: 'برای این بخش باید وارد شوید.' });
    const rec = await readLive(String(req.body?.recordId ?? ''));
    const name = clean(req.body?.name, 80);
    if (!rec || !name) return res.status(400).json({ error: 'نام قالب را بنویسید.' });
    const list = await c.withLock('templates', async () => {
      const old = await readTemplates();
      if (old.length >= MAX_TEMPLATES) return null;
      const next = [{ id: id(), name, by: c.byOf(req), at: new Date().toISOString(), config: templateFrom(rec.draft) }, ...old];
      await writeJson(c.templatesFile, { templates: next });
      return next;
    });
    if (!list) return res.status(400).json({ error: 'تعداد قالب‌ها به سقف رسیده است؛ یکی را حذف کنید.' });
    res.status(201).json(templatesView(list));
  });
  api.delete('/templates/:tid', async (req, res) => {
    if (!c.canCreate(req)) return res.status(403).json({ error: 'برای این بخش باید وارد شوید.' });
    const list = await c.withLock('templates', async () => {
      const next = (await readTemplates()).filter(t => t.id !== req.params.tid);
      await writeJson(c.templatesFile, { templates: next });
      return next;
    });
    res.json(templatesView(list));
  });
}
