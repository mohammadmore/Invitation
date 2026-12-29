// Installation without any settings: the release's app.js passes DEFAULT_… values, which
// apply only where nothing was configured (cPanel variables or .env always win).

import crypto from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function chooseDataDir(appRoot: string): string {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  const inApp = path.join(appRoot, 'data');
  // An installation that already keeps its data inside the app folder must keep finding it.
  if (existsSync(path.join(inApp, 'invitations'))) return inApp;
  return path.resolve(process.env.DEFAULT_DATA_DIR || inApp);
}

export const PASSWORD_FILE = 'admin-password.txt';

/** e.g. k7mp-x3qa-9wnd-t5hr, without characters that are easy to confuse. */
function newPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => chars[crypto.randomInt(chars.length)]).join('')).join('-');
}

/**
 * Admin password from the first line of admin-password.txt in the (private) data folder. The
 * file is created with a random password on the first start; the owner may change it there.
 */
export function passwordFromFile(dataDir: string): string {
  const file = path.join(dataDir, PASSWORD_FILE);
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '' : '');
  const found = read();
  if (found) return found;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (existsSync(file)) rmSync(file); // emptied by the owner: make a new one
  // Complete before it appears, so two processes starting together end up with the same one.
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmp, `${newPassword()}\n`, { mode: 0o600 });
  try {
    linkSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') writeFileSync(file, readFileSync(tmp), { mode: 0o600 });
  } finally {
    rmSync(tmp, { force: true });
  }
  console.log(`[setup] admin password created in ${file}`);
  return read();
}
