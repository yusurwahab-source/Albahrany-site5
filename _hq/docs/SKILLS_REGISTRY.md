# ALBAHRANY SKILLS LIBRARY: registry

Classes: Imported (used as is) · Adapted (rewritten for Al Bahrany) · Custom (written by us) · Experimental (not yet passed tests) · Approved (passed tests in OUR runtime and accepted by the owner).
Rule (D-017): copying a SKILL.md is not integration. Status becomes Approved only after its test cases pass in our execution environment. Nothing is integrated yet.
Record fields per skill (kept in the skills table and mirrored here): name, description, source repository, commit/version, licence, purpose, dependencies, required permissions, execution environment, inputs/outputs, test cases, evaluation results, known limitations, usage history, cost, last update.
Loading: only skill names and one-line descriptions are in the model context; the full skill is loaded when chosen (dynamic loading).

| Skill | Class | Source | Licence | Runtime | Needed for | Status |
|---|---|---|---|---|---|---|
| pdf | Imported | anthropics/skills (inspected 2026-12-26; commit to pin at import) | Apache 2.0 | Heavy lane (Python) | Reading scans/tables, generating PDFs | Planned |
| xlsx | Imported | anthropics/skills | Apache 2.0 | Heavy lane (Python + LibreOffice) | Excel analysis and generation | Planned |
| docx | Imported | anthropics/skills | Apache 2.0 | Heavy lane | Contracts, reports | Planned |
| pptx | Imported | anthropics/skills | Apache 2.0 | Heavy lane | Presentations | Planned |
| skill-creator | Imported | anthropics/skills | Apache 2.0 | Development / heavy lane | Writing and evaluating our skills | Planned |
| internal-comms | Adapted | anthropics/skills | Apache 2.0 | Fast lane | Arabic briefs and reports | Planned |
| doc-coauthoring | Adapted | anthropics/skills | not stated in folder (check at import) | Fast/heavy | Drafting proposals and specs | Planned |
| proposal-strategy | Adapted | agency-agents: sales-proposal-strategist | MIT | Fast/heavy | Quotation Specialist | Planned |
| project-management | Adapted | agency-agents: project-manager-senior, project-shepherd | MIT | Fast | Project Manager | Planned |
| financial-analysis | Adapted | agency-agents: finance-financial-analyst, accounts-payable-agent | MIT | Heavy | Financial Analyst, Accounting Assistant | Planned |
| executive-summary | Adapted | agency-agents: support-executive-summary-generator | MIT | Fast | Daily intelligence | Planned |
| reality-check | Adapted | agency-agents: testing-reality-checker | MIT | Fast/heavy | Quality Assurance | Planned |
| sales-enablement, competitor-profiling, customer-research, pricing | Adapted | coreyhaines31/marketingskills | MIT | Fast/heavy | Sales, Market Intelligence, Marketing | Planned |
| document-control | Custom | - | ours | Fast | Version detection; supplier offer vs our quotation; signed vs draft | Planned (needed for Test 1) |
| company-memory | Custom | - | ours | Fast | Save / recall / correct / supersede with source and approval | Planned |
| task-followup | Custom | - | ours | Fast | Tasks, reminders, escalation | Planned |
| coordination | Custom | idea: MemPalace task life-cycle | ours | Fast (rules) + weekly AI review | Chief Coordination Officer | Planned |
| deep-research | Custom | - | ours | Heavy | Test 10 | Planned |
| hvac / fire / elevator / bms engineering, quantity-survey, procurement, cost-estimating | Custom | company documents + Engineering Studio | ours | Fast/heavy | Engineering and commercial roles | Planned; outputs need the responsible engineer's approval |
| ui design aid (impeccable or ui-ux-pro-max) | Imported | pbakaus/impeccable or nextlevelbuilder | Apache 2.0 / MIT | Development only | Workspace UI, virtual office | Optional |
Not adopted: OpenClaw (platform), MemPalace (engine), n8n, Agent-Reach. Details: 12-integrations/reference-projects-evaluation.md.

## Sourcing rule (D-022, owner, 2026-12-26)
Before building any capability, search for an existing trustworthy solution (GitHub, official skills libraries, MCP servers, agent and automation frameworks, engineering libraries, research, document-processing, memory and coordination systems). Order of work: Research, Evaluate, Reuse, Customize, Test, Integrate.
- Free and trustworthy components may be adopted without a separate approval, only inside the isolated development environment and only after the checks below are recorded here.
- Checks per component: source repository and pinned commit, licence (commercial use), maintenance state, what code it runs and what network or file access it needs, dependencies, test result in our runtime.
- Owner approval is still required for: any added cost, sensitive permissions, anything that sends or exposes company data, anything touching production.
- Not adopted for popularity alone; nothing is added that the current task does not need.

## Libraries in the Worker (D-022)
| Package | Version | Licence | Source | Use | State |
|---|---|---|---|---|---|
| unpdf | 3.1.0 | MIT (bundles PDF.js, Apache-2.0) | github.com/unjs/unpdf | PDF text in the Worker | Tested in unit tests and local workerd |
| fflate | 0.8.4 | MIT | github.com/101arrowz/fflate | unzip .docx and .xlsx | Tested in unit tests and local workerd |
| tesseract.js (with tesseract.js-core) | 7.0.0 | Apache-2.0 | github.com/naptha/tesseract.js | OCR of scans on the owner's computer only (`_hq/scripts/ocr-folder.mjs`), never in the Worker | Tested on invented pages only; not yet run on real scans |
| @tesseract.js-data/ara, /eng | 1.0.0 | MIT package; trained data is the integer form of Tessdata Best, Apache-2.0 (per the package README, read by stream A) | github.com/naptha/tessdata | Arabic and English language data for the OCR above | Same as above |
| @napi-rs/canvas | 1.2.1 | MIT; compiled file bundles Skia (BSD-3-Clause) and others, four MPL-2.0 CSS libraries, 8 components with no stated licence: fine for local use, review before passing the file to anyone (read by stream A) | github.com/Brooooooklyn/canvas | Renders PDF pages to pictures for OCR, local script only | Same as above |
| @anthropic-ai/sdk | ^1.20.0 | MIT | github.com/anthropics/anthropic-sdk-typescript | model provider, Managed Agents | Fake API only, no real call |

## Heavy-lane document skills (T-020, prepared 2026-12-26)
Source of all: https://github.com/anthropics/skills at `719bc4d770751e89b8937629f83a2f87bcdef070`, Apache-2.0 (licence files checked again by the planning thread at that commit). Details and limits: `docs/streams/skills.md`.

| Skill | Class | Source | Licence | Runtime | Needed for | Status |
|---|---|---|---|---|---|---|
| pdf | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Reading offers and catalogues, forms, PDFs | Experimental: implemented, not run in the sandbox |
| xlsx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | BOQs, price comparisons, cost sheets | Experimental: implemented, not run in the sandbox |
| docx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Letters, contracts, reports | Experimental: implemented, not run in the sandbox |
| pptx | Adapted | anthropics/skills @719bc4d | Apache-2.0 | Heavy lane | Presentations | Experimental: implemented, not run in the sandbox |
| skill-creator | Reference | anthropics/skills @719bc4d | Apache-2.0 | Development only | Writing and evaluating our skills | Not copied: its scripts need the `claude` command line |
| defusedxml 0.7.1 | Vendored package | pypi.org/project/defusedxml/0.7.1 | PSF-2.0 | Inside the skill packages | Needed by the upstream scripts | Hash checked by a test |

Production refuses every skill whose status is not `approved`; approval needs a real sandbox run and the owner's look at the result.

