// Passenger may run several copies of the app on one data folder.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { publish, sample, startServer, type Server } from './helpers';

let a: Server;
let b: Server;
before(async () => {
  a = await startServer();
  b = await startServer({ data: a.dir });
});
after(() => Promise.all([a?.stop(), b?.stop()]));

test('no confirmation is lost when two processes write at once', async () => {
  const { id } = await publish(a, 'shared-one');
  const replies = await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).guest('POST', '/api/invitations/shared-one/rsvp', { name: `مهمان ${i}` })));
  assert.deepEqual([...new Set(replies.map(r => r.status))], [201]);
  assert.equal((await a.admin('GET', `/api/records/${id}/rsvps`)).json.length, 30);
});

test('a change made in one process is visible in the other right away', async () => {
  const { id } = await publish(a, 'shared-two');
  assert.equal((await b.guest('GET', '/shared-two')).status, 200);
  await b.admin('POST', `/api/records/${id}/unpublish`);
  assert.equal((await a.guest('GET', '/api/invitations/shared-two')).status, 404);
});

test('two processes never give out the same address', async () => {
  const made = await Promise.all([a, b, a, b].map(s => s.admin('POST', '/api/records', { config: sample('wanted-one') })));
  assert.equal(made.filter(r => r.json.draft.slug === 'wanted-one').length, 1);
});

test('visits counted by both processes add up', async () => {
  const { id } = await publish(a, 'shared-three');
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).guest('POST', '/api/invitations/shared-three/event', { type: 'view' })));
  await new Promise(r => setTimeout(r, 5500)); // (each process writes its counts every 5 seconds)
  assert.equal((await a.admin('GET', `/api/records/${id}/stats`)).json.totals.view, 20);
});
