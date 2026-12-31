// Studio members: personal accounts next to the main admin password (which always keeps working,
// so nobody can lock the studio out). Sessions are signed, not stored; changing a password,
// a role or switching a member off ends all sessions of that member at once.

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { PASSWORD_MIN, ROLES, USERNAME_RE, type Member, type Role } from '../src/shared/project';
import { formatMobile } from '../src/shared/notify';
import { DamagedFileError, readJson, writeJson } from './store';

interface StoredMember extends Member {
  salt: string;
  hash: string;
  /** Part of every session token: raising it ends the sessions */
  rev: number;
}

const scrypt = promisify(crypto.scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;
const hashOf = async (password: string, salt: string) => (await scrypt(password.normalize('NFKC'), salt, 32)).toString('hex');
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const SESSION_MS = 30 * 86_400_000;
const MAX_MEMBERS = 100;

export type TeamResult = { member: Member } | { error: string; status?: number };

export function createTeam(opts: { file: string; withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>; secret: () => string; sig: (file: string) => Promise<string> }) {
  let cache: { sig: string; list: StoredMember[] } | null = null;

  async function read(): Promise<StoredMember[]> {
    const sig = await opts.sig(opts.file);
    if (cache?.sig === sig) return cache.list;
    const raw = await readJson<{ members?: StoredMember[] }>(opts.file);
    cache = { sig, list: Array.isArray(raw?.members) ? raw.members : [] };
    return cache.list;
  }
  const write = (members: StoredMember[]) => writeJson(opts.file, { members }, { mode: 0o600 });
  const view = ({ id, name, username, role, mobile, active, createdAt }: StoredMember): Member => ({ id, name, username, role, mobile, active, createdAt });

  const sign = (text: string) => crypto.createHmac('sha256', opts.secret()).update(`session:${text}`).digest('hex').slice(0, 40);
  function tokenFor(m: StoredMember) {
    const body = `${m.id}.${m.rev}.${Date.now() + SESSION_MS}`;
    return `${body}.${sign(body)}`;
  }

  /** Member behind a session token, or null. */
  async function fromSession(token: string): Promise<Member | null> {
    const at = token.lastIndexOf('.');
    if (at < 0 || !opts.secret() || !same(token.slice(at + 1), sign(token.slice(0, at)))) return null;
    const [id, rev, until] = token.slice(0, at).split('.');
    if (Number(until) < Date.now()) return null;
    const m = (await read().catch(e => {
      if (e instanceof DamagedFileError) return []; // members can't sign in, the main password still works
      throw e;
    })).find(x => x.id === id);
    return m?.active && m.rev === Number(rev) ? view(m) : null;
  }

  async function login(username: string, password: string): Promise<{ token: string; member: Member } | null> {
    const m = (await read()).find(x => x.username === username.trim().toLowerCase() && x.active);
    // The same work for unknown names, so response times don't reveal who has an account.
    const given = await hashOf(password, m?.salt ?? 'no-such-member');
    return m && same(given, m.hash) ? { token: tokenFor(m), member: view(m) } : null;
  }

  function check(input: any, list: StoredMember[], id: string): { error: string } | Pick<Member, 'name' | 'username' | 'role' | 'mobile' | 'active'> {
    const name = String(input?.name ?? '').trim().slice(0, 60);
    const username = String(input?.username ?? '').trim().toLowerCase();
    const mobile = String(input?.mobile ?? '').trim();
    if (!name) return { error: 'نام عضو وارد نشده است.' };
    if (!USERNAME_RE.test(username)) return { error: 'نام کاربری باید ۳ تا ۳۱ حرف انگلیسی کوچک، عدد، نقطه یا خط تیره باشد.' };
    if (list.some(m => m.username === username && m.id !== id)) return { error: 'این نام کاربری قبلاً استفاده شده است.' };
    if (mobile && !formatMobile(mobile, 'local')) return { error: 'شماره موبایل معتبر نیست.' };
    return { name, username, role: (input?.role in ROLES ? input.role : 'designer') as Role, mobile: formatMobile(mobile, 'local'), active: input?.active !== false };
  }
  const badPassword = (p: unknown) => (typeof p !== 'string' || p.length < PASSWORD_MIN ? `رمز باید حداقل ${PASSWORD_MIN.toLocaleString('fa-IR')} نویسه باشد.` : '');

  /** Create (id '') or change a member. An empty password keeps the current one. */
  const save = (id: string, input: any) =>
    opts.withLock('team', async (): Promise<TeamResult> => {
      const list = [...(await read())];
      const i = list.findIndex(m => m.id === id);
      if (id && i < 0) return { error: 'این عضو پیدا نشد.', status: 404 };
      if (!id && list.length >= MAX_MEMBERS) return { error: 'تعداد اعضا به سقف رسیده است.' };
      const fields = check(input, list, id);
      if ('error' in fields) return fields;
      const old = list[i];
      let secret = old && { salt: old.salt, hash: old.hash };
      if (!old || input?.password) {
        const bad = badPassword(input?.password);
        if (bad) return { error: bad };
        const salt = crypto.randomBytes(16).toString('hex');
        secret = { salt, hash: await hashOf(input.password, salt) };
      }
      const ends = !old || secret.hash !== old.hash || fields.role !== old.role || !fields.active;
      const next: StoredMember = { id: old?.id ?? `m${crypto.randomBytes(5).toString('hex')}`, createdAt: old?.createdAt ?? new Date().toISOString(), ...fields, ...secret, rev: (old?.rev ?? 0) + (ends ? 1 : 0) };
      if (old) list[i] = next;
      else list.push(next);
      await write(list);
      return { member: view(next) };
    });

  const remove = (id: string) =>
    opts.withLock('team', async () => {
      const list = await read();
      if (!list.some(m => m.id === id)) return false;
      await write(list.filter(m => m.id !== id));
      return true;
    });

  /** A member changes their own password; returns a new session, the others end. */
  const changePassword = (id: string, current: string, next: string) =>
    opts.withLock('team', async (): Promise<{ token: string } | { error: string }> => {
      const list = [...(await read())];
      const i = list.findIndex(m => m.id === id);
      if (i < 0 || !same(await hashOf(current, list[i].salt), list[i].hash)) return { error: 'رمز فعلی نادرست است.' };
      const bad = badPassword(next);
      if (bad) return { error: bad };
      const salt = crypto.randomBytes(16).toString('hex');
      list[i] = { ...list[i], salt, hash: await hashOf(next, salt), rev: list[i].rev + 1 };
      await write(list);
      return { token: tokenFor(list[i]) };
    });

  return { fromSession, login, save, remove, changePassword, list: async () => (await read()).map(view) };
}
