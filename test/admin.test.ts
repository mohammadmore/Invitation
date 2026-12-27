import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { publish, sample, startServer, type Server } from './helpers';

let s: Server;
before(async () => {
  s = await startServer();
});
after(() => s?.stop());

test('restoring from the history returns the version that was chosen', async () => {
  const r = await publish(s, 'hist-one');
  let rev = r.revision;
  const save = async (name: string) => {
    const out = await s.admin('POST', `/api/records/${r.id}/publish`, { config: { ...r.draft, company: { ...r.draft.company, name } }, baseRevision: rev });
    rev = out.json.revision;
  };
  for (const n of ['A', 'B', 'C']) await save(n);
  const shown = (await s.admin('GET', `/api/records/${r.id}/history`)).json as any[];
  await save('D'); // the list on screen is outdated now
  const out = await s.admin('POST', `/api/records/${r.id}/restore`, { id: shown.find(h => h.company === 'B').id });
  assert.equal(out.json.draft.company.name, 'B');
});

test('an outdated tab gets a conflict; the discarded version can be kept in the history', async () => {
  const r = await publish(s, 'conf-one');
  const put = (name: string, baseRevision: number) => s.admin('PUT', `/api/records/${r.id}`, { config: { ...r.draft, company: { ...r.draft.company, name } }, baseRevision });
  assert.equal((await put('first', r.revision)).status, 200);
  const late = await put('second', r.revision);
  assert.deepEqual([late.status, late.json.conflict], [409, true]);
  await s.admin('POST', `/api/records/${r.id}/snapshot`, { config: { ...r.draft, company: { ...r.draft.company, name: 'second' } }, baseRevision: r.revision });
  const history = (await s.admin('GET', `/api/records/${r.id}/history`)).json as any[];
  assert.ok(history.some(h => h.kind === 'conflict' && h.company === 'second'));
});

test('links, SMS and check-in settings: an outdated tab cannot overwrite newer ones', async () => {
  const { id } = await publish(s, 'live-one');
  const url = `/api/records/${id}/tracking`;
  const t = (code: string) => ({ settings: { enabled: true }, reps: [], links: [{ code, label: code, channel: 'website', repId: '', active: true }] });
  const { rev } = (await s.admin('GET', url)).json;
  assert.equal((await s.admin('PUT', url, { tracking: t('aaaa'), baseRev: rev })).status, 200);
  const late = await s.admin('PUT', url, { tracking: t('bbbb'), baseRev: rev });
  assert.deepEqual([late.status, late.json.liveConflict.links[0].code], [409, 'aaaa']);
  assert.deepEqual((await s.admin('GET', url)).json.links.map((l: any) => l.code), ['aaaa']);
  assert.equal((await s.admin('PUT', url, { tracking: t('bbbb'), baseRev: rev, force: true })).status, 200);
});

test('deleted invitations can be restored with their guests, or removed for good', async () => {
  const { id } = await publish(s, 'trash-one');
  await s.guest('POST', '/api/invitations/trash-one/rsvp', { name: 'مهمان' });
  assert.equal((await s.admin('DELETE', `/api/records/${id}`)).status, 200);
  assert.equal((await s.guest('GET', '/api/invitations/trash-one')).status, 404);
  const item = ((await s.admin('GET', '/api/trash')).json as any[]).find(t => t.id === id);
  assert.equal(item.rsvps, 1);
  assert.equal((await s.guest('GET', '/api/trash')).status, 403);
  assert.deepEqual((await s.admin('POST', `/api/trash/${item.key}/restore`)).json, { ok: true, slugLost: false });
  assert.equal((await s.guest('GET', '/api/invitations/trash-one')).status, 200);
  assert.equal((await s.admin('GET', `/api/records/${id}/rsvps`)).json.length, 1);

  // Deleted again, and the address goes to someone else in the meantime
  await s.admin('DELETE', `/api/records/${id}`);
  const other = await publish(s, 'trash-one');
  const again = ((await s.admin('GET', '/api/trash')).json as any[]).find(t => t.id === id);
  assert.equal((await s.admin('POST', `/api/trash/${again.key}/restore`)).json.slugLost, true);
  assert.equal((await s.admin('GET', `/api/records/${other.id}`)).json.publishedSlug, 'trash-one');

  await s.admin('DELETE', `/api/records/${id}`);
  const last = ((await s.admin('GET', '/api/trash')).json as any[]).find(t => t.id === id);
  await s.admin('DELETE', `/api/trash/${last.key}`);
  assert.ok(!((await s.admin('GET', '/api/trash')).json as any[]).some(t => t.id === id));
});

test('one damaged guest list neither breaks the admin list nor gets overwritten', async () => {
  const { id } = await publish(s, 'hurt-one');
  await s.guest('POST', '/api/invitations/hurt-one/rsvp', { name: 'مهمان' });
  const file = s.file('rsvp', `${id}.json`);
  await fs.rm(`${file}.bak`, { force: true });
  await fs.writeFile(file, '[{"id":');
  const list = await s.admin('GET', '/api/records');
  assert.equal(list.status, 200);
  assert.equal(list.json.find((r: any) => r.id === id).damaged, 'rsvps');
  assert.equal((await s.guest('POST', '/api/invitations/hurt-one/rsvp', { name: 'دیگری' })).status, 503);
  assert.equal(await fs.readFile(file, 'utf8'), '[{"id":');
  assert.ok((await s.admin('GET', '/api/health')).json.damaged.length);
});

test('a damaged invitation keeps its address and stays visible to the admin', async () => {
  const { id } = await publish(s, 'hurt-two');
  const file = s.file('invitations', `${id}.json`);
  const text = await fs.readFile(file, 'utf8');
  await fs.rm(`${file}.bak`, { force: true });
  await fs.writeFile(file, text.slice(0, 300));
  assert.equal((await s.admin('GET', '/api/records')).json.find((r: any) => r.id === id).damaged, 'invitation');
  assert.equal((await s.admin('GET', '/api/slug/hurt-two')).json.available, false);
  assert.equal((await s.admin('POST', '/api/records', { config: sample('hurt-two') })).json.slugConflict, true);
  await fs.writeFile(file, text);
  assert.equal((await s.guest('GET', '/api/invitations/hurt-two')).status, 200);
});
