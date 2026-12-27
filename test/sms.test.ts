// SMS queue against a fake panel: 0912…02 fails until the panel is "repaired".
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { publish, startServer, until, type Server } from './helpers';

const GOOD = '09120000001';
const BAD = '09120000002';
let broken = true;
const sent: string[] = [];
const panel = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => (body += d));
  req.on('end', () => {
    const fail = broken && body.includes(BAD);
    sent.push(`${JSON.parse(body).to}:${fail ? 'fail' : 'ok'}`);
    res.statusCode = fail ? 500 : 200;
    res.end(fail ? 'fail' : 'ok');
  });
});

let s: Server;
before(async () => {
  await new Promise<void>(r => panel.listen(0, '127.0.0.1', r));
  s = await startServer();
});
after(async () => {
  await s?.stop();
  panel.close();
});

test('only the failed recipient is retried, and a restart does not lose the message', async () => {
  const { id } = await publish(s, 'sms-one');
  await s.admin('PUT', '/api/settings', {
    sms: { provider: 'custom', dailyLimit: 300, custom: { method: 'POST', url: `http://127.0.0.1:${(panel.address() as AddressInfo).port}/`, headers: 'Content-Type: application/json', bodyType: 'json', body: '{"to":"{to}","text":"{message}"}', perRecipient: true } },
  });
  await s.admin('PUT', `/api/records/${id}/notify`, { notify: { enabled: true, toRep: false, extraNumbers: `${GOOD},${BAD}`, template: 'x {guest}' } });
  await s.guest('POST', '/api/invitations/sms-one/rsvp', { name: 'مهمان' });
  await until(() => sent.includes(`${BAD}:fail`));

  broken = false;
  await s.stop();
  s = await startServer({ data: s.dir });
  await until(() => sent.includes(`${BAD}:ok`), 40_000);
  assert.equal(sent.filter(x => x.startsWith(GOOD)).length, 1);
  await until(async () => (await s.admin('GET', `/api/records/${id}/notify`)).json.log[0].status === 'sent');
  assert.equal((await s.admin('GET', '/api/settings')).json.sentToday, 2);
});
