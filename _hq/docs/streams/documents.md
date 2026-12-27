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
- `currentVersion(..., {state})` with `draft`, `sent` or `approved` returns the latest version proven to be in that state, with `stateEvidence`; `null` when nothing proves it, never the newest file instead. Every version carries `state` (`null`: not known) and `direction` (`outgoing`, `incoming`, `null`).
- It also returns `otherLanguages` and `archiveCopies` (listed apart, they do not compete), `alternatives` (the document offers prices to choose from: never add them), and `differences` when two versions cannot be ordered.
- `recordState(db, user, versionId, {state: 'sent'|'approved', at, source: 'person'|'message', evidence, withdraw})` is the only way to prove a state; `approved` needs the permission `memory.approve`, `sent` needs `document.write`. `diffVersions(db, user, a, b)` lists the lines and figures only one of them has; figures also compare a text with its translation.
- `getFile(env, user, versionId)` returns `{bytes, name, mime, ...}` (the shape the channels stream expects) and logs `document.opened`.
- `listDocuments(db, user, {project, kind, textStatus})`: `textStatus: 'needs_ocr'` is the OCR list. `correctDocument(db, user, documentId, {kind, project})` records a person's word as `verified`.
- HTTP: `POST /api/documents?name=&path=&project=&createProject=1&visibility=&modifiedAt=` (raw body), `GET /api/documents`, `/search?q=`, `/current?project=&kind=`, `/versions/:id/file`, `POST /api/documents/:id` (correction), `POST /versions/:id/state`, `GET /versions/:id/differences?with=`; `/current` takes `state=`.
- Confidence words: `verified` (a person), `from_document` (read in the text), `inferred` (names or file times only), `unverified` (must be confirmed).

## How it decides
- Latest: revision number, then written date. File time only fixes the order shown: it is no evidence, so it gives `conflict`, as do no evidence at all and a revision that contradicts the date. Size is never used. Separate documents are compared by date only and always listed.
- Our quotation or supplier offer: where our name stands (issuer or addressee), then the folder name; otherwise `unknown`. A form that names us in its company field and carries another company's web or mail address is the supplier's.
- `annex` (annex, addendum, supplement) and `comparison` are kinds of their own, so they are never a version of an offer or a contract.
- Draft: the file name, or a short line or table cell near the top, says so. Words such as final or stamped prove nothing. "Induced draft" is a fan, not a state.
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
- The Worker does no OCR: scans and pictures are stored, findable by file name and listed as `needs_ocr` until text is added (see "Reading scans"). Old `.doc`/`.xls`, `.pptx` and CAD files are stored and marked `unsupported`.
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

## Reading scans and PDFs with broken fonts
Status 2026-12-26: **Implemented and Tested** with invented files only, also tried in the local Workers runtime. Released and, with the owner's approval, run on the real files on her computer the same day: 22 files, 42 pages read, 2 large drawings could not be drawn as pictures. Compared with the originals: prices and dates of the contract and offers checked were right; negative temperatures and percentages were often wrong (a minus sign lost, "-25" read as "2596") even at confidence 87, so calculation reports are not sent. Drawings read badly. No text is in HQ until the owner confirms the sample.

**The set** (production database): 7 scanned PDFs (17 pages), 9 pictures, and 6 PDFs (18 pages) that are not scans but have fonts without a letter table. At least half of the 44 pages are drawings or photos, where OCR yields labels and dimensions, not sentences.

**Broken fonts, no OCR.** Where a font stores glyph numbers in the usual TrueType order, the letter code is the number plus 29. `restoreCodes` applies this to a font only when the reading fits all of it; otherwise nothing is guessed. Files already stored need `POST /api/documents/versions/:id/reread`. Letters of scripts our documents never use now count as unreadable, so such files are marked `needs_ocr` instead of passing as text. Run on the six real files on 2026-12-26 it restored none of them. In a file with mostly broken fonts, the text of the fonts that can be read is now kept (marked as partial, still `needs_ocr`), because the first release dropped it for three one-page files. Text in the broken fonts is left out: a "3" there can be a letter.

**OCR on the computer that holds the files**, `scripts/ocr-folder.mjs` (install line in its header, exact versions). Only text goes to our HQ; no picture goes to any provider; cost 0.
1. `node ocr-folder.mjs read <folder> <workdir> <HQ address>` asks HQ for the `needs_ocr` list, matches each file by path and size, reads it here and writes `ocr.json`. Nothing is sent.
2. A person compares a sample with the originals, prices and dates first. `skip: true` leaves a file out; `confirmed: true` allows sending.
3. `node ocr-folder.mjs send <workdir> <HQ address>`. Running it again sends only what is missing.

