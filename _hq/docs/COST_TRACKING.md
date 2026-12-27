# COST TRACKING

## A. Unit prices used (list prices checked 2026-12-26; they change)
- Cloudflare Workers Paid: USD 5 per month minimum; includes 10M requests, D1 5 GB and 25B row reads, Queues 1M operations, Vectorize 50M queried / 10M stored dimensions, Workflows, Durable Objects allowances. R2: 10 GB free tier.
- Cloudflare Containers: included 25 GiB-hours memory, 375 vCPU-minutes, 200 GB-hours disk; then USD 0.000020 per vCPU-second, USD 0.0000025 per GiB-second.
- Cloudflare Browser Run: 10 browser-hours per month included, then USD 0.09 per hour.
- Models (per million tokens, input / output): Claude Haiku 5.5 0.10 / 0.50; Claude Sonnet 5.6 2 / 10; Claude Opus 5.6 4 / 20.
- Hosted agent sessions: USD 0.08 per session-hour; web search USD 10 per 1,000 searches.
- Telegram Bot API: no charge. Email on our own domain: depends on the mail setup (unknown, KG-02).
- Speech-to-text: Workers AI Whisper, pay per audio minute (small; exact rate to confirm when implemented).

## B. Cost per unit of work [estimates, to be replaced by measured numbers from the event log]
| Unit | Estimate |
|---|---|
| Simple chat turn / task command (small model) | USD 0.001-0.005 |
| Question over company files with retrieval (mid model) | USD 0.01-0.05 |
| Voice note (transcription + understanding) | USD 0.01-0.03 |
| Daily brief per user | USD 0.02-0.08 |
| Document generation (quotation draft, Excel) in the heavy lane | USD 0.3-2 |
| Deep research with report + Excel + presentation (Test 10 size) | USD 5-20 |
| One-time indexing of the 131 current files | USD 1-5 |

## C. Monthly scenarios for three users [estimates]
| Item | Light | Normal business | Heavy professional |
|---|---|---|---|
| Assumed activity | 30 messages/day, 5 heavy tasks, 1 deep research | 100 messages/day, 40 heavy tasks, 4 deep researches | 300 messages/day, 150 heavy tasks, 15 deep researches, frequent sub-agents |
| Base infrastructure (Cloudflare) | 5 | 5-10 | 10-25 |
| Storage | 0-1 | 1-3 | 3-10 |
| Models, fast lane | 3-8 | 15-35 | 50-100 |
| Heavy lane (execution + its model use) | 3-10 | 40-80 | 200-450 |
| Deep research | 5-20 | 20-80 | 75-300 |
| Browser automation | 0 | 0-2 | 2-10 |
| Voice | 0-1 | 2-4 | 5-15 |
| Total per month (USD) | about 15-45 | about 85-215 | about 350-900 |
| Per user | 5-15 | 28-72 | 115-300 |
The earlier "20-50" figure applied to the old, smaller scope and is replaced by this table.

## D. Controls
Model routing (small model by default, stronger only when needed); prompt caching of the stable system/skills prefix; selective retrieval instead of sending whole files; dynamic skill loading; on-demand compute that sleeps; per-task dollar budget and time limit; monthly cap with alerts at 50 / 80 / 100 percent; cost recorded per request, task, skill, role and user in the events/costs tables and shown in the workspace.

## E. Actual spend
None yet (nothing is deployed). First entries appear when the HQ Worker starts calling models.
