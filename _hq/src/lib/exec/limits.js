// What a heavy job may ask for: files, network, time. Pure checks, no provider in sight.
import { HttpError } from '../util.js';

export const MAX_FILES = 50;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;       // one file is held in Worker memory at a time
export const VISIBILITY_ORDER = ['shared', 'restricted', 'private'];

const bad = (message) => new HttpError(400, 'bad_request', message);
const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

/** 'none' (default), 'open', or { hosts: ['example.com', '*.example.org'] } -> one stored form. */
export function normalizeNetwork(input) {
  if (input === undefined || input === null || input === 'none') return { mode: 'none' };
  if (input === 'open') return { mode: 'open' };
  if (!Array.isArray(input.hosts) || !input.hosts.length || input.hosts.length > 50) throw bad("network must be 'none', 'open' or { hosts: [...] }");
  const hosts = [...new Set(input.hosts.map((h) => String(h).trim().toLowerCase()))].sort();
  for (const h of hosts) if (!HOST.test(h)) throw bad('not a plain host name: ' + h);
  return { mode: 'hosts', hosts };
}

/** File names come from outside: keep the last path part, no control characters, no marks that turn the reading
 *  direction (they can hide the real extension), never empty. */
export function safeName(name, fallback = 'file') {
  const s = String(name || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').split(/[\\/]/).pop().trim().slice(0, 200).toWellFormed();
  return !s || s === '.' || s === '..' ? fallback : s;
}

export const mostPrivate = (levels) => VISIBILITY_ORDER[Math.max(0, ...levels.map((v) => VISIBILITY_ORDER.indexOf(v)))];

export async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}
