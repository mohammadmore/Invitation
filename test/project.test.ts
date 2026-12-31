// Members, work with the client, approval, templates, and records written by earlier versions.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { DAYS, publish, sample, startServer, until, type Server } from './helpers';

let s: Server;
before(async () => {
  s = await startServer();
});
after(() => s?.stop());

const login = async (username: string, password: string) => {
  const r = await s.guest('POST', '/api/auth/login', { username, password });
  return { status: r.status, h: { 'x-session': r.json?.session ?? '' }, member: r.json?.member };
};
const addMember = async (username: string, role = 'designer') => (await s.admin('POST', '/api/team', { name: `نام ${username}`, username, password: 'secret-pass-1', role, mobile: '09121112233' })).json;

test('members sign in on their own; what they may do follows their role', async () => {
  const m = await addMember('sara');
  assert.equal(m.hash, undefined);
  assert.equal((await login('sara', 'wrong-pass-1')).status, 401);
  const { h, status } = await login('Sara', 'secret-pass-1');
  assert.equal(status, 200);
  assert.deepEqual((({ admin, staff, memberId }) => ({ admin, staff, memberId }))((await s.guest('POST', '/api/auth', {}, h)).json), { admin: false, staff: true, memberId: m.id });
  assert.equal((await s.guest('GET', '/api/records', undefined, h)).status, 200);
  for (const url of ['/api/settings', '/api/trash']) assert.equal((await s.guest('GET', url, undefined, h)).status, 403, url);
  assert.equal((await s.guest('POST', '/api/team', { name: 'x', username: 'evil', password: 'secret-pass-1', role: 'admin' }, h)).status, 403);
  // Colleagues' numbers and accounts are for administrators.
  assert.ok((await s.guest('GET', '/api/team', undefined, h)).json.members.every((x: any) => !x.username && !x.mobile));

  const own = (await s.guest('POST', '/api/records', { config: sample('own-one') }, h)).json;
  assert.equal(own.manage.ownerId, m.id);
  const other = await publish(s, 'other-one');
  assert.equal((await s.guest('PUT', `/api/records/${other.id}`, { config: other.draft, baseRevision: other.revision }, h)).status, 200);
  assert.equal((await s.guest('DELETE', `/api/records/${other.id}`, undefined, h)).status, 403);
  assert.equal((await s.guest('DELETE', `/api/records/${own.id}`, undefined, h)).status, 200);
});

test('a switched-off member or changed password ends the session at once', async () => {
  const m = await addMember('reza');
  const { h } = await login('reza', 'secret-pass-1');
  await s.admin('PUT', `/api/team/${m.id}`, { ...m, active: false });
  assert.equal((await s.guest('GET', '/api/records', undefined, h)).status, 403);
  assert.equal((await login('reza', 'secret-pass-1')).status, 401);
  await s.admin('PUT', `/api/team/${m.id}`, { ...m, active: true, password: 'another-pass-2' });
  assert.equal((await s.guest('GET', '/api/records', undefined, h)).status, 403);
  const again = await login('reza', 'another-pass-2');
  const out = await s.guest('POST', '/api/team/password', { current: 'another-pass-2', next: 'third-pass-33' }, again.h);
  assert.equal(out.status, 200);
  assert.equal((await s.guest('GET', '/api/records', undefined, again.h)).status, 403);
  assert.equal((await s.guest('GET', '/api/records', undefined, { 'x-session': out.json.session })).status, 200);
  const forged = out.json.session.replace(m.id, 'm0000000000');
  assert.equal((await s.guest('GET', '/api/records', undefined, { 'x-session': forged })).status, 403);
});

