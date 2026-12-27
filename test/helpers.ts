// Runs the built server (dist-server/server.cjs) on a free port with a throw-away data folder.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
export const PASSWORD = 'Test-Pass-12345';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

export const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'invite-test-'));

export interface Reply {
  status: number;
  text: string;
  json: any;
  headers: Headers;
}

/** Start a server. Pass the data folder of another one to get two processes on the same data. */
export async function startServer({ data, env = {} }: { data?: string; env?: Record<string, string> } = {}) {
  const dir = data ?? (await tempDir());
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/in`;
  const { HTTP_PROXY: _a, HTTPS_PROXY: _b, http_proxy: _c, https_proxy: _d, NODE_USE_ENV_PROXY: _e, ...clean } = process.env;
  const child = spawn(process.execPath, [path.join(ROOT, 'dist-server/server.cjs')], {
    cwd: ROOT,
    env: { ...clean, NODE_ENV: 'production', ADMIN_PASSWORD: PASSWORD, DATA_DIR: dir, PORT: String(port), BASE_PATH: '/in', PUBLIC_URL: 'https://example.test/in', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => (log += d));
  child.stderr.on('data', d => (log += d));
  const exited = new Promise<void>(r => child.once('exit', () => r()));

  const send = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const r = await fetch(base + url, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: r.status, text, json, headers: r.headers };
  };

  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/meta`).then(r => r.ok, () => false)) break;
    if (i > 100 || child.exitCode !== null) throw new Error(`server did not start:\n${log}`);
    await sleep(100);
  }
  return {
    base,
    dir,
    log: () => log,
    /** As an anonymous visitor (or with the given headers) */
    guest: send,
    /** With the admin password */
    admin: (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => send(method, url, body, { 'x-admin-password': PASSWORD, ...headers }),
    stop: async () => {
      child.kill('SIGTERM');
      await exited;
    },
    file: (...p: string[]) => path.join(dir, ...p),
  };
}
export type Server = Awaited<ReturnType<typeof startServer>>;

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Wait until `check` returns something truthy. */
export async function until<T>(check: () => Promise<T> | T, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('condition was not met in time');
    await sleep(100);
  }
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
export const DAYS = { start: day(10), second: day(11), end: day(13), before: day(5) };

/** A complete invitation for an event that starts in ten days. */
export const sample = (slug: string, o: Record<string, any> = {}) => ({
  slug,
  company: { name: 'شرکت آزمون', tagline: 'شعار', ...o.company },
  event: {
    badge: 'دعوتنامه',
    title: 'نمایشگاه آزمون',
    welcomeText: 'به غرفه {company} در {event} خوش آمدید',
    startDate: DAYS.start,
    endDate: DAYS.end,
    startTime: '09:00',
    endTime: '17:00',
    timezone: 'Asia/Tehran',
    dateLabel: 'تاریخ آزمون',
    timeLabel: '۹ تا ۱۷',
    location: 'محل محرمانه',
    booth: 'سالن ۵ غرفه ۱۲',
    ...o.event,
  },
  texts: { letter: 'سلام {guest}', ...o.texts },
  contact: { phone: '021-12345678', email: 'secret@example.com', ...o.contact },
  rsvp: { enabled: true, askPhone: true, askCompany: true, note: '', ...o.rsvp },
  hidden: { logo: true, icon: true, eventLogo: true, video: true, music: true, mapUrl: true, boothMap: true, ...o.hidden },
});

/** Create and publish an invitation. */
export async function publish(s: Server, slug: string, o?: Record<string, any>) {
  const created = await s.admin('POST', '/api/records', { config: sample(slug, o) });
  if (created.status !== 201) throw new Error(created.text);
  const done = await s.admin('POST', `/api/records/${created.json.id}/publish`, { config: created.json.draft, baseRevision: created.json.revision });
  if (done.status !== 200) throw new Error(done.text);
  return { ...done.json, editToken: created.json.editToken } as { id: string; editToken: string; draft: any; revision: number; previewToken: string };
}
