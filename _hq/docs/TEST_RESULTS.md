# TEST RESULTS (acceptance tests, D-020)

Nothing is built yet: every test is "Not run". A result is recorded only as observed, with date and evidence.

| # | Test | Passes when | Status |
|---|---|---|---|
| T1 | Company knowledge (Zakho quotation) | Answers from real files; separates the supplier offer from our own quotation (expected figures are kept outside the repository); names the right version with evidence; shows source; sends the file | Not run |
| T2 | Voice tasks | An Iraqi-dialect voice note with several requests becomes tasks with owners and dates | Not run |
| T3 | Persistent memory | A recorded decision is recalled later with context, source and date | Not run |
| T4 | Follow-up | A task for Mahmoud is created, tracked, reminded per permissions | Not run |
| T5 | Knowledge update | A corrected fact is no longer used as current | Not run |
| T6 | Conflict detection | A contradiction between two documents is found and clarification is requested | Not run |
| T7 | Daily intelligence | A personal daily report per user | Not run |
| T8 | Unknown information | Says it does not know; no invented answer | Not run |
| T9 | Permissions | A user cannot reach information outside their permission | Not run |
| T10 | Deep research (AHU manufacturing feasibility) | Report, verified sources, competitor and supplier comparison, financial model, Excel, presentation | Not run |
| T11 | Complete engineering workflow (250 TR hospital) | Similar projects found, prices compared, draft quotation prepared, follow-up assigned | Not run |
| T12 | Independent execution | A long task continues in the background, keeps progress, recovers from an error | Not run |
| T13 | Cross-agent coordination | A changed approved spec flags every affected document, task and role | Not run |
| T14 | Deliverable quality | PDF, Excel, Word, PowerPoint are generated and checked before delivery | Not run |

## Results log
- 2026-12-26, commit b320e6c, `npm test`: 10 of 10 unit tests pass. Covered at library level (not yet through a real interface): Test 3 (decision saved and recalled with source and date), Test 4 (task for Mahmoud reminded and escalated), Test 5 (corrected fact no longer current), Test 8 (unknown question returns nothing), Test 9 (permissions). These acceptance tests stay "Not run" end to end until they pass through the workspace or Telegram on staging.

## Added acceptance tests (owner, 2026-12-26), all Not run
T15 register a project without starting any other work · T16 economical model chosen for simple tasks · T17 simple operations done in code without AI · T18 a disabled agent or skill cannot be called · T19 budget is really enforced · T20 concurrent tasks do not exceed financial limits · T21 model change keeps memory · T22 provider change keeps information · T23 data privacy respected when the provider changes · T24 external search blocked when switched off · T25 system keeps running after Claude Code is closed · T26 update keeps data · T27 development sessions resume from the last point · T28 development sessions do not conflict · T29 natural-language control commands understood · T30 usable without technical knowledge.
- 2026-12-26 late, integration branch: 18 of 18 unit tests pass. Added at library level: T15, T16, T17, T18, T19, T20, T21, T22, T23, T24. Staging: build ran the tests, applied migrations, deployed; `/health` ok. T25 (system runs without a development session) holds for staging: the Worker is deployed and independent of any session.
- 2026-12-26 night, integration branch after merging streams C (channels, PR 39) and D (execution, PR 40): 88 of 88 unit tests pass. New at library level: Telegram in and out with a fake Telegram (once-only, order, retry, unknown senders, groups, files), notices and rule-based daily briefs (part of T7), heavy jobs on the mock runtime (budget, time, off switches, network rules, cancel keeps files: part of T12), Managed Agents wire format against a fake API. Not verified with real services: no real Telegram bot, no real Managed Agents run, no real model call.
- 2026-12-26 night, integration branch after merging stream A (documents, PR 41): 122 of 122 unit tests pass. New at library and route level with invented fixtures: ingestion with de-duplication, PDF/DOCX/XLSX text (Arabic included), kind detection (our quotation against supplier offer), version chains and latest version with conflict flag, keyword search with source and page, permissions on files (parts of T1, T6, T9). No company file has been loaded yet; no OCR.
- 2026-12-26 night, integration branch after merging stream B (brain, PR 42): 171 of 171 unit tests pass. The brain now uses the documents library directly and answers Telegram messages through the channels. All with the mock model: no real model call, so the quality of real Arabic answers and of natural-language control (T29) is unverified.

## 2026-12-26 22:35 UTC, staging on screen (commit e913edc)
- Website staging Worker released by hand (D-045) with the `HQ` binding; HQ staging at the same commit. HQ unit tests 203 (198 pass, 5 skipped without the Office Python libraries), website unit 32 of 32, workspace-to-HQ integration 10 of 10.
- Checked in the owner's browser at the staging workspace: the «العقل» tab appears for the owner, the brain recognises her by her own Access sign-in, and the question about current tasks was answered «ماكو مهام مفتوحة» (a rule, no model call). Maturity: Deployed to staging and seen once on a desktop screen.
- Not verified: a phone, dictation, attachments, approvals with real data, any real model (budget 0), the other two users (not yet added).
