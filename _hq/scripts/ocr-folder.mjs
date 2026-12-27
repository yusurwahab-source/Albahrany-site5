#!/usr/bin/env node
// Reads scans and pictures on the computer that holds them and sends only their text to HQ (Node 20+).
//   node ocr-folder.mjs read <folder> <workdir> <url>    asks HQ which files need OCR, reads them here, writes ocr.json; sends nothing
//   node ocr-folder.mjs send <workdir> <url>             sends the text after ocr.json is confirmed
// The folder is only read. Needs, beside this script: npm i --ignore-scripts tesseract.js@7.0.0 @tesseract.js-data/ara@1.0.0
//   @tesseract.js-data/eng@1.0.0 unpdf@3.1.0 @napi-rs/canvas@1.2.1. Recognition itself uses no network.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { accessToken, readJson, workdir, writeJson } from './load-folder.mjs';

const LONG_SIDE = 4000;                      // pixels a PDF page is drawn with, about 340 dpi for A4

/** One client for reading and sending: retries server and network errors, renews the sign-in once. */
function client({ url, fetch = globalThis.fetch, getToken = accessToken, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let token = getToken();
  return async (path, body) => {
    for (let attempt = 0, renewed = false; ; attempt++) {
      let why;
      try {
        const res = await fetch(String(new URL(path, url)), { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'Cf-Access-Jwt-Assertion': token } });
        if (res.ok) return await res.json();
        why = res.status + ' ' + (await res.text()).slice(0, 200);
        if (res.status === 401 && !renewed) { renewed = true; token = getToken(); continue; }
        if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(why), { refused: true });
      } catch (e) { if (e.refused) throw e; why = String(e.message || e); }
      if (attempt >= 2) throw new Error(why);
      await wait(2000 * (attempt + 1));
    }
  };
}

const LEGIBLE = 60;                          // the server uses no page below this confidence
const figures = (text) => text.match(/[\d٠-٩]+(?:[.,٫٬/][\d٠-٩]+)*/g) || [];
const extra = (a, b) => { const left = [...b]; return a.filter((x) => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return i < 0; }); };
/**
 * Reads a page with two ways of telling ink from paper (0 suits clean pages, 2 uneven light; 1 when one of them fails).
 * A single reading can state a wrong figure with high confidence, so figures the readings disagree on are listed.
 */
export async function twice(run) {
  const all = [await run('0'), await run('2')];
  if (all.some((r) => r.confidence < LEGIBLE)) all.push(await run('1'));
  const [best, second] = all.sort((a, b) => b.confidence - a.confidence);
  const a = figures(best.text);
  const b = second.confidence < LEGIBLE ? [] : figures(second.text);
  return { ...best, check: [...extra(a, b), ...extra(b, a)] };
}

/** Tesseract with Arabic and English data from npm packages. */
export async function tesseract(out) {
  const require = createRequire(import.meta.url);
  const { createWorker } = await import('tesseract.js');
  const { getDocumentProxy, renderPageAsImage } = await import('unpdf');
  const lang = join(out, 'lang');
  mkdirSync(lang, { recursive: true });
  for (const l of ['ara', 'eng']) {
    copyFileSync(join(dirname(require.resolve(`@tesseract.js-data/${l}/package.json`)), '4.0.0_best_int', l + '.traineddata.gz'), join(lang, l + '.traineddata.gz'));
  }
  const worker = await createWorker(['ara', 'eng'], 1, { langPath: lang, cachePath: lang });
  const recognise = (image) => twice(async (method) => {
    await worker.setParameters({ tessedit_pageseg_mode: '3', thresholding_method: method });
    const { data } = await worker.recognize(Buffer.from(image));
    return { text: data.text.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim(), confidence: data.confidence };
  });
  return {
    name: 'tesseract.js ' + require('tesseract.js/package.json').version,
    close: () => worker.terminate(),
    async* pages(bytes, name) {
      if (!/\.pdf$/i.test(name)) { yield { page: null, ...await recognise(bytes) }; return; }
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
      const sizes = [];
      for (let n = 1; n <= pdf.numPages; n++) { const v = (await pdf.getPage(n)).getViewport({ scale: 1 }); sizes.push(Math.max(v.width, v.height)); }
      await pdf.destroy?.();
      for (const [i, size] of sizes.entries()) {
        const image = await renderPageAsImage(new Uint8Array(bytes), i + 1, { canvasImport: () => import('@napi-rs/canvas'), scale: LONG_SIDE / size });
        yield { page: i + 1, ...await recognise(image) };
      }
    },
  };
}

