// Guest list, personal links, changing an answer, messages and the survey – against a fake SMS panel.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { guestsFromRows, parseRows } from '../src/shared/guests';
import { DAYS, publish, sleep, startServer, until, type Server } from './helpers';

const sent: { to: string; text: string }[] = [];
const panel = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    sent.push(JSON.parse(body));
    res.end('ok');
  });
});
let s: Server;
before(async () => {
  await new Promise<void>(r => panel.listen(0, '127.0.0.1', r));
  s = await startServer({ env: { OUTREACH_EVERY_MS: '700' } });
  await s.admin('PUT', '/api/settings', {
    sms: { provider: 'custom', dailyLimit: 1000, custom: { method: 'POST', url: `http://127.0.0.1:${(panel.address() as AddressInfo).port}/`, headers: 'Content-Type: application/json', bodyType: 'json', body: '{"to":"{to}","text":"{message}"}', perRecipient: true } },
    studio: { notifySms: true, numbers: '09129999999', requireApproval: false },
  });
});
after(async () => {
  await s?.stop();
  panel.close();
});
const ip = (n: number) => ({ 'x-forwarded-for': `10.8.0.${n}` });
const add = async (id: string, text: string) => (await s.admin('POST', `/api/records/${id}/guests`, { text })).json.guests as any[];
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

test('lists: any column order, Persian digits, headers, row numbers, lost leading zero', () => {
  const rows = parseRows('ردیف\tنام\tموبایل\n۱\tآقای الف\t۰۹۱۲۰۰۰۰۰۰۱\tشرکت ب\n2,"خانم ج, دکتر",9120000002\n\n');
  assert.deepEqual(guestsFromRows(rows), [
    { name: 'آقای الف', phone: '09120000001', org: 'شرکت ب' },
    { name: 'خانم ج, دکتر', phone: '09120000002', org: '' },
  ]);
});

test('a personal link knows its guest: opened, answered, changed, cancelled', async () => {
  const { id } = await publish(s, 'pers-one');
  const [g] = await add(id, 'خانم رضایی، 09120000011\nخانم رضایی، 09120000011');
  assert.equal((await s.admin('GET', `/api/records/${id}/guests`)).json.guests.length, 1);
  const me = async () => (await s.guest('GET', `/api/invitations/pers-one?g=${g.code}`)).json.me;
  assert.deepEqual(await me(), { name: 'خانم رضایی', token: g.code, answer: null });
  await s.guest('POST', '/api/invitations/pers-one/event', { type: 'view', g: g.code }, ip(1));
  const state = async () => (await s.admin('GET', `/api/records/${id}/guests`)).json.guests[0];
  await until(async () => (await state()).opens === 1);

  const h = { 'x-access-token': g.code, ...ip(1) };
  assert.equal((await s.guest('POST', '/api/invitations/pers-one/rsvp', { g: g.code, count: 2, day: DAYS.start }, ip(1))).status, 201);
  assert.equal((await state()).answer, 'yes');
  const change = (body: object, headers = h) => s.guest('POST', '/api/invitations/pers-one/rsvp/mine', body, headers);
  assert.equal((await change({ attending: true, day: DAYS.second, count: 3 })).status, 200);
  assert.equal((await change({ attending: true, day: DAYS.before })).status, 400);
  assert.deepEqual((await me()).answer, { attending: true, day: DAYS.second, count: 3, ticket: '', visited: false });
  assert.equal((await change({ attending: false })).json.attending, false);
  assert.equal((await state()).answer, 'no');
  // Not counted as coming any more, and nobody else can change it.
  await until(async () => (await s.admin('GET', '/api/records')).json.find((x: any) => x.id === id).rsvps === 0);
  assert.equal((await change({ attending: true }, { 'x-access-token': 'ABCDEFGH', ...ip(1) })).status, 404);
  assert.equal((await change({ attending: true })).json.attending, true);
  const list = (await s.admin('GET', `/api/records/${id}/rsvps`)).json;
  assert.deepEqual([list.length, list[0].key, list[0].status], [1, undefined, undefined]);
});

test('without a personal link the key given with the answer changes it; "can’t come" gets no ticket', async () => {
  const { id } = await publish(s, 'key-one');
  const checkin = (await s.admin('GET', `/api/records/${id}/checkin`)).json;
  await s.admin('PUT', `/api/records/${id}/checkin`, { checkin: { ...checkin, enabled: true }, baseRev: checkin.rev });
  const no = (await s.guest('POST', '/api/invitations/key-one/rsvp', { name: 'الف', attending: false }, ip(2))).json;
  assert.equal(no.ticket, '');
  const yes = await s.guest('POST', '/api/invitations/key-one/rsvp/mine', { attending: true, day: DAYS.start }, { 'x-access-token': no.key, ...ip(2) });
  assert.match(yes.json.ticket, /^[A-Z2-9]{8}$/);
  await s.guest('POST', '/api/invitations/key-one/rsvp/mine', { attending: false }, { 'x-access-token': yes.json.ticket, ...ip(2) });
  assert.equal((await s.guest('GET', `/api/invitations/key-one/ticket/${yes.json.ticket}`)).json.cancelled, true);
});

