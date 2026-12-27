import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { DAYS, publish, startServer, type Server } from './helpers';

let s: Server;
before(async () => {
  s = await startServer();
});
after(() => s?.stop());

/** One sender address per invitation, so the tests don't use up each other's request limits. */
const ips = new Map<string, string>();
const ip = (slug: string) => ips.get(slug) ?? ips.set(slug, `198.51.100.${ips.size + 1}`).get(slug)!;
const rsvp = (slug: string, body: unknown) => s.guest('POST', `/api/invitations/${slug}/rsvp`, body, { 'x-forwarded-for': ip(slug) });
const rsvps = async (id: string) => (await s.admin('GET', `/api/records/${id}/rsvps`)).json as any[];

test('different guests are all kept, also without a form id', async () => {
  const { id } = await publish(s, 'many-guests');
  const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => rsvp('many-guests', { name: `مهمان ${i}`, count: 1 })));
  assert.ok(replies.every(r => r.status === 201));
  assert.equal((await rsvps(id)).length, 12);
});

test('sending the same form or the same person twice registers one guest', async () => {
  const { id } = await publish(s, 'twice-one');
  assert.equal((await rsvp('twice-one', { name: 'الف', rid: 'form-0001-abc' })).status, 201);
  assert.equal((await rsvp('twice-one', { name: 'الف', rid: 'form-0001-abc' })).status, 200);
  assert.equal((await rsvp('twice-one', { name: 'علی', phone: '09120000001' })).status, 201);
  assert.equal((await rsvp('twice-one', { name: 'علي', phone: '+989120000001' })).status, 200);
  assert.equal((await rsvps(id)).length, 2);
});

test('invalid confirmations are refused with a reason', async () => {
  await publish(s, 'strict-one');
  for (const day of ['2026-99-99', DAYS.before, '2031-01-01']) {
    const r = await rsvp('strict-one', { name: 'x', day });
    assert.deepEqual([r.status, r.json.code], [400, 'day']);
  }
  assert.equal((await rsvp('strict-one', { name: 'x', day: DAYS.second })).status, 201);
  assert.equal((await rsvp('strict-one', { name: ' ' })).json.code, 'name');
  await publish(s, 'ended-one', { event: { startDate: '2026-01-10', endDate: '2026-01-11' } });
  assert.equal((await rsvp('ended-one', { name: 'late' })).status, 410);
});

test('hidden details are in none of the public answers', async () => {
  await publish(s, 'hidden-one', { hidden: { location: true, booth: true, date: true, time: true, contact: true } });
  const secrets = ['محل محرمانه', 'غرفه ۱۲', 'تاریخ آزمون', 'secret@example.com', '12345678', DAYS.start];
  for (const url of ['/api/invitations/hidden-one', '/api/invitations/hidden-one/vcard', '/api/invitations/hidden-one/ics', '/hidden-one']) {
    const { text } = await s.guest('GET', url);
    for (const x of secrets) assert.ok(!text.includes(x), `${url} contains ${x}`);
  }
});

test('link previews contain the finished text, also with special characters in names', async () => {
  await publish(s, 'dollar-one', { company: { name: "A$&B $' <C>" } });
  const { text } = await s.guest('GET', '/dollar-one');
  assert.ok(!text.includes('{company}') && !text.includes('{event}'));
  assert.ok(text.includes('A$&amp;B') && !text.includes('<C>'));
  assert.equal(text.split('</head>').length, 2);
});

test('statistics cannot be forged or corrupted from outside', async () => {
  const [a, b] = [await publish(s, 'stat-one'), await publish(s, 'stat-two')];
  await s.admin('PUT', `/api/records/${a.id}/tracking`, { tracking: { settings: { enabled: true, utm: true }, reps: [], links: [] } });
  const event = (slug: string, body: unknown) => s.guest('POST', `/api/invitations/${slug}/event`, body);
  for (const type of ['checkin', 'walkin', 'rsvp', '__proto__']) await event('stat-one', { type });
  for (let i = 0; i < 4; i++) await event('stat-one', { type: 'view', utm: '__proto__' });
  await event('stat-two', { type: 'view' });
  const totals = async (id: string) => (await s.admin('GET', `/api/records/${id}/stats`)).json.totals;
  assert.deepEqual(await totals(a.id), { view: 4 });
  assert.deepEqual(await totals(b.id), { view: 1 });
});

test('check-in: undo takes the arrival back, repeated operations count once', async () => {
  const { id } = await publish(s, 'door-one');
  const { staffToken } = (await s.admin('PUT', `/api/records/${id}/checkin`, { checkin: { enabled: true } })).json;
  const { ticket } = (await rsvp('door-one', { name: 'مهمان' })).json;
  const sync = (ops: unknown[], token = staffToken) => s.guest('POST', `/api/checkin/${id}/sync`, { ops }, { 'x-access-token': token });
  const checkins = async () => (await s.admin('GET', `/api/records/${id}/stats`)).json.totals.checkin ?? 0;

  assert.notEqual((await sync([], 'wrong-token')).status, 200);
  assert.equal((await sync([{ opId: 'scan-00001', type: 'scan', ticket }])).json.results[0].status, 'ok');
  assert.equal((await sync([{ opId: 'scan-00001', type: 'scan', ticket }])).json.results[0].status, 'duplicate');
  assert.equal(await checkins(), 1);
  await sync([{ opId: 'undo-00001', type: 'undo', ticket }]);
  assert.equal(await checkins(), 0);
  await sync([{ opId: 'scan-00002', type: 'scan', ticket }]);
  assert.equal(await checkins(), 1);
});

test('broken requests get a clear answer, and pages carry security headers', async () => {
  await publish(s, 'plain-one');
  assert.equal((await s.admin('POST', '/api/records', '{bad')).status, 400);
  assert.equal((await s.guest('GET', '/%E0%A4%A')).status, 400);
  const page = await s.guest('GET', '/plain-one');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.match(page.headers.get('content-security-policy') ?? '', /object-src 'none'/);
});

test('outdated edit links do not lock the admin out', async () => {
  const { id, editToken } = await publish(s, 'lock-one');
  for (let i = 0; i < 12; i++) assert.equal((await s.guest('GET', `/api/records/${id}`, undefined, { 'x-edit-id': id, 'x-edit-token': `stale${i}` })).status, 401);
  assert.equal((await s.admin('GET', '/api/records')).status, 200);
  assert.equal((await s.guest('GET', `/api/records/${id}`, undefined, { 'x-edit-id': id, 'x-edit-token': editToken })).status, 200);
});

test('a flood of confirmations from one address is slowed down', async () => {
  await publish(s, 'flood-one');
  const codes = [];
  for (let i = 0; i < 25; i++) codes.push((await rsvp('flood-one', { name: `n${i}` })).status);
  assert.ok(codes.includes(429));
});
