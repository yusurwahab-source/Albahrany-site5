// What a visitor may attach to a request, checked by the file's first bytes, not only its name.

export const LIMITS = { maxFiles: 5, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 25 * 1024 * 1024 };

const startsWith = (b, sig, at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b, s, at = 0) => startsWith(b, [...s].map((c) => c.charCodeAt(0)), at);
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP = [0x50, 0x4b, 0x03, 0x04];

// extension -> [stored content type, check on the first bytes]
export const KINDS = {
  pdf: ['application/pdf', (b) => ascii(b, '%PDF-')],
  jpg: ['image/jpeg', (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  jpeg: ['image/jpeg', (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  png: ['image/png', (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  webp: ['image/webp', (b) => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8)],
  dwg: ['application/acad', (b) => ascii(b, 'AC10')],
  dxf: ['application/dxf', (b) => {
    if (ascii(b, 'AutoCAD Binary DXF')) return true;
    const head = new TextDecoder('latin1').decode(b.subarray(0, 64)).replace(/^﻿/, '');
    return /^\s*0\s*[\r\n]+\s*SECTION/.test(head) || /^\s*999\s*[\r\n]/.test(head);
  }],
  doc: ['application/msword', (b) => startsWith(b, OLE)],
  xls: ['application/vnd.ms-excel', (b) => startsWith(b, OLE)],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', (b) => startsWith(b, ZIP)],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', (b) => startsWith(b, ZIP)],
};

export const IMAGE_KINDS = ['jpg', 'jpeg', 'png', 'webp'];

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/** A file name that is safe to show and to put in a download header. */
export function safeName(name) {
  let n = String(name || 'file').normalize('NFC').replace(/[\u0000-\u001f\u007f"\\/:*?<>|‪-‮⁦-⁩]/g, '_').replace(/\s+/g, ' ').trim();
  if (n.length > 120) { const e = extOf(n); n = n.slice(0, 110) + (e ? '.' + e : ''); }
  return n || 'file';
}

/** Checks one File; returns { ext, type, bytes } or { error }. */
export async function checkFile(file, allowed = Object.keys(KINDS)) {
  const ext = extOf(file.name);
  if (!allowed.includes(ext) || !KINDS[ext]) return { error: 'type' };
  if (!file.size) return { error: 'empty' };
  if (file.size > LIMITS.maxFileBytes) return { error: 'size' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!KINDS[ext][1](bytes)) return { error: 'content' };
  return { ext, type: KINDS[ext][0], bytes };
}

/** Width and height of a PNG, JPEG or WebP (for the media library), or null. */
export function imageSize(b) {
  try {
    if (startsWith(b, [0x89, 0x50, 0x4e, 0x47])) return { w: readU32(b, 16), h: readU32(b, 20) };
    if (ascii(b, 'RIFF') && ascii(b, 'WEBP', 8)) {
      if (ascii(b, 'VP8X', 12)) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (ascii(b, 'VP8L', 12)) { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
      if (ascii(b, 'VP8 ', 12)) return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
    }
    if (startsWith(b, [0xff, 0xd8])) {
      let i = 2;
      while (i < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
        i += 2 + ((b[i + 2] << 8) | b[i + 3]);
      }
    }
  } catch (e) { /* fall through */ }
  return null;
}
function readU32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