Every page is read at least twice with different thresholds. **A high confidence does not mean the figures are right:** a tilted, grey test page read "30" as "0" at confidence 92. Figures the readings disagree on are listed in `check` and the pages are named in `textNote`. Two readings can also agree on a wrong figure, so step 2 stays necessary.

**In HQ** (migration `0101_document_ocr.sql`, additive): `POST /api/documents/versions/:id/ocr {engine, pages: [{page, text, confidence, check}]}`. Pages under confidence 60 are not used and the file stays `needs_ocr`. OCR text never replaces a file's own complete text. Results carry `textSource` (`file` or `ocr`), search passages carry `ocrConfidence` and `partial` (some of the file could not be read; the brain says so), and a kind judged from OCR text is at most `inferred`. The stored file is never changed. Sending a file's pages in several calls keeps only the last call's list of doubtful pages in the note; the script sends them in one.

**Tried:** an invented Arabic and English scan, a tilted grey page and a JPEG: 1 to 8 s a page in this container. Real scans, phone photos, tables, stamps and handwriting are not measured and will be worse.

**Development-side packages, not in the Worker** (for SKILLS_REGISTRY):
| Package | Version | Licence | Source |
|---|---|---|---|
| tesseract.js (with tesseract.js-core) | 7.0.0 | Apache-2.0 | github.com/naptha/tesseract.js |
| @tesseract.js-data/ara, /eng | 1.0.0 | MIT package; its README says the data is an integer version of "Tessdata Best", which is Apache-2.0 (github.com/tesseract-ocr/tessdata_best) | github.com/naptha/tessdata |
| @napi-rs/canvas | 1.2.1 | MIT; its compiled file includes other libraries, see below | github.com/Brooooooklyn/canvas |

Checked 2026-12-26 in the published Windows package `@napi-rs/canvas-win32-x64-msvc` 1.2.1 (its own component list, `sbom.cdx.json`): Skia (BSD-3-Clause, from Skia's repository), FreeType (FTL), ICU, libpng, libwebp, libjxl, libjpeg-turbo, libavif and small Rust libraries under MIT, Apache-2.0, BSD, ISC, Zlib or Unicode. Four CSS parsing libraries are MPL-2.0, which asks for their source only when the file is passed on to others. The list states no licence for 8 components (Skia's font library and command-line helpers among them). No GPL, AGPL or LGPL in the list. Nothing here stands in the way of using it unchanged on our own computer; look again before shipping it to anyone.

**For the planning thread:** the brain should present a passage with `ocrConfidence` as unverified and ask for a look at the original before using its prices or dates (`src/lib/brain/tools.js` is not in this stream).

If some pages stay unread: a Workers AI vision model is the second choice. It sends pictures from our R2 to Cloudflare's models and shares the account's 10,000 free neurons a day, so it needs the owner's approval and a page cap.

## Direction and state (T-041), real-case tests (T-040)
Status 2026-12-26: **Implemented and Tested** with invented files (`test/unit/documents-direction.test.mjs`). Not released. Migration `0102_document_state.sql`, additive: `documents.direction`, table `document_states`, and an index on the core table `document_chunks`.
- A file filed privately and later sent as shared now gets its own shared record; the bytes are stored once.
- After the release: run `reclassify` once. A read-only look at the production text shows two documents that should change kind: one supplier offer filed as our quotation (it names us as the customer), and one technical annex filed as `spec`.
- For stream B: `current_document` needs the kinds `annex` and `comparison`.
- No state is recorded yet, so "last sent" and "last approved" are not known for any stored file until a person or an outgoing message proves one.

Read-only check of production on 2026-12-26 (before this release): 127 versions of 116 documents in 130 places, 11 projects. Reading state of the versions: 76 extracted, 22 need OCR, 29 stored without reading (7 of these are over 30 MB). 28 documents have an unknown kind, of which 11 are readable, 13 need OCR and 4 cannot be read: these overlap with the reading states and must not be added to them. The eight requests once filed as our quotations are all `price_request`.

## Resume point
After the next release: call `reclassify` once. Then register suppliers from the loaded offers, then semantic search. In the same release: reread the broken-font PDFs, then run the OCR script (see "Reading scans").
