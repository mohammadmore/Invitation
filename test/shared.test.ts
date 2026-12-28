import assert from 'node:assert/strict';
import test from 'node:test';
import { newTicketCode, ticketFromScan } from '../src/shared/checkin';
import { fillPlaceholders, publicVersion, sanitizeInvitation } from '../src/shared/invitation';
import { maskSmsSettings, sanitizeSmsSettings, SECRET_MASK, smsParts } from '../src/shared/notify';
import { isRealDate, phoneKey, searchKey, smsSafeName } from '../src/shared/text';
import { emptyTracking, MAX_LINKS, repOfLinkOn, sanitizeTracking, withLinkOwners } from '../src/shared/tracking';
import { vcardContent } from '../src/shared/vcard';
import { sample } from './helpers';

const config = (o?: Record<string, any>) => sanitizeInvitation(sample('unit-one', o));

test('search ignores Arabic/Persian letter variants, digits and spacing', () => {
  assert.equal(searchKey('علي كريمي'), searchKey('علی کریمی'));
  assert.equal(searchKey('می‌نا ۱۲'), searchKey('مينا 12'));
  assert.equal(phoneKey('+98 912 000 0001'), phoneKey('۰۹۱۲۰۰۰۰۰۰۱'));
  assert.equal(phoneKey('00989120000001'), '9120000001');
});

test('dates must exist in the calendar', () => {
  assert.ok(isRealDate('2028-02-29'));
  for (const bad of ['2027-02-29', '2026-99-99', '2026-1-1', '', undefined, null]) assert.equal(isRealDate(bad), false);
});

test('a guest name cannot smuggle a link or number into an SMS', () => {
  const name = smsSafeName('علی https://evil.example/x 09120000001');
  assert.ok(!/[\d/:]/.test(name) && !name.includes('evil.example'));
  assert.equal(smsSafeName('دکتر مینا رضایی'), 'دکتر مینا رضایی');
});

test('placeholders are filled once: a value that looks like one stays as typed', () => {
  const c = config({ company: { name: 'A {event} $& B' } });
  assert.equal(fillPlaceholders('{company}/{guest}', c, '{company}'), 'A {event} $& B/{company}');
});

test('hidden items never reach the public version', () => {
  const pub = JSON.stringify(publicVersion(config({ hidden: { location: true, booth: true, date: true, time: true, contact: true } })));
  for (const secret of ['محل محرمانه', 'غرفه ۱۲', 'تاریخ آزمون', 'secret@example.com', '12345678']) assert.ok(!pub.includes(secret), secret);
  assert.ok(JSON.stringify(publicVersion(config())).includes('محل محرمانه'));
});

test('ticket codes: read from links, typed text and Persian digits; anything else is refused', () => {
  const code = newTicketCode(new Set());
  assert.equal(ticketFromScan(`https://example.test/in/my-slug/t/${code}`), code);
  assert.equal(ticketFromScan(` ${code.toLowerCase()} `), code);
  assert.equal(ticketFromScan('ABCD۲۳۴۵'), 'ABCD2345');
  for (const bad of ['https://example.com/', 'سلام', '1234', '']) assert.equal(ticketFromScan(bad), '');
});

test('links: reserved names are refused and the number is limited', () => {
  const link = (code: string) => ({ code, label: code, channel: 'website', repId: '', active: true });
  const t = sanitizeTracking({ settings: { enabled: true }, reps: [], links: [link('constructor'), link('prototype'), link('good')] });
  assert.deepEqual(t.links.map(l => l.code), ['good']);
  assert.equal(sanitizeTracking({ links: Array.from({ length: MAX_LINKS + 5 }, (_, i) => link(`l${i}`)) }).links.length, MAX_LINKS);
});

test('a link that moves to another rep keeps its history with the first one', () => {
  const rep = (id: string) => ({ id, name: id, title: '', phone: '', whatsapp: '', email: '', photo: '', reportToken: 'x'.repeat(32) });
  const base = { ...emptyTracking(), reps: [rep('rep-a'), rep('rep-b')] as any };
  const link = { code: 'aaaa', label: '', channel: 'website' as const, repId: 'rep-a', active: true } as any;
  const before = { ...base, links: [link] };
  const after = withLinkOwners({ ...base, links: [{ ...link, repId: 'rep-b' }] }, before, '2027-01-10');
  assert.equal(repOfLinkOn(after.links[0], '2027-01-05'), 'rep-a');
  assert.equal(repOfLinkOn(after.links[0], '2027-01-12'), 'rep-b');
});

test('SMS parts are counted like the operators do', () => {
  assert.equal(smsParts('x'.repeat(70)), 1);
  assert.equal(smsParts('x'.repeat(71)), 2);
  assert.equal(smsParts('x'.repeat(134)), 2);
  assert.equal(smsParts('x'.repeat(135)), 3);
});

test('SMS keys are masked for the browser, survive a save and can be cleared', () => {
  const stored = sanitizeSmsSettings({ provider: 'kavenegar', apiKey: 'my-secret-key-123456', sender: '1000' });
  const shown = maskSmsSettings(stored);
  assert.ok(shown.apiKey.includes(SECRET_MASK) && !JSON.stringify(shown).includes('my-secret-key'));
  assert.equal(sanitizeSmsSettings(shown, stored).apiKey, 'my-secret-key-123456');
  assert.equal(sanitizeSmsSettings({ ...shown, clear: ['apiKey'] }, stored).apiKey, '');
  // The key of one panel is never sent to another one.
  assert.ok(!JSON.stringify(sanitizeSmsSettings({ ...shown, provider: 'smsir' }, stored)).includes('my-secret-key'));
});

test('vCards contain the mandatory N field', () => {
  assert.match(vcardContent(config()), /\r\nN[:;]/);
});
