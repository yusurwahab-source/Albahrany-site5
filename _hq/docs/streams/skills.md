# Stream D: Skills library (T-020, preparation; T-039 company documents)

Maturity: **Implemented**. Each script was run on synthetic files on a development machine with the same Python libraries the sandbox documents. One skill, `xlsx` v1, has run once in the real sandbox, with an invented list ([execution.md](execution.md), first real run). **The others have not**, and none is Approved.

## How it works
- Sources: `skills/<name>/` (SKILL.md, scripts, LICENSE.txt, NOTICE.md) and `skills/_shared/` (Office helpers, `rtl.py`, `setup.sh`, one vendored package). `node skills/build.mjs` packs them into `src/lib/skills/packages.js`, which ships with the Worker; a test fails if that was forgotten.
- `listSkills(env, { projectId, taskId })` -> `[{ name, description, status }]`: all that a planner's context needs.
- `startJob(..., { skills: ['docx'] })` (also `POST /api/jobs`): loads only the named skills, at most 3 per job. The runtime gets the package as a file and a short instruction to set it up and read its SKILL.md. The job records name and version; each use logs `skill.used`.
- Refused: unknown or retired skills, a skill switched off with `feature.skill_<name>` = false (whole system, project or task), and in production every skill whose status is not `approved`.
- To change a skill: edit it, raise its version in `skills/build.mjs`, run the build and `node skills/check.mjs`, add a `skill_versions` row in a migration.

## The skills library page
`GET /api/skills` gives for each skill, in plain Arabic: what it does, what was tested, what was not, its status and version, and `realRuns`. The texts are in `src/lib/skills/about.js`, the one place to change them; a test fails when a skill has none. `realRuns` is counted from finished jobs in a real sandbox, so the page cannot claim a use that never happened. On staging it is 1 for `xlsx` and 0 for the others (2026-12-27); production has had no run.

`lastCheck` says when this very package last built its whole sample with every check passed, and what was checked: `{ at, checks: [Arabic sentence] }`, or null. The samples are in `skills/samples/`. The unit tests build all seven on every run (where Python and LibreOffice are present), and `node skills/check.mjs` records the result in `src/lib/skills/checked.js`, tied to the package's hash, so a changed skill loses its check until it is run again. **It is a check in a development session with invented content, not a run in the sandbox by an agent**; the page should say so.

To look at the company documents with a real letterhead: `node skills/check.mjs --only company_docs --identity <file.json> --out <folder>`. They hold places to fill in and nothing else. Letterhead files stay out of the repository.

Samples from an invented study (Word, Excel, PowerPoint) are in the project files under `ai-hq/skill-samples/`. They were made in a development session, not by an agent in the sandbox.

## Needed from the planning thread
1. Brain (stream B), `start_heavy_job` in `brain/tools.js`: add `"skills"?: [name]` to its arguments, pass it to `startJob`, and put the `listSkills` lines in its description. Until then no conversation can use a skill. The brain's own `use_skill` lists `fast` skills only, so these four do not appear there.
2. Copy the rows below into `docs/SKILLS_REGISTRY.md`.

## Proposed registry rows
Source of all: https://github.com/anthropics/skills at `719bc4d770751e89b8937629f83a2f87bcdef070` (2026-12-22), Apache-2.0, licence read per folder. The class changes from Imported to Adapted.

| Skill | Class | Source | Licence | Runtime | Needed for | Status |
|---|---|---|---|---|---|---|
| pdf | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Reading offers and catalogues, forms, PDFs | Experimental: implemented, not run in the sandbox |
| xlsx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | BOQs, price comparisons, cost sheets | Experimental: one real sandbox run (2026-12-27, invented list) |
| docx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Letters, contracts, reports | Experimental: implemented, not run in the sandbox |
| pptx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Presentations | Experimental: implemented, not run in the sandbox |
| skill-creator | Reference | anthropics/skills @719bc4d | Apache-2.0 | Development only | Writing and evaluating our skills | Not copied: its scripts need the `claude` command line |

Research (`skills/research/`, T-022) is described in `research.md`.

## Company documents (T-039)
`skills/company_docs/`, class Custom, Experimental. Migration 0402. Proposed registry row:

