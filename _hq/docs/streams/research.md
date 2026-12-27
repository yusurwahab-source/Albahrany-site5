# Stream D: Research (T-022) and studies (T-023)

Maturity: **Tested** with the mock runtime and invented pages. No real research run has been made: the first one is asked from the owner on a card.

## How it works
1. A heavy job names the skill `research` (`startJob(..., { skills: ['research'], network: 'open' })`). Add `docx`, `xlsx` or `company_docs` when the result needs them (at most 3 skills).
2. The agent searches and opens pages in the sandbox and hands in `research.json` (the record) and `report.docx`, made from the record by the skill's script. The script refuses a record that breaks the rules below.
3. The Worker reads the record again with the same rules, then opens every source itself and looks for each quotation on the page. No model is used, so this costs nothing.
4. `GET /api/research` lists research with counts; `GET /api/research/:jobId` gives answer, statements, sources and the result of each check. Both are as private as the job.

## Rules of a record
- Every statement is a **fact** (source and the page's own words), an **inference** (names the statements it rests on and how it follows) or an **assumption** (says why).
- Every figure in a fact must be in its quotation. A converted or calculated figure is an inference. Minus signs and decimal points count.
- A source has title, publisher, address, day read, and publication date or `null` when the page gives none.
- What was not found is listed in `gaps`.

## What our check says
| On a fact | Meaning |
|---|---|
| `quote_found` | the page opened and contains the quoted words |
| `not_confirmed` | every page named for it opened and none contains them: show this to the reader as a warning |
| `unchecked` | a page did not open, or is a PDF, drawn by scripts or longer than 2 MB |

It proves that the words are there, not that they were understood correctly or that the source is right. Report states: `checking`, `checked`, `unchecked` (internet switched off), `invalid` (the record broke the rules; see `problems`).

Pages are opened from the Worker with a generic name, no cookies, only public host names on the usual ports, each redirect tested again, 10 seconds and 2 MB per page, 8 sources per pass. A job limited to named hosts has only those opened.

## Studies (T-023)
Maturity: **Tested** with invented data on a development machine. Test 10 (the AHU study) has **not** been run: it needs a real run and her yes.
- Skill `study`, named together with `xlsx` and `pptx`. One record gives `report.docx`, `model.xlsx` and, made by the agent, `presentation.pptx`. Our check of quotations works on it as on any research.
- Comparison cells and model inputs name the statements they rest on, and their figures must be in those statements; an unknown cell is empty, never estimated.
- The workbook has live formulas and three cases (cautious, base, optimistic): net present value, internal rate of return, payback, break-even. It is a simple model: constant prices, no loans, straight-line depreciation, no tax losses carried forward.
- `verify` works the model out a second time in plain Python and compares, and finds figures on slides that are nowhere in the record or model. It cannot tell a right figure used in the wrong place, and it does not check single-digit numbers.
- **Quality review:** `reviewJob(env, user, jobId, { budgetUsd })` (also `POST /api/jobs/:id/review`) starts a new job of the role `quality_assurance`: a separate sandbox gets the request and the finished files and hands in `review.md` with a verdict. It costs money, so the person confirms it first. `reviewOf` in the job shows which work it belongs to. It works for any finished heavy job.
- A study of this size was estimated at 5 to 20 USD (`COST_TRACKING.md`, not measured). The default limits are 2 USD per task and 30 minutes, so a study needs higher ones for that task, with her yes.

## Limits and switches
- Refused with `internet_off` when `feature.internet_research` is off, and with `research_off` unless `feature.deep_research` is on (off by default; can be set for one project or task).
- An open network is refused for a job with restricted or private content, so such a job must name its hosts.
- Budget, time, attempts and the monthly cap are those of every heavy job (`execution.md`).
- `estimateJob(env, user, { skills })` (also `GET /api/jobs/estimate?skills=research`) returns the lowest and highest cost of up to 20 earlier finished jobs with exactly these skills. With no such job it says `runs: 0`; then show only the cost limit and say that there is no measurement yet.

## Needed from others
1. Done: `checkResearch` runs from the scheduled handler.
2. Stream B: show the estimate in the confirmation of `start_heavy_job`; when a request is research, name the skill with network `open`; on `research_off`, tell the person which switch to turn on.
3. Stream B: offer a review after a finished study (`reviewJob`), with its cost limit in the confirmation.
4. Stream E: a review button and verdict on a finished job, later.
5. Stream E: the research centre page on the two routes above, with the three marks in plain Arabic.
6. Registry rows: `study | Custom | ours | internal | Heavy lane | Test 10 | Experimental: tested locally, not run in the sandbox` and `research | Custom | ours | internal | Heavy lane | Sourced research on the web | Experimental: tested locally, not run in the sandbox`.

## Known limits
- PDFs are not read by our check. Data sheets are often PDFs, so many facts may stay `unchecked`.
- The person's "job finished" notice goes out before our check ends (up to about 5 minutes later with 30 sources).

## Resume point
The owner wants to see the work environment first (2026-12-27), so no trial for now. After her yes: one small real question with no company content, budget at most 2 USD. Compare the marks with a reading of the pages by eye, note the cost, then T-023.