test('client page: sees the work, sends information, never edits or deletes', async () => {
  const r = await publish(s, 'client-one');
  const { clientToken } = (await s.admin('GET', `/api/records/${r.id}`)).json;
  const h = { 'x-access-token': clientToken };
  const view = await s.guest('GET', `/api/client/${r.id}`, undefined, h);
  assert.equal(view.status, 200);
  assert.ok(!view.text.includes(r.editToken) && !('note' in view.json));
  assert.equal((await s.guest('GET', `/api/client/${r.id}`, undefined, { 'x-access-token': r.previewToken })).status, 404);
  // The token opens nothing of the studio's side.
  for (const [m, url, body] of [['PUT', '', { config: r.draft }], ['DELETE', '', undefined], ['POST', '/publish', { config: r.draft }], ['PUT', '/manage', { stage: 'done' }], ['GET', '/guests', undefined], ['PUT', '/outreach', {}]] as const) {
    assert.equal((await s.guest(m, `/api/records/${r.id}${url}`, body, { ...h, 'x-edit-token': clientToken })).status, 401, `${m} ${url}`);
  }
  const brief = await s.guest('PUT', `/api/client/${r.id}/brief`, { name: 'کارفرما', values: { booth: 'غرفه ۷', logo: 'https://evil.test/x.png', startDate: '2026-02-31' }, note: 'آبی', files: [{ url: 'uploads/../../etc', name: 'x' }] }, h);
  assert.equal(brief.status, 200);
  assert.deepEqual([brief.json.brief.values, brief.json.brief.files], [{ booth: 'غرفه ۷' }, []]);
  assert.equal((await s.admin('GET', '/api/records')).json.find((x: any) => x.id === r.id).newBrief, true);

  const add = await s.guest('POST', `/api/client/${r.id}/guests`, { text: 'خانم رضایی، ۰۹۱۲۰۰۰۰۰۰۵\nآقای احمدی' }, h);
  assert.equal(add.json.added, 2);
  await s.admin('PUT', `/api/records/${r.id}/manage`, { client: { guests: false } });
  assert.equal((await s.guest('GET', `/api/client/${r.id}/guests`, undefined, h)).status, 403);
  assert.equal((await s.guest('GET', `/api/client/${r.id}/report`, undefined, h)).status, 200);

  const renewed = (await s.admin('POST', `/api/records/${r.id}/client-links`, {})).json;
  assert.equal((await s.guest('GET', `/api/client/${r.id}`, undefined, h)).status, 404);
  assert.equal((await s.guest('GET', `/api/client/${r.id}`, undefined, { 'x-access-token': renewed.clientToken })).status, 200);
});

test('comments: part, replies both ways, and what changed since', async () => {
  const r = await publish(s, 'talk-one');
  const h = { 'x-access-token': r.previewToken };
  const fb = (await s.guest('POST', `/api/preview/${r.id}/feedback`, { name: 'علی', message: 'شماره غرفه غلط است', part: 'booth', revision: r.revision }, h)).json.feedback[0];
  assert.equal(fb.part, 'booth');
  let rec = (await s.admin('GET', `/api/records/${r.id}`)).json;
  assert.equal(rec.manage.stage, 'changes');
  await s.admin('POST', `/api/records/${r.id}/feedback/${fb.id}/reply`, { message: 'درست شد' });
  await s.admin('POST', `/api/records/${r.id}/feedback/${fb.id}`, { resolved: true });
  await s.admin('PUT', `/api/records/${r.id}`, { config: { ...rec.draft, event: { ...rec.draft.event, booth: 'غرفه ۲۰' } }, baseRevision: rec.revision });
  const p = (await s.guest('GET', `/api/preview/${r.id}`, undefined, h)).json;
  assert.deepEqual(p.changes.map((c: any) => [c.label, c.after]), [['شماره سالن و غرفه', 'غرفه ۲۰']]);
  assert.equal(p.feedback[0].replies[0].from, 'studio');
  const back = await s.guest('POST', `/api/preview/${r.id}/feedback/${fb.id}/reply`, { name: 'علی', message: 'هنوز نه' }, h);
  assert.equal(back.json.feedback[0].resolved, false); // an answer opens it again
  rec = (await s.admin('GET', `/api/records/${r.id}`)).json;
  assert.ok(rec.activity.some((a: any) => a.what === 'نظر کارفرما' && a.by === 'علی'));
});

