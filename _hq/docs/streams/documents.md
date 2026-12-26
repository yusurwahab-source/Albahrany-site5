# Stream A: documents (T-007, T-009; prepares T-008)

Status 2026-12-26: **Implemented and Tested** at library and route level, also tried in the local Workers runtime (workerd, local D1 and R2). Integrated at b612e35 (PR 41). No company file was used: all fixtures are invented.

## Integration steps (planning thread)
1. `package.json` dependencies: `unpdf` 3.1.0 and `fflate` 0.8.4. The document tests cannot start without them.
2. `index.js`: `import { routes as documentRoutes } from './api/documents.js'`, `import { getFile } from './lib/documents/index.js'`, then `streamRoutes.push(...documentRoutes())` and `channels.getFile = getFile` so Telegram can send files.
3. Migration `0100_documents.sql` (additive: new columns on `documents` and `document_versions`, tables `document_sources` and `document_links`, search table `document_search`).

## Interfaces (`src/lib/documents/index.js`)
- `ingestFile(env, user, {bytes, fileName, sourcePath, projectHint, createProject, visibility, modifiedAt})` returns the version with `duplicate`, `kind`, `kindConfidence`, `kindEvidence`, `projectId`, `unresolvedProject`, `links`, `textStatus`. An unknown `projectHint` creates a project only with `createProject: true`.
- `searchDocuments(db, user, query, {projectId, kind, includeOld, limit})` returns passages with document, version and page; old versions only with `includeOld`. Send a few keywords, not a full sentence: more than half of the words must be in the passage, file name or project name.
- `currentVersion(db, user, {projectId | project, kind})` returns the latest with `why` (Arabic), `confidence`, `conflict`, `olderVersions`, `otherDocuments`, `unclassified`; `null` for an unknown project or no such document. When `conflict` is set the caller must say it needs confirmation.
- `getFile(env, user, versionId)` returns `{bytes, name, mime, ...}` (the shape the channels stream expects) and logs `document.opened`.
- `listDocuments(db, user, {project, kind, textStatus})`: `textStatus: 'needs_ocr'` is the OCR list. `correctDocument(db, user, documentId, {kind, project})` records a person's word as `verified`.
- HTTP: `POST /api/documents?name=&path=&project=&createProject=1&visibility=&modifiedAt=` (raw body), `GET /api/documents`, `/search?q=`, `/current?project=&kind=`, `/versions/:id/file`, `POST /api/documents/:id` (correction).
- Confidence words: `verified` (a person), `from_document` (read in the text), `inferred` (names or file times only), `unverified` (must be confirmed).

## How it decides
- Latest: revision number, then written date, then file time. Revision against date, or no evidence, gives `conflict`. Separate documents are compared by date only and always listed.
- Our quotation or supplier offer: where our name stands (issuer or addressee), then the folder name; otherwise `unknown`.
- A contract counts as signed only when its file name says so (`inferred`); signatures are not checked.
- Versions are joined only inside a known project, with the same kind and a matching file name; generic supplier file names (`offer.pdf`) are never joined without a known supplier.

## Tried with real file formats
Files written by LibreOffice, openpyxl, python-docx and Chromium. This found and fixed: Arabic PDFs whose letters are stored in visual order, swapped lam-alef, table numbers running together, formulas without a saved result read as 0. A 20,000-row workbook was ingested locally in 0.3 s; production CPU time is not measured.

## Dependencies
| Package | Version | Licence | Source | Use |
|---|---|---|---|---|
| unpdf | 3.1.0 | MIT (bundles PDF.js, Apache-2.0) | github.com/unjs/unpdf | PDF text in Workers |
| fflate | 0.8.4 | MIT | github.com/101arrowz/fflate | unzip .docx and .xlsx |

Neither has required dependencies. A Worker with only these routes bundles to 700 KB gzipped. Not used: SheetJS (`xlsx` on npm is 0.18.5 and large), mammoth (eight dependencies), Workers AI (would send documents to a provider that is not enabled).

## Known limits
- No OCR: scans and pictures are stored, findable by file name and listed as `needs_ocr`. Old `.doc`/`.xls`, `.pptx` and CAD files are stored and marked `unsupported`.
- Files over 30 MB are stored without being read; files over 95 MB are refused. Search is by keyword; semantic search (Vectorize) is not built.
- Suppliers, clients and brands are linked only once registered as entities. Offers with a generic name (`offer.pdf`) loaded before that stay separate documents.
- After a correction, documents already stored separately are not merged; `currentVersion` still compares them by date.
- PDF pages with two text columns are read line by line across both columns.

## For the planning thread
- Backups (T-035): a D1 export that includes full-text tables (core ones too) cannot be imported back into D1, so the plan needs a table-by-table export and a rebuild of `document_search`. Source: developers.cloudflare.com/d1/best-practices/import-export-data/

