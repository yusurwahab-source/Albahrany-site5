// Transcription evaluation (brief section 5, item 4): Iraqi dialect, mixed Arabic-English, engineering
// terms, quantities, equipment names and USD prices. It runs the production code path
// (src/lib/transcribe.js, Workers AI Whisper) on real recordings and scores the transcripts against the
// fixed sentences in test/stt-eval/sentences.json.
//
// Recordings: one file per sentence, named by its id: s01.m4a, s02.webm, ... (WebM/Opus, MP4/AAC, Ogg,
// MP3 — what phones and the workspace record). A staff member reads each sentence naturally, as they
// would speak on site. See test/stt-eval/README.md.
//
//   node _worker/scripts/stt-eval.mjs --dir D:/stt-recordings [--out .webdev-studio/stt-eval]
//
// It starts a throwaway local Worker (local D1 and R2, nothing online changes), loads the recordings as
// starred voice messages, and lets the daily job transcribe them. Workers AI is always remote: it uses
// the Wrangler login and counts toward the account's free daily allowance (about 0.05 US cents a minute
// beyond it). Recordings and transcripts stay on this computer; keep the output outside the repository.
import { readdirSync, statSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve, extname, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startWorker } from '../test/helpers.mjs';
import { scoreAll } from '../test/stt-eval/score.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const dir = opt('dir');
if (!dir) { console.error('usage: node _worker/scripts/stt-eval.mjs --dir <folder of recordings named s01.m4a ...> [--out <folder>]'); process.exit(2); }
const out = resolve(opt('out', '.webdev-studio/stt-eval'));
const { sentences } = JSON.parse(readFileSync(new URL('../test/stt-eval/sentences.json', import.meta.url), 'utf8'));
const ids = new Set(sentences.map((s) => s.id));
const TYPES = { '.webm': 'audio/webm', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg' };

const files = readdirSync(dir).filter((f) => ids.has(basename(f, extname(f)).toLowerCase()) && TYPES[extname(f).toLowerCase()]).sort();
if (!files.length) { console.error('no recordings named like s01.m4a in ' + dir); process.exit(2); }
// length: ffprobe when installed, else an estimate from the size (the daily limit only needs a rough figure)
function durationMs(file) {
  try {
    const s = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    return Math.round(parseFloat(s) * 1000) || null;
  } catch (e) { return Math.round((statSync(file).size / 3000) * 1000); } // about 24 kbit/s
}

console.log('transcribing', files.length, 'recording(s) with Workers AI through the workspace code...');
const w = await startWorker({ scheduled: true, extraEnv: ['STT_DAILY_MINUTES=240', 'AI_MONTHLY_BUDGET_USD=2'] });
const q = (sql) => JSON.parse(w.sql(sql))[0].results;
try {
  const now = new Date().toISOString();
  w.sql(`INSERT INTO ws_folders (id, parent_id, name, created_at, created_by) VALUES (1, NULL, 'تقييم التفريغ', '${now}', 'stt-eval@local')`);
  const msgOf = {};
  files.forEach((f, i) => {
    const id = basename(f, extname(f)).toLowerCase(), ext = extname(f).toLowerCase(), path = join(dir, f), key = 'chat-kept/stt-eval-' + id + ext;
    w.r2put(key, path);
    const ms = durationMs(path);
    w.sql(`INSERT INTO ws_chat (project_id, rev, author, text, created_at, expires_at, important_by, important_at, audio_key, audio_type, audio_size, audio_ms)
      VALUES (1, ${i + 1}, 'stt-eval@local', '', '${now}', NULL, 'stt-eval@local', '${now}', '${key}', '${TYPES[ext]}', ${statSync(path).size}, ${ms || 'NULL'})`);
    msgOf[q('SELECT MAX(id) id FROM ws_chat')[0].id] = id;
  });
  // the daily job transcribes up to 20 a run (no Claude key here, so it makes no report and runs again)
  for (let run = 0; run < Math.ceil(files.length / 20) + 2; run++) {
    await fetch(w.base + '/__scheduled?cron=0+3+*+*+*');
    const left = q("SELECT COUNT(*) n FROM ws_chat c LEFT JOIN ws_voice_transcripts v ON v.message_id = c.id WHERE v.status IS NULL OR v.status != 'done'")[0].n;
    if (!left) break;
  }
  const results = {};
  for (const r of q('SELECT message_id, status, text, language, language_prob, uncertain, error FROM ws_voice_transcripts')) {
    if (r.status === 'done') results[msgOf[r.message_id]] = { text: r.text, language: r.language, uncertain: !!r.uncertain };
    else console.error('failed:', msgOf[r.message_id], r.error);
  }
  const report = scoreAll(sentences, results);
  const pct = (x) => (x == null ? '—' : (x * 100).toFixed(0) + '%');
  const day = now.slice(0, 10);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'stt-eval-' + day + '.json'), JSON.stringify(report, null, 1));
  let md = `# تقييم التفريغ الصوتي — ${day}\n\nModel: @cf/openai/whisper-large-v3-turbo · ${report.n} of ${report.of} sentences\n\n`
    + `| Measure | Result |\n|---|---|\n| Key terms heard (main measure) | ${pct(report.term_recall)} |\n| Character error rate | ${pct(report.cer)} |\n`
    + `| Word error rate (indicative: dialect vs standard spelling) | ${pct(report.wer)} |\n| Marked uncertain | ${report.uncertain} |\n| Detected as not Arabic | ${report.not_arabic} |\n\n`
    + '## By kind\n\n| Kind | Sentences | Key terms heard | CER |\n|---|---|---|---|\n'
    + Object.entries(report.by_tag).map(([k, v]) => `| ${k} | ${v.n} | ${pct(v.term_recall)} | ${pct(v.cer)} |`).join('\n')
    + '\n\n## Sentences\n\n' + report.rows.map((r) => `- **${r.id}** ${r.heard}/${r.terms} terms${r.uncertain ? ' · uncertain' : ''}${r.language && r.language !== 'ar' ? ' · ' + r.language : ''}\n  - said: ${r.ref}\n  - heard: ${r.hyp}${r.missed.length ? '\n  - missed: ' + r.missed.join('، ') : ''}`).join('\n') + '\n';
  writeFileSync(join(out, 'stt-eval-' + day + '.md'), md);
  console.log(`\n${report.n}/${report.of} transcribed · key terms heard ${pct(report.term_recall)} · CER ${pct(report.cer)} · WER ${pct(report.wer)} · uncertain ${report.uncertain}`);
  console.log('report: ' + join(out, 'stt-eval-' + day + '.md'));
} finally {
  w.stop();
}
