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
- Files over 30 MB are refused. Search is by keyword; semantic search (Vectorize) is not built.
- Suppliers, clients and brands are linked only if already registered as entities, so register them before loading the first set. Adding an entity later does not relink old files.
- After a correction, documents already stored separately are not merged; `currentVersion` still compares them by date.
- PDF pages with two text columns are read line by line across both columns.

## For the planning thread
- Backups (T-035): a D1 export that includes full-text tables (core ones too) cannot be imported back into D1, so the plan needs a table-by-table export and a rebuild of `document_search`. Source: developers.cloudflare.com/d1/best-practices/import-export-data/

## Proposal: loading a folder from the owner's computer (T-008)
Status: **Designed**, nothing built, no real file loaded.

Recommended: a small script run on the owner's computer that uses her own sign-in, so no new authentication path and no stored secret is needed.
1. `cloudflared access login <HQ address>` opens the normal Access page; she signs in once. `cloudflared access token -app=<HQ address>` then gives a short-lived token for her identity, sent as the `cf-access-token` header. Access passes the identity on, so `userFromRequest` should work unchanged (to confirm once Access is in front). Source: developers.cloudflare.com/cloudflare-one/tutorials/cli/
2. The script only reads the folder. First a dry run: list of files, sizes, types, files over 30 MB, and the project each top folder maps to. The project map is confirmed before anything is sent, and suppliers and clients are registered first.
3. It sends one file at a time to `POST /api/documents` with `name`, `path` (relative to the chosen folder, never the full local path), `project`, `createProject=1` for confirmed projects only, and `modifiedAt`. A failed file is retried twice, then reported.
4. Running it again is safe: the same bytes are not indexed twice. It does add another `document_sources` row, so the script keeps a local list of what was sent (or ingestion learns to skip a known version and path pair).
5. At the end it compares its list with the server: sent, duplicates, `needs_ocr`, `unsupported`, failed. The list has real file names, so it stays on her computer.

Needs: `cloudflared` on her computer (free), Access in front of the target Worker, the three users seeded, and the owner's choice of staging or production.

Alternative: a "choose a folder" page in the workspace (`webkitdirectory`), with nothing to install and reusable by all three users. It belongs to stream E and is better for later loads. An Access service token is not recommended: it carries no person's identity, so `userFromRequest` would need an exception.

## Resume point
T-008 is on hold until the planning thread says the target is protected and the owner has chosen it. Then build the script above against invented files, dry-run, load, and compare the counts with the inventory. Then OCR in the heavy lane and semantic search.
