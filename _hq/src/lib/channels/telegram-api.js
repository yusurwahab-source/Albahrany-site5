// The only place that talks to Telegram. Errors never carry the URL, because it contains the token.
export const TEXT_LIMIT = 4096;
export const DOWNLOAD_LIMIT = 20 * 1024 * 1024;   // Bot API getFile
export const UPLOAD_LIMIT = 50 * 1024 * 1024;
const BASE = 'https://api.telegram.org';

export class TelegramError extends Error {
  constructor(method, code, description, parameters = {}) {
    super(`telegram ${method}: ${code || 'network'} ${description}`);
    this.code = code;                             // 0 = no answer from Telegram
    this.retryAfter = parameters.retry_after || 0;
    this.migrateTo = parameters.migrate_to_chat_id || null;
    this.permanent = code >= 400 && code < 500 && code !== 429 && !this.migrateTo;
  }
}

export function telegram(env, fetchImpl = (...a) => fetch(...a)) {
  const token = env.TELEGRAM_BOT_TOKEN;
  async function request(method, url, init) {
    try { return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60000) }); }
    catch { throw new TelegramError(method, 0, 'no answer'); }
  }
  async function call(method, payload) {
    const form = payload instanceof FormData;
    const res = await request(method, `${BASE}/bot${token}/${method}`, { method: 'POST', body: form ? payload : JSON.stringify(payload), headers: form ? {} : { 'Content-Type': 'application/json' } });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) throw new TelegramError(method, data?.error_code || res.status, data?.description || 'unreadable answer', data?.parameters);
    return data.result;
  }
  async function download(fileId) {
    const file = await call('getFile', { file_id: fileId });
    const res = await request('download', `${BASE}/file/bot${token}/${file.file_path}`);
    if (!res.ok) throw new TelegramError('download', res.status, 'file not available');
    return new Uint8Array(await res.arrayBuffer());
  }
  return { call, download };
}

/** The bot's own numeric id is the part of the token before the colon. */
export const botId = (env) => Number(String(env.TELEGRAM_BOT_TOKEN || '').split(':')[0]) || 0;
