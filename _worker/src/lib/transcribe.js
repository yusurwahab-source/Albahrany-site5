// Speech to text for one thing only: transcribeRecording() turns a recording that a person dictates to the
// company brain into text for them to check and send (workspace-hq.js; off by default, HQ_DICTATION). It
// is asked for each time and stores nothing. Voice messages in the project chats, starred or not, are
// never transcribed.
//
// Engine: Cloudflare Workers AI, @cf/openai/whisper-large-v3-turbo, called through the Worker's AI
// binding (no key, no other provider). The Worker does no decoding. Checked 2026-12-12: it decodes WebM/Opus (also the
// duration-less WebM that browsers record), MP4/AAC (also fragmented), Ogg/Opus and MP3. Cloudflare
// states zero data retention and no training for Workers AI inference. Price $0.000513 per audio
// minute (46.63 neurons); the free allocation is 10,000 neurons a day (about 200 minutes).
// The language is detected, not forced: forcing "ar" on speech that is not Arabic makes Whisper
// invent text, so results in another language or with low confidence are marked uncertain.
import { aiConfig, monthSpent, logUsage, baghdadDay } from './ai.js';

export const STT_MODEL = '@cf/openai/whisper-large-v3-turbo';
const MICROS_PER_MINUTE = 513;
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

async function runModel(env, obj, type) {
  // the local test environment may point at a stand-in server instead of Workers AI
  if (env.ENVIRONMENT === 'test' && env.STT_TEST_URL) {
    const res = await fetch(env.STT_TEST_URL, { method: 'POST', body: obj.body, headers: { 'Content-Type': type } });
    if (!res.ok) throw Object.assign(new Error('stt ' + res.status), { code: 'stt_http_' + res.status });
    return res.json();
  }
  return env.AI.run(STT_MODEL, { audio: { body: obj.body, contentType: type }, vad_filter: true });
}

/**
 * One dictated recording -> { text, uncertain }, or { error, status }. Within the daily minutes and
 * the monthly budget; neither the recording nor its text is stored or logged.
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
