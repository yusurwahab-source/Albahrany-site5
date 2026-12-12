// Checks a recorded voice message without decoding or converting it (no libraries, a few loops):
//   - the format comes from the file's own first bytes, never from what the browser claims;
//   - the length comes from the file itself when it says so: WebM (Chrome, Android, Edge, Firefox,
//     Safari 18.4+) from the time of its last audio block; MP4 (older iPhones) from its "mvhd" header.
// A file whose length cannot be read to the end (rare MP4 variants, a damaged or odd WebM) gets
// ms null: the Worker then uses the length the page measured, still limited by the size cap.

/** -> { type, ext, ms } (ms null when the file does not state its length), or null if not WebM/MP4. */
export function inspectAudio(b) {
  if (!(b instanceof Uint8Array) || b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { type: 'audio/webm', ext: 'webm', ms: safe(webmMs, b) };
  if (ascii(b, 4, 4) === 'ftyp') return { type: 'audio/mp4', ext: 'm4a', ms: safe(mp4Ms, b) };
  return null;
}

function safe(fn, b) { try { return fn(b); } catch (e) { return null; } }
function ascii(b, p, n) { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(b[p + i]); return s; }
function uint(b, p, n) { let v = 0; for (let i = 0; i < n; i++) { if (b[p + i] === undefined) return NaN; v = v * 256 + b[p + i]; } return v; }

// ---- WebM (EBML). MediaRecorder writes the Segment and its Clusters with "unknown" sizes, so the
// walk steps into those containers and skips every other element by its size.
const SEGMENT = 0x18538067, CLUSTER = 0x1f43b675, BLOCK_GROUP = 0xa0, INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1, CLUSTER_TIME = 0xe7, SIMPLE_BLOCK = 0xa3, BLOCK = 0xa1;
const STEP_INTO = new Set([SEGMENT, CLUSTER, BLOCK_GROUP, INFO]);

/** An EBML variable-length number: { v, len, unknown } (unknown = the "size not known" marker). */
function vint(b, p, isId) {
  const first = b[p];
  if (first === undefined || first === 0) return null;
  let len = 1, mask = 0x80;
  while (!(first & mask)) { len++; mask >>= 1; }
  let v = isId ? first : first & (mask - 1);
  let ones = v === mask - 1;
  for (let i = 1; i < len; i++) {
    const x = b[p + i];
    if (x === undefined) return null;
    v = v * 256 + x;
    if (x !== 0xff) ones = false;
  }
  return { v, len, unknown: !isId && ones };
}

function webmMs(b) {
  let p = 0, scale = 1e6, cluster = 0, last = -1;
  for (let guard = 0; p < b.length && guard < 500000; guard++) {
    const id = vint(b, p, true);
    if (!id || id.len > 4) break;
    const size = vint(b, p + id.len, false);
    if (!size) break;
    const body = p + id.len + size.len;
    if (STEP_INTO.has(id.v)) { p = body; continue; }
    if (size.unknown) break;
    if (id.v === TIMECODE_SCALE) scale = uint(b, body, size.v);
    else if (id.v === CLUSTER_TIME) cluster = uint(b, body, size.v);
    else if (id.v === SIMPLE_BLOCK || id.v === BLOCK) {
      const track = vint(b, body, false);
      if (track) {
        const rel = ((b[body + track.len] << 8) | b[body + track.len + 1]) << 16 >> 16; // signed 16-bit
        if (cluster + rel > last) last = cluster + rel;
      }
    }
    p = body + size.v;
  }
  // only a walk that reached the end of the file knows the last block; a partial answer is not trusted
  if (p !== b.length || last < 0 || !(scale > 0)) return null;
  return Math.round(last * scale / 1e6) + 20; // + the last block (an Opus frame is 20 ms)
}

// ---- MP4: moov > mvhd holds the timescale and the duration.
function box(b, start, end, type) {
  for (let p = start; p + 8 <= end;) {
    let size = uint(b, p, 4), head = 8;
    if (size === 1) { size = uint(b, p + 8, 8); head = 16; } else if (size === 0) size = end - p;
    if (!(size >= head)) return null;
    if (ascii(b, p + 4, 4) === type) return { start: p + head, end: Math.min(end, p + size) };
    p += size;
  }
  return null;
}
/** Timescale and duration of a mvhd or mdhd box (same layout for the part read here). */
function header(b, h) {
  const v1 = b[h.start] === 1;
  const at = h.start + 4 + (v1 ? 16 : 8);
  return { scale: uint(b, at, 4), dur: uint(b, at + 4, v1 ? 8 : 4), unset: !v1 && uint(b, at + 4, 4) === 0xffffffff };
}
function mp4Ms(b) {
  const moov = box(b, 0, b.length, 'moov');
  const mvhd = moov && box(b, moov.start, moov.end, 'mvhd');
  if (!mvhd) return null;
  const m = header(b, mvhd);
  if (m.scale > 0 && m.dur > 0 && !m.unset) return Math.round(m.dur * 1000 / m.scale);
  return fragmentedMs(b, moov);
}
/** MediaRecorder MP4 is often fragmented (mvhd duration 0): the length is the end of the last
 *  fragment = its start (tfdt) + the durations of its samples (trun), in the track's timescale (mdhd). */
function fragmentedMs(b, moov) {
  const trak = box(b, moov.start, moov.end, 'trak');
  const mdia = trak && box(b, trak.start, trak.end, 'mdia');
  const mdhd = mdia && box(b, mdia.start, mdia.end, 'mdhd');
  if (!mdhd) return null;
  const scale = header(b, mdhd).scale;
  const mvex = box(b, moov.start, moov.end, 'mvex');
  const trex = mvex && box(b, mvex.start, mvex.end, 'trex');
  const trexDur = trex ? uint(b, trex.start + 12, 4) : 0;
  let end = 0;
  for (let p = 0, guard = 0; p + 8 <= b.length && guard < 100000; guard++) {
    const size = uint(b, p, 4);
    if (!(size >= 8)) break;
    if (ascii(b, p + 4, 4) === 'moof') {
      const traf = box(b, p + 8, p + size, 'traf');
      const tfhd = traf && box(b, traf.start, traf.end, 'tfhd');
      const tfdt = traf && box(b, traf.start, traf.end, 'tfdt');
      const trun = traf && box(b, traf.start, traf.end, 'trun');
      if (tfhd && tfdt && trun) {
        const hf = uint(b, tfhd.start + 1, 3);
        const defDur = hf & 0x8 ? uint(b, tfhd.start + 8 + (hf & 0x1 ? 8 : 0) + (hf & 0x2 ? 4 : 0), 4) : trexDur;
        const base = uint(b, tfdt.start + 4, b[tfdt.start] === 1 ? 8 : 4);
        const rf = uint(b, trun.start + 1, 3), n = uint(b, trun.start + 4, 4);
        let q = trun.start + 8 + (rf & 0x1 ? 4 : 0) + (rf & 0x4 ? 4 : 0), sum = 0;
        const each = ((rf & 0x100 ? 1 : 0) + (rf & 0x200 ? 1 : 0) + (rf & 0x400 ? 1 : 0) + (rf & 0x800 ? 1 : 0)) * 4;
        if (rf & 0x100) for (let i = 0; i < n && q + 4 <= trun.end; i++, q += each) sum += uint(b, q, 4);
        else sum = n * defDur;
        if (base + sum > end) end = base + sum;
      }
    }
    p += size;
  }
  return scale > 0 && end > 0 ? Math.round(end * 1000 / scale) : null;
}