## Loading a folder from the owner's computer (T-008)
Status 2026-12-26: **run on the real folder** after the owner confirmed the project map. 123 of 123 files arrived in production HQ, checked in the production database: 123 places, 120 distinct files, 111 documents, 11 projects, no failures. 8 files over 30 MB were left out by the first version (see "After the first real load"). Script: `scripts/load-folder.mjs`, Node 20+, no dependencies.
1. `node load-folder.mjs plan <folder> <workdir>` only reads the folder and writes `plan.json` and `map.json` (top folder to project) in a work folder outside it. Nothing is sent.
2. The owner confirms the projects; `map.json` gets the names (`null` for no project) and `confirmed: true`.
3. `cloudflared access login https://albahranygroup.com/workspace` signs her in; the script takes the token itself, sends it as `Cf-Access-Jwt-Assertion` and never writes it anywhere.
4. `node load-folder.mjs send <folder> <workdir> <HQ address>` sends one file at a time with its relative path. Server errors are retried twice, refusals are listed, a lost sign-in stops the run. Running it again sends only what is missing.
The work folder holds real file names: it stays on her computer and never enters Git.

Suppliers, clients and brands: `registerEntity(db, user, {kind, name, aliases})` or `POST /api/documents/entities`. It links documents already stored that name them, so it can be done after loading.

## After the first real load
What the real files showed, and what changed:
- **Requests for prices were filed as our quotations.** New kind `price_request`, so a request can no longer be named as "our latest quotation". `KINDS` has it; the brain's `current_document` tool description does not list it yet (planning thread).
- Offers that never name us and name another company in the heading are `supplier_offer` (`inferred`); a sister company's offer is `our_quotation` (`unverified`).
- Drawing sheets are recognised by common sheet names; load calculations are `report`; a sentence that mentions drawings or quantities no longer decides the kind.
- PDFs whose fonts have no letter table give partly wrong text: it is kept for its numbers, and the file is marked `needs_ocr`.
- `POST /api/documents/reclassify {after, limit}` (repeat until `next` is null) judges stored documents again from their stored text; what a person confirmed is not touched. A read-only trial on the production text took `unknown` from 54 to about 25 of 111 documents.
- **Files from 30 to 95 MB** are stored as a stream with `sha256=` in the address; storage checks the checksum. Their text is not read (`unsupported`), they are found by file name and project, and the file route returns them as a stream. `getFile` (bytes in memory, used by channels) refuses them with 413. Tried in local workerd with 88 MB: stored in 1 s and returned identical; a wrong checksum was refused. The 95 MB limit leaves room under Cloudflare's request body limit.

Done in production on 2026-12-26 after the owner's approval: 42 of 111 documents reclassified and 7 larger files loaded, no failures. Checked in the production database: 130 places, 127 distinct files, 116 documents; sizes and checksums of the 7 match the originals. The 616 MB DXF stays out; its ZIP is loaded. One bill of quantities with a long title became `spec`; the rule is fixed, and `reclassify` after the next release puts it right.

## Proposal: reading the 22 `needs_ocr` files at zero cost
Status: **Proposed**, 2026-12-26. Nothing built, no company file read or sent anywhere for this.

**The set** (production database): 7 scanned PDFs (17 pages), 9 pictures, and 6 PDFs (18 pages) that are not scans but have fonts without a letter table. 44 pages in all. At least half are drawings or photos, where OCR yields labels and dimensions, not sentences.

| Way | Files leave the current places? | Cost | Judgement |
|---|---|---|---|
| **A. `tesseract.js` 7.0.0 in the loader, on the owner's computer** | No: the originals are already there; only the text goes to our HQ | 0 | **Recommended first** |
| B. Workers AI vision model (such as `gemma-4-26b-a4b-it`) | Goes from our R2 to Cloudflare's models. Cloudflare states no retention and no training | 0 within 10,000 neurons a day, shared by the whole account (the workspace's transcription uses it too). Above that a Workers Paid account is billed | Second choice, for pages A reads badly; needs the owner's approval and a hard page cap |
| C. The heavy lane's sandbox | Yes, to the model provider | Paid | Not for this |

Workers AI `toMarkdown` is not a substitute: for pictures it returns a description, not a transcription.

**What was tried:** one invented page with Arabic, English, dates and prices, rendered in a browser and read by A in this container: no wrong character, in a sharp picture and in a small compressed JPEG, 0.6 s or less each. That is the easy case. Real scans, phone photos, tables and stamps are not measured and will be worse.

**Rough use of B** (assumed 3,000 tokens in and 2,000 out per page, not measured): about 80 neurons a page, 3,600 for all 44.

**Steps for A**
1. The six PDFs with broken fonts first: three look like letter codes moved by a fixed amount, which code can undo exactly. If that holds, they need no OCR.
2. `load-folder.mjs ocr <folder> <workdir>`: render the PDF pages, read them, and write text with a confidence per page to the work folder. Nothing is sent.
3. Check a sample by eye against the originals, above all prices and dates.
4. A route that accepts text for a stored version (`text_note`: "read by OCR, confidence N"). Such text is searchable, but a price or date taken from it must be shown as unverified. Pages under an agreed confidence stay `needs_ocr`.

**Needs:** new dev-side dependencies `tesseract.js` (Apache-2.0), Arabic and English language data (npm `@tesseract.js-data/*`, MIT package; the licence of the data itself is to be confirmed) and a PDF renderer, installed in the loader's folder on her computer and not in the Worker. The owner's approval is needed to run it there and to write the text into production, and the route needs a production release.

Sources: developers.cloudflare.com/workers-ai/platform/pricing/, /workers-ai/platform/data-usage/, /workers-ai/features/markdown-conversion/

## Resume point
After the next release: call `reclassify` once. Then register suppliers from the loaded offers, then OCR in the heavy lane and semantic search.
