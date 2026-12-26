// Speech to text for voice messages marked important (★), for the workspace assistant.
//
// Policy: an ordinary voice message is never transcribed, analysed or sent to any AI service. Only a
// message whose star is on (expires_at IS NULL) and that has a recording (audio_key) is eligible. Each
// one is transcribed once and the text is reused by every report; a failure is retried at most
// MAX_ATTEMPTS times. Un-marking deletes the transcript (workspace-chat.js); deleting the message
// deletes it too (foreign key, migration 0006).
//
// Separately, transcribeRecording() turns a recording that a person dictates to the company brain into
// text for them to check and send (workspace-hq.js). It is asked for each time and stores nothing.
//
// Engine: Cloudflare Workers AI, @cf/openai/whisper-large-v3-turbo, called through the Worker's AI
// binding (no key, no other provider). The recording is streamed from the private R2 bucket straight
// to the model, so the Worker does no decoding. Checked 2026-12-12: it decodes WebM/Opus (also the
// duration-less WebM that browsers record), MP4/AAC (also fragmented), Ogg/Opus and MP3. Cloudflare
// states zero data retention and no training for Workers AI inference. Price $0.000513 per audio
// minute (46.63 neurons); the free allocation is 10,000 neurons a day (about 200 minutes).
// The language is detected, not forced: forcing "ar" on speech that is not Arabic makes Whisper
// invent text, so results in another language or with low confidence are marked uncertain.
import { aiConfig, monthSpent, logUsage, takeLock, releaseLock, baghdadDay } from './ai.js';
import { nowIso } from './util.js';

export const STT_MODEL = '@cf/openai/whisper-large-v3-turbo';
const MICROS_PER_MINUTE = 513;
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 10 * 60 * 1000;
// lines Whisper is known to produce from silence or noise in Arabic and English
const PHANTOM = /اشتركوا في (ال)?قناة|لا تنسوا الاشتراك|شكرا (لكم )?على المشاهدة|ترجمة نانسي|نشاهد الفيديو|subtitles by|amara\.org|thanks for watching/i;

export function sttConfig(env) {
  const cfg = aiConfig(env);
  const minutes = Number(env.STT_DAILY_MINUTES);
  return {
    available: !!env.AI && !cfg.switchedOff,
    budgetMicros: cfg.budgetMicros,
    dailyMinutes: Number.isFinite(minutes) && minutes >= 0 ? minutes : 60,
  };
}

/** Is a transcript too doubtful to be taken at face value? */
export function isUncertain(r) {
  const info = (r && r.transcription_info) || {};
  const text = String((r && r.text) || '').trim();
  if (!text) return true;
  if (info.language && !['ar', 'en'].includes(info.language)) return true;
  if (typeof info.language_probability === 'number' && info.language_probability < 0.7) return true;
  if (PHANTOM.test(text)) return true;
  const segs = Array.isArray(r.segments) ? r.segments : [];
  if (segs.length) {
    const avg = segs.reduce((s, x) => s + (Number(x.avg_logprob) || 0), 0) / segs.length;
    if (avg < -1) return true;
  }
  return false;
}

async function minutesToday(env) {
  const r = await env.DB.prepare("SELECT COALESCE(SUM(input_tokens), 0) ms FROM ws_ai_usage WHERE kind = 'stt' AND day = ?1").bind(baghdadDay()).first();
  return r.ms / 60000; // for kind 'stt', input_tokens holds the audio length in milliseconds
}

/** Messages that need a transcript: starred, with a recording, never transcribed (or failed, retry due). */
async function eligible(env, projectIds, limit) {
  const retryBefore = new Date(Date.now() - RETRY_AFTER_MS).toISOString();
  const rows = await env.DB.prepare(`SELECT c.id, c.project_id, c.audio_ms FROM ws_chat c
      LEFT JOIN ws_voice_transcripts v ON v.message_id = c.id
      WHERE c.expires_at IS NULL AND c.audio_key IS NOT NULL
        AND (v.message_id IS NULL OR (v.status = 'failed' AND v.attempts < ?1 AND v.updated_at < ?2))
        AND (?3 IS NULL OR c.project_id IN (SELECT value FROM json_each(?3)))
      ORDER BY c.id LIMIT ?4`)
    .bind(MAX_ATTEMPTS, retryBefore, projectIds ? JSON.stringify([...projectIds]) : null, limit).all();
  return rows.results;
}

async function runModel(env, obj, type) {
  // the local test environment may point at a stand-in server instead of Workers AI
  if (env.ENVIRONMENT === 'test' && env.STT_TEST_URL) {
    const res = await fetch(env.STT_TEST_URL, { method: 'POST', body: obj.body, headers: { 'Content-Type': type } });
    if (!res.ok) throw Object.assign(new Error('stt ' + res.status), { code: 'stt_http_' + res.status });
    return res.json();
  }
  return env.AI.run(STT_MODEL, { audio: { body: obj.body, contentType: type }, vad_filter: true });
}

async function saveFailure(env, m, code) {
  const t = nowIso();
  await env.DB.prepare(`INSERT INTO ws_voice_transcripts (message_id, project_id, status, attempts, error, model, created_at, updated_at)
      SELECT ?1, ?2, 'failed', 1, ?3, ?4, ?5, ?5 WHERE EXISTS (SELECT 1 FROM ws_chat WHERE id = ?1 AND expires_at IS NULL AND audio_key IS NOT NULL)
      ON CONFLICT (message_id) DO UPDATE SET status = 'failed', attempts = attempts + 1, error = ?3, updated_at = ?5`)
    .bind(m.id, m.project_id, code, STT_MODEL, t).run();
}