| company_docs | Custom | ours | internal | Heavy lane | Offers, contracts, annexes, reports with the company letterhead or neutral; "change the price only" | Experimental: tested locally, not run in the sandbox |
|---|---|---|---|---|---|---|

- **Identity apart from content.** An identity is one JSON file plus its pictures: letterhead, footer, margins, colours, font. Any other entry (client, price, date, signature, stamp) is refused when it is loaded, and so are a draft and a variant that is `only_for` somebody else. `neutral` ships with the skill and holds no company name or picture.
- **No logo is in the repository.** The company identity is kept in private HQ storage (table `document_identities`, migration 0403; pictures in R2 under `identities/`) and reaches a job as files, listed in `exec_job_files` like every other file. Code: `src/lib/skills/identities.js`.
  - `POST /api/identities` `{ identity, pictures: [{ name, base64 }] }` stores a draft, `POST /api/identities/:id/approve` approves it (both owner only), `GET /api/identities` lists. A new version replaces the old one only when approved.
  - `startJob(..., { skills: ['company_docs'], identity })`: a name, `'neutral'`, or nothing for the usual one (the first approved general identity). An `only_for` variant is sent only when named. Without an approved identity the job gets none and the skill uses `neutral`.
  - The approved company identity is stored in production HQ since 2026-12-27 (owner's yes on a card; picture hash checked after the upload). Staging has none, so documents made there are neutral.
  - A conversation can ask for the neutral version or a named letterhead through `identity` in `start_heavy_job`.
- **Signatures and stamps** are never placed; only empty places are drawn.
- **Prices** (`scripts/quote.py`, standard library): totals are computed and never stored; a missing price gives no total; "change the price only" returns the new offer and the list of changed figures. A test compares every other field.
- Checked by eye on rendered pages with invented content: Arabic and English, mixed numbers and units, a table over a page break, the signature block. Rendered with LibreOffice, not opened in Word itself.
- A model code can still break at its hyphen at the end of a line (`R-` / `410A`).
- Owner's choice of letterhead (D-050, 2026-12-27): the three logos, Al Bahrany at 60% of the header width and the other two smaller.

## Why adapted
The sandbox documentation (read 2026-12-26) lists openpyxl, python-docx, python-pptx, pypdf, pandas, LibreOffice, Poppler, qpdf, pandoc and Chromium, but not docx-js, pptxgenjs, pdfplumber, reportlab, pdf2image or markitdown. With a closed network nothing can be installed, so the instructions use what is there. Added: right-to-left Arabic (python-docx and python-pptx have no support for it), A4, and "never invent, leave the place empty". Changes per skill are in each NOTICE.md; the upstream scripts are unmodified.

## Dependencies
| Package | Version | Licence | Where | Why |
|---|---|---|---|---|
| defusedxml | 0.7.1 | PSF-2.0 | wheel inside the packages, SHA-256 checked by a test | Needed by the upstream scripts, not documented in the sandbox |

Nothing is added to `package.json`. Upstream scripts were read before copying: they start only LibreOffice, pdftoppm and (for one LibreOffice workaround) gcc, and make no network calls.

## Tests
`npm test` covers loading, refusals, job integration and stale packages. The document tests need `SKILLS_PYTHON=/path/to/venv/bin/python3` (libraries listed in the file) and are otherwise skipped with the reason.

## Known limits
- Arabic scans: the sandbox has English OCR data only. The skill tells the agent to read page pictures itself; accuracy is unmeasured.
- Arabic fonts in the sandbox are not documented. `setup.sh` prints a warning when there is none; the first real run did not settle it, so ask for it in the next one that makes a PDF or a picture.
- LibreOffice draws PowerPoint tables left to right even when marked right to left, so that picture check cannot confirm the column order. Not checked in PowerPoint itself.
- Arabic typed into PDF form fields may show unjoined letters in some viewers; FORMS.md gives another way.

## Blocked on the owner
- First real run and any run that sends company files to a sandbox: her yes on a card. Budget (D-052) and model key are in place.
- Publishing any of these skills (`approved`), after she has seen real results.

## Resume point
After approval: one small real job per skill with synthetic files; check the `setup.sh` output, Arabic fonts and cost; have the owner look at the results; then set `status = 'approved'` with the result in `skill_versions.eval_result`.
