# Stream D: Research (T-022)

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

## Limits and switches
- Refused with `internet_off` when `feature.internet_research` is off, and with `research_off` unless `feature.deep_research` is on (off by default; can be set for one project or task).
- An open network is refused for a job with restricted or private content, so such a job must name its hosts.
- Budget, time, attempts and the monthly cap are those of every heavy job (`execution.md`).
- `estimateJob(env, user, { skills })` (also `GET /api/jobs/estimate?skills=research`) returns the lowest and highest cost of up to 20 earlier finished jobs with exactly these skills. With no such job it says `runs: 0`; then show only the cost limit and say that there is no measurement yet.

## Needed from others
1. Planning thread, `src/index.js` `scheduled`: `await part('research', () => checkResearch(env));` after `jobs`, importing it from `./lib/research/index.js`. **Until then records are not taken in.**
2. Stream B: show the estimate in the confirmation of `start_heavy_job`; when a request is research, name the skill with network `open`; on `research_off`, tell the person which switch to turn on.
3. Stream E: the research centre page on the two routes above, with the three marks in plain Arabic.
4. Registry row: `research | Custom | ours | internal | Heavy lane | Sourced research on the web | Experimental: tested locally, not run in the sandbox`.

## Known limits
- PDFs are not read by our check. Data sheets are often PDFs, so many facts may stay `unchecked`.
- The person's "job finished" notice goes out before our check ends (up to about 5 minutes later with 30 sources).

## Resume point
After the owner's yes: one small real question with no company content, budget at most 2 USD. Compare the marks with a reading of the pages by eye, note the cost, then T-023.