/** Transcribes one eligible message. Returns 'done', 'skipped' or an error code. */
async function transcribeOne(env, m) {
  const lock = 'stt:' + m.id;
  const tok = await takeLock(env, lock);
  if (!tok) return 'skipped';
  try {
    // read it again inside the lock: still starred? still the same recording (it moves on star/unstar)?
    const cur = await env.DB.prepare('SELECT c.audio_key, c.audio_type, c.audio_ms, v.status FROM ws_chat c LEFT JOIN ws_voice_transcripts v ON v.message_id = c.id WHERE c.id = ?1 AND c.expires_at IS NULL AND c.audio_key IS NOT NULL')
      .bind(m.id).first();
    if (!cur || cur.status === 'done') return 'skipped';
    const obj = await env.WS.get(cur.audio_key);
    if (!obj) { await saveFailure(env, m, 'no_recording'); return 'no_recording'; }
    const type = cur.audio_type || (obj.httpMetadata && obj.httpMetadata.contentType) || 'audio/webm';
    const audioMs = cur.audio_ms || 0;
    let r;
    try {
      r = await runModel(env, obj, type);
    } catch (e) {
      const code = (e && e.code) || 'stt_error';
      console.error('stt', m.id, code, e && e.message ? String(e.message).slice(0, 120) : ''); // never the audio or the text
      await logUsage(env, { kind: 'stt', actor: 'transcribe', model: STT_MODEL, input: 0, cost: 0, outcome: code });
      await saveFailure(env, m, code);
      return code;
    }
    const info = r.transcription_info || {};
    const ms = audioMs || Math.round((Number(info.duration) || 0) * 1000);
    await logUsage(env, { kind: 'stt', actor: 'transcribe', model: STT_MODEL, input: ms, cost: Math.ceil((ms / 60000) * MICROS_PER_MINUTE), outcome: 'ok' });
    const t = nowIso();
    // stored only if the message is still starred at this moment
    await env.DB.prepare(`INSERT INTO ws_voice_transcripts (message_id, project_id, status, text, language, language_prob, uncertain, audio_ms, model, attempts, created_at, updated_at)
        SELECT ?1, ?2, 'done', ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?9 WHERE EXISTS (SELECT 1 FROM ws_chat WHERE id = ?1 AND expires_at IS NULL AND audio_key IS NOT NULL)
        ON CONFLICT (message_id) DO UPDATE SET status = 'done', text = ?3, language = ?4, language_prob = ?5, uncertain = ?6, audio_ms = ?7, model = ?8, attempts = attempts + 1, error = NULL, updated_at = ?9`)
      .bind(m.id, m.project_id, String(r.text || '').trim().slice(0, 8000), info.language || null,
        typeof info.language_probability === 'number' ? info.language_probability : null, isUncertain(r) ? 1 : 0, ms, STT_MODEL, t).run();
    return 'done';
  } finally {
    await releaseLock(env, lock, tok);
  }
}

/**
 * Transcribes the starred voice messages that have no transcript yet, oldest first, at most `limit`
 * (a report waits for them). projectIds limits it to those projects. Never throws: a report must still
 * be made when speech to text is unavailable; such messages are then listed as not transcribed yet.
 */
export async function transcribePending(env, { projectIds = null, limit = 3 } = {}) {
  const out = { done: 0, failed: 0 };
  try {
    const cfg = sttConfig(env);
    if (!cfg.available) return out;
    const list = await eligible(env, projectIds, limit);
    if (!list.length) return out;
    let minutes = await minutesToday(env);
    const spent = await monthSpent(env);
    let micros = spent.micros;
    for (const m of list) {
      const est = Math.ceil(((m.audio_ms || 60000) / 60000) * MICROS_PER_MINUTE);
      if (minutes + (m.audio_ms || 60000) / 60000 > cfg.dailyMinutes || micros + est > cfg.budgetMicros) break;
      const res = await transcribeOne(env, m);
      if (res === 'done') { out.done++; minutes += (m.audio_ms || 0) / 60000; micros += est; } else if (res !== 'skipped') out.failed++;
    }
  } catch (e) {
    console.error('stt batch', e && e.message ? String(e.message).slice(0, 120) : '');
  }
  return out;
}

/**
 * One dictated recording -> { text, uncertain }, or { error, status }. Same daily minutes and monthly
 * budget as the saved messages; neither the recording nor its text is stored or logged.
 */
export async function transcribeRecording(env, { bytes, type, ms, actor }) {
  const cfg = sttConfig(env);
  if (!cfg.available && !(env.ENVIRONMENT === 'test' && env.STT_TEST_URL)) return { error: 'stt_off', status: 503 };
  const cost = Math.ceil((ms / 60000) * MICROS_PER_MINUTE);
  if ((await minutesToday(env)) + ms / 60000 > cfg.dailyMinutes) return { error: 'stt_limit', status: 429 };
  if ((await monthSpent(env)).micros + cost > cfg.budgetMicros) return { error: 'stt_limit', status: 429 };
  let r;
  try {
    r = await runModel(env, { body: new Response(bytes).body }, type);
  } catch (e) {
    console.error('stt dictation', (e && e.code) || 'stt_error');
    await logUsage(env, { kind: 'stt', actor, model: STT_MODEL, input: 0, cost: 0, outcome: (e && e.code) || 'stt_error' });
    return { error: 'stt_failed', status: 502 };
  }
  await logUsage(env, { kind: 'stt', actor, model: STT_MODEL, input: ms, cost, outcome: 'ok' });
  const text = String((r && r.text) || '').trim().slice(0, 4000);
  if (!text || PHANTOM.test(text)) return { error: 'stt_empty', status: 422 };
  return { text, uncertain: isUncertain(r) };
}
