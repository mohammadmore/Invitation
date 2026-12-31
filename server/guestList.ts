// Guest lists (one file per invitation) and the state of the messages sent to each guest.

import path from 'node:path';
import crypto from 'node:crypto';
import { DamagedFileError, readJson, writeJson } from './store';
import { newTicketCode } from '../src/shared/checkin';
import { guestKey, MAX_GUESTS, type Answer, type Guest, type GuestInput, type GuestView, type MessageKind, type Sent } from '../src/shared/guests';
import { phoneKey } from '../src/shared/text';
import { attending, type Rsvp } from './types';

/** Opening the same link again within this time counts as one visit. */
const OPEN_GAP_MS = 5 * 60_000;
/** The SMS queue gives up after six hours; a message still "pending" later than this was lost in a crash. */
const PENDING_MAX_MS = 7 * 3_600_000;

export function createGuestLists(opts: { dir: string; withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>; exists: (id: string) => Promise<boolean> }) {
  const fileOf = (id: string) => path.join(opts.dir, `${id}.json`);

  async function read(id: string): Promise<Guest[]> {
    const list = await readJson<Guest[]>(fileOf(id));
    if (!list) return [];
    if (!Array.isArray(list)) throw new DamagedFileError(fileOf(id));
    return list;
  }

  /** Read-modify-write; nothing is written when `fn` returns false. */
  const update = <T>(id: string, fn: (list: Guest[]) => T | false): Promise<T | false> =>
    opts.withLock(`guests-${id}`, async () => {
      const list = await read(id);
      const out = fn(list);
      if (out === false || !(await opts.exists(id))) return false;
      await writeJson(fileOf(id), list, { pretty: false });
      return out;
    });

  /** Add people; those already on the list are skipped (a missing phone number is filled in). */
  const add = (id: string, people: GuestInput[], by: string, link: string) =>
    update(id, list => {
      const known = new Map(list.map(g => [guestKey(g), g]));
      const byName = new Map(list.filter(g => !g.phone).map(g => [guestKey({ ...g, phone: '' }), g]));
      const codes = new Set(list.map(g => g.code));
      let added = 0;
      let skipped = 0;
      let full = 0;
      for (const p of people) {
        const name = p.name.trim();
        if (!name) continue;
        const person = { name, phone: p.phone.trim(), org: p.org.trim() };
        const same = known.get(guestKey(person)) ?? (person.phone ? byName.get(guestKey({ ...person, phone: '' })) : undefined);
        if (same) {
          if (!same.phone && person.phone) same.phone = person.phone;
          skipped++;
          continue;
        }
        if (list.length >= MAX_GUESTS) {
          full++;
          continue;
        }
        const code = newTicketCode(codes);
        codes.add(code);
        const guest: Guest = { id: crypto.randomBytes(6).toString('hex'), code, ...person, link, addedAt: new Date().toISOString(), addedBy: by, opens: 0, firstOpenAt: '', lastOpenAt: '', sent: {} };
        list.push(guest);
        known.set(guestKey(guest), guest);
        added++;
      }
      return { added, skipped, full };
    });

  const byCode = async (id: string, code: string) => (code ? (await read(id)).find(g => g.code === code) : undefined);

  const opened = async (id: string, code: string) => {
    const g = await byCode(id, code);
    if (!g || Date.now() - Date.parse(g.lastOpenAt || '1970') < OPEN_GAP_MS) return;
    await update(id, list => {
      const x = list.find(y => y.code === code);
      if (!x) return false;
      const now = new Date().toISOString();
      x.opens++;
      x.firstOpenAt ||= now;
      x.lastOpenAt = now;
      return true;
    });
  };

  const mark = (id: string, guestIds: Set<string>, kind: MessageKind, sent: Sent) =>
    update(id, list => {
      const hit = list.filter(g => guestIds.has(g.id));
      for (const g of hit) g.sent = { ...g.sent, [kind]: sent };
      return hit.length > 0;
    });

  return { fileOf, read, update, add, byCode, opened, mark };
}

/** The list with each guest's answer, taken from the confirmations (also those made without the personal link). */
export function withAnswers(guests: Guest[], rsvps: Rsvp[]): GuestView[] {
  const byId = new Map<string, Rsvp>();
  const byPhone = new Map<string, Rsvp>();
  for (const r of rsvps) {
    if (r.guestId) byId.set(r.guestId, r);
    else if (phoneKey(r.phone).length > 6) byPhone.set(phoneKey(r.phone), r);
  }
  return guests.map(g => {
    const r = byId.get(g.id) ?? (g.phone ? byPhone.get(phoneKey(g.phone)) : undefined);
    const answer: Answer = !r ? '' : r.checkedInAt ? 'visited' : attending(r) ? 'yes' : 'no';
    const sent = Object.fromEntries(
      Object.entries(g.sent).map(([k, s]) => [k, s.status === 'pending' && Date.now() - Date.parse(s.at) > PENDING_MAX_MS ? { ...s, status: 'failed' as const, detail: 'ارسال ناتمام ماند.' } : s]),
    );
    return { ...g, sent, answer };
  });
}