export async function read(root, out, { engine, log = console.log, ...options }) {
  workdir(root, out);
  const call = client(options);
  const wanted = [];
  for (let offset = 0; ; offset += 200) {
    const { results } = await call(`/api/documents?status=needs_ocr&limit=200&offset=${offset}`);
    wanted.push(...results);
    if (results.length < 200) break;
  }
  mkdirSync(out, { recursive: true });
  const reader = engine || await tesseract(out);
  const list = { confirmed: false, engine: reader.name, files: [], missing: [] };
  try {
    for (const w of wanted) {
      const file = w.sourcePath && join(resolve(root), w.sourcePath);
      const inside = file && file.startsWith(resolve(root) + sep);
      // The text must come from the very file HQ holds.
      if (!inside || !existsSync(file) || statSync(file).size !== w.size) { list.missing.push({ versionId: w.versionId, path: w.sourcePath, why: 'not here, or changed since it was sent' }); continue; }
      const item = { versionId: w.versionId, path: w.sourcePath, pages: [] };
      try { for await (const p of reader.pages(readFileSync(file), basename(file))) item.pages.push({ ...p, confidence: Math.round(p.confidence * 10) / 10 }); }
      catch (e) { item.error = String(e.message || e).slice(0, 200); }
      list.files.push(item);
      writeJson(join(out, 'ocr.json'), list);
      log(`${w.sourcePath}: ${item.error || item.pages.map((p) => `p${p.page ?? 1} ${p.confidence}${p.check?.length ? ' check ' + p.check.join(' ') : ''}`).join(', ')}`);
    }
  } finally { await reader.close(); }
  writeJson(join(out, 'ocr.json'), list);
  return list;
}

export async function send(out, { log = console.log, ...options }) {
  const list = readJson(join(out, 'ocr.json'), {});
  if (list.confirmed !== true) throw new Error('ocr.json is not confirmed');
  const doneFile = join(out, 'ocr-sent.json');
  const done = readJson(doneFile, {});
  const call = client(options);
  const result = { sent: 0, already: 0, failed: [] };
  for (const f of list.files.filter((x) => x.pages.length && !x.skip)) {
    if (done[f.versionId]) { result.already++; continue; }
    try {
      const r = await call(`/api/documents/versions/${f.versionId}/ocr`, { engine: list.engine, pages: f.pages });
      done[f.versionId] = { path: f.path, pagesUsed: r.pagesUsed, textStatus: r.textStatus, kind: r.kind };
      writeJson(doneFile, done);
      result.sent++;
      log(`${f.path}: ${r.pagesUsed} of ${f.pages.length} pages used, ${r.kind}`);
    } catch (e) { result.failed.push({ path: f.path, why: e.message }); log(`FAILED ${f.path}: ${e.message}`); }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, ...a] = process.argv.slice(2);
  try {
    if (cmd === 'read' && a.length === 3) {
      const r = await read(a[0], a[1], { url: a[2] });
      console.log(JSON.stringify({ files: r.files.length, pages: r.files.reduce((n, f) => n + f.pages.length, 0), missing: r.missing, errors: r.files.filter((f) => f.error).length }, null, 2));
    } else if (cmd === 'send' && a.length === 2) {
      const r = await send(a[0], { url: a[1] });
      console.log(JSON.stringify(r, null, 2));
      if (r.failed.length) process.exitCode = 1;
    } else throw new Error('usage: ocr-folder.mjs read <folder> <workdir> <url> | send <workdir> <url>');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