test('invitations go out once, with each guest’s own link; the state is followed', async () => {
  const { id } = await publish(s, 'send-one');
  const guests = await add(id, 'الف یک، 09120000021\nب دو، 09120000022\nپ بی‌شماره\nت چهار، 09120000024\nث پنج، 09120000025');
  const body = { ids: guests.map(g => g.id), kind: 'invite', text: 'سلام {guest}\n{link}' };
  const [a, b] = await Promise.all([1, 2].map(() => s.admin('POST', `/api/records/${id}/guests/send`, body)));
  assert.equal(a.json.queued + b.json.queued, 4);
  assert.equal(a.json.noPhone, 1);
  await until(async () => (await s.admin('GET', `/api/records/${id}/guests`)).json.guests.filter((g: any) => g.sent.invite?.status === 'sent').length === 4, 15_000);
  const mine = sent.filter(m => m.to.startsWith('091200000') && m.text.startsWith('سلام'));
  assert.equal(mine.length, 4);
  assert.ok(mine.find(m => m.to === '09120000021')!.text.includes(`https://example.test/in/send-one?g=${guests[0].code}`));
  assert.equal((await s.admin('POST', `/api/records/${id}/guests/send`, body)).json.queued, 0);
  assert.equal((await s.admin('POST', `/api/records/${id}/guests/send`, { ...body, text: 'بدون لینک' })).status, 400);
});

test('the studio hears about a comment by SMS', async () => {
  const r = await publish(s, 'tell-one');
  await s.guest('POST', `/api/preview/${r.id}/feedback`, { name: 'علی', message: 'لوگو عوض شود', revision: r.revision }, { 'x-access-token': r.previewToken });
  const m = await until(() => sent.find(x => x.to === '09129999999' && x.text.includes('لوگو عوض شود')));
  assert.ok(m.text.includes(`/builder/${r.id}`));
});

test('after the event: thanks once per number, catalogue and one survey answer per guest', async () => {
  const r = await publish(s, 'after-one');
  const [g] = await add(r.id, 'خانم آخر، 09120000031');
  await s.guest('POST', '/api/invitations/after-one/rsvp', { g: g.code }, ip(3));
  await s.guest('POST', '/api/invitations/after-one/rsvp', { name: 'نام دیگر', phone: '0912 000 0031' }, ip(4));
  await s.guest('POST', '/api/invitations/after-one/rsvp', { name: 'نمی‌آید', phone: '09120000032', attending: false }, ip(4));
  assert.equal((await s.guest('POST', '/api/invitations/after-one/survey', { rating: 5 }, ip(3))).status, 404); // not over yet
  const over = { ...r.draft, event: { ...r.draft.event, startDate: day(-3), endDate: day(-1) }, after: { enabled: true, title: 'سپاس', message: '', catalogFile: '', catalogUrl: 'https://example.com/c.pdf', survey: true } };
  assert.equal((await s.admin('POST', `/api/records/${r.id}/publish`, { config: over })).status, 200);
  const page = (await s.guest('GET', `/api/invitations/after-one?g=${g.code}`)).json;
  assert.deepEqual([page.ended, page.config.after.catalogUrl], [true, 'https://example.com/c.pdf']);
  for (const rating of [2, 4]) assert.equal((await s.guest('POST', '/api/invitations/after-one/survey', { rating, comment: 'خوب' }, { 'x-access-token': g.code, ...ip(3) })).status, 201);
  const report = (await s.admin('GET', `/api/records/${r.id}/report`)).json;
  assert.deepEqual([report.survey.length, report.survey[0].rating, report.rsvp.declined], [1, 4, 1]);

  // The hour decides when it is sent: choose one that has come (messages only go out from 8 to 22, Tehran time).
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', hour12: false }).format(new Date())) % 24;
  const o = (await s.admin('GET', `/api/records/${r.id}/outreach`)).json;
  await s.admin('PUT', `/api/records/${r.id}/outreach`, { outreach: { ...o, thanks: { enabled: true, hour: 8, text: 'سپاس {guest} {link}' } }, baseRev: o.rev });
  const thanks = () => sent.filter(m => m.text.startsWith('سپاس'));
  if (hour < 8 || hour >= 22) {
    await sleep(2000);
    return assert.equal(thanks().length, 0);
  }
  await until(() => thanks().length > 0, 8000);
  await sleep(1800);
  assert.deepEqual(thanks().map(m => m.to), ['09120000031']);
  const saved = JSON.parse(await fs.readFile(s.file('rsvp', `${r.id}.json`), 'utf8'));
  assert.equal(saved.filter((x: any) => x.thankedAt).length, 2);
});