test('publishing can depend on the approval of exactly this version', async () => {
  const c = (await s.admin('POST', '/api/records', { config: sample('gate-one') })).json;
  const { h } = await (await addMember('mina'), login('mina', 'secret-pass-1'));
  await s.admin('PUT', `/api/records/${c.id}/manage`, { requireApproval: true });
  const url = `/api/records/${c.id}/publish`;
  const get = async () => (await s.admin('GET', `/api/records/${c.id}`)).json;
  const pub = async (extra = {}) => s.guest('POST', url, { config: (await get()).draft, ...extra }, h);
  const refused = await pub();
  assert.deepEqual([refused.status, refused.json.code], [403, 'approval']);
  assert.equal((await pub({ skipApproval: true })).status, 403); // administrators only
  const approve = async (revision: number) => s.guest('POST', `/api/preview/${c.id}/feedback`, { approved: true, revision }, { 'x-access-token': c.previewToken });
  const old = (await get()).revision;
  assert.equal((await approve(old)).json.approved, true);
  // Changed after the approval: publishing saves the change but stays closed.
  const changed = { ...(await get()).draft, company: { ...(await get()).draft.company, name: 'نام تازه' } };
  assert.equal((await s.guest('POST', url, { config: changed }, h)).status, 403);
  const now = await get();
  assert.deepEqual([now.draft.company.name, now.approved, now.status], ['نام تازه', false, 'draft']);
  assert.equal((await approve(old)).json.outdated, true);
  assert.equal((await approve(now.revision)).json.approved, true);
  assert.equal((await pub()).status, 200);
  assert.equal((await get()).approved, true); // publishing itself changes nothing the client approved
});

test('templates carry the design, not the company', async () => {
  const r = await publish(s, 'tpl-one', { company: { name: 'شرکت محرمانه' }, texts: { letter: 'شرکت محرمانه شما را به نمایشگاه آزمون دعوت می‌کند' } });
  await s.admin('PUT', `/api/records/${r.id}`, { config: { ...r.draft, layout: 'night' }, baseRevision: r.revision });
  const list = await s.admin('POST', '/api/templates', { recordId: r.id, name: 'شب' });
  assert.equal(list.json[0].config.layout, 'night');
  assert.ok(!list.text.includes('محرمانه') && !list.text.includes('021-12345678'));
  assert.equal((await s.guest('GET', '/api/templates')).status, 403);
  assert.deepEqual((await s.admin('DELETE', `/api/templates/${list.json[0].id}`)).json, []);
});

test('records from earlier versions open, publish and accept guests unchanged', async () => {
  const r = await publish(s, 'old-one');
  await s.guest('POST', '/api/invitations/old-one/rsvp', { name: 'مهمان قدیمی', phone: '09120000009', day: DAYS.start }, { 'x-forwarded-for': '10.9.0.1' });
  // Bring both files back to what the previous version wrote.
  const file = s.file('invitations', `${r.id}.json`);
  const raw = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const k of ['clientToken', 'outreach', 'manage', 'brief', 'createdById', 'updatedBy', 'activity', 'clientSeen']) delete raw[k];
  delete raw.liveRev.outreach;
  for (const c of [raw.draft, raw.published]) (delete c.layout, delete c.after);
  raw.feedback = [{ id: 'abc', at: raw.createdAt, name: 'x', message: '', approved: true, revision: raw.revision, resolved: false }];
  await fs.writeFile(file, JSON.stringify(raw));
  const answers = s.file('rsvp', `${r.id}.json`);
  const list = JSON.parse(await fs.readFile(answers, 'utf8'));
  await fs.writeFile(answers, JSON.stringify(list.map(({ key: _k, ...x }: any) => x)));

  const rec = (await s.admin('GET', `/api/records/${r.id}`)).json;
  assert.deepEqual([rec.status, rec.approved, rec.manage.stage, rec.draft.layout], ['published', true, 'design', 'classic']);
  assert.ok(rec.clientToken.length > 20);
  assert.equal((await s.admin('GET', `/api/records/${r.id}`)).json.clientToken, rec.clientToken); // stays the same without being stored
  const page = (await s.guest('GET', '/api/invitations/old-one')).json;
  assert.deepEqual([page.config.layout, page.config.after.enabled, page.me], ['classic', false, null]);
  assert.equal((await s.admin('GET', `/api/records/${r.id}/rsvps`)).json.length, 1);
  assert.equal((await s.admin('POST', `/api/records/${r.id}/publish`, { config: rec.draft, baseRevision: rec.revision })).status, 200);
  await until(async () => (await s.admin('GET', '/api/records')).json.find((x: any) => x.id === r.id).rsvps === 1);
});
