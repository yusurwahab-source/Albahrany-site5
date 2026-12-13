// Scoring for the transcription evaluation: Arabic-aware normalisation, word and character error rates,
// and key-term recall (the measure that matters most: names, numbers, equipment and prices).
// Word error rate against a dialect reference is only indicative: Whisper often writes dialect words in
// standard spelling, so a correct transcript can still differ word by word.

const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g; // harakat, tanween, tatweel
const MAP = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ؤ': 'و', 'ئ': 'ي', 'چ': 'ج', 'گ': 'ك', 'ڤ': 'ف', 'پ': 'ب', 'ک': 'ك', 'ی': 'ي' };

export function normalise(s) {
  return String(s || '')
    .replace(DIACRITICS, '')
    .replace(/[أإآٱىةؤئچگڤپکی]/g, (c) => MAP[c])
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Arabic-Indic digits
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.').replace(/٪/g, '%').replace(/،/g, ',')
    .toLowerCase()
    .replace(/(\d)[,٬](\d{3})/g, '$1$2') // 120,000 → 120000
    .replace(/(^|\s)ال\s*(?=[a-z])/g, "$1") // «الـ chiller» → chiller
    .replace(/[^\p{L}\p{N}%$.\s]|\.(?!\d)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function distance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

/** Word error rate (0 = identical). */
export function wer(ref, hyp) {
  const r = normalise(ref).split(' ').filter(Boolean), h = normalise(hyp).split(' ').filter(Boolean);
  return r.length ? distance(r, h) / r.length : (h.length ? 1 : 0);
}

/** Character error rate, spaces ignored. */
export function cer(ref, hyp) {
  const r = [...normalise(ref).replace(/ /g, '')], h = [...normalise(hyp).replace(/ /g, '')];
  return r.length ? distance(r, h) / r.length : (h.length ? 1 : 0);
}

/** Which key terms were heard: any accepted spelling appears in the transcript. */
export function termHits(terms, hyp) {
  const h = ' ' + normalise(hyp) + ' ';
  return terms.map((alts) => alts.some((a) => { const n = normalise(a); return n && h.includes(n); }));
}

/** Scores every sentence that has a transcript; `results` maps id → { text, language, uncertain }. */
export function scoreAll(sentences, results) {
  const rows = [];
  for (const s of sentences) {
    const r = results[s.id];
    if (!r) continue;
    const hits = termHits(s.terms, r.text);
    rows.push({ id: s.id, tags: s.tags, ref: s.text, hyp: r.text || '', language: r.language || null, uncertain: !!r.uncertain,
      wer: wer(s.text, r.text), cer: cer(s.text, r.text), terms: hits.length, heard: hits.filter(Boolean).length,
      missed: s.terms.filter((_, i) => !hits[i]).map((alts) => alts[0]) });
  }
  const avg = (k, list = rows) => (list.length ? list.reduce((n, x) => n + x[k], 0) / list.length : null);
  const recall = (list) => { const t = list.reduce((n, x) => n + x.terms, 0); return t ? list.reduce((n, x) => n + x.heard, 0) / t : null; };
  const byTag = {};
  for (const tag of [...new Set(rows.flatMap((x) => x.tags))].sort()) {
    const list = rows.filter((x) => x.tags.includes(tag));
    byTag[tag] = { n: list.length, term_recall: recall(list), cer: avg('cer', list) };
  }
  return {
    n: rows.length, of: sentences.length,
    term_recall: recall(rows), wer: avg('wer'), cer: avg('cer'),
    uncertain: rows.filter((x) => x.uncertain).length,
    not_arabic: rows.filter((x) => x.language && x.language !== 'ar').length,
    by_tag: byTag, rows,
  };
}
