# PROJECT STATUS

Last updated: 2026-12-26 (late night). This file in the repository is the source of truth; the owner's local folder holds a mirror plus the company-private notes.

- Plan approved in full (D-023); final directions D-024..D-035 (3D office and digital employees are core).
- Completed and verified: T-001 (code home), T-002 (staging resources and deploy), T-003 (data model). Tested at library level: T-004, T-005, T-006 (keyword part), T-010. 193 unit tests (188 pass, 5 skipped where the Office Python libraries are absent) after merging streams A, B, C, D and the skills preparation. T-024 roles registry (35 digital employees as data) tested at library level.
- Running on staging: Worker `albahrany-hq-staging` (health ok), database migrated. Sign-in is set (D-042) and the owner is the only user; no model key, Telegram token or company data there yet. Production HQ Worker `albahrany-hq` deployed at 6e403d8 (D-043): migrated, 35 roles, cron every minute, owner is the only user, budget 0, runtimes disabled, no company data yet; `/health` not yet checked from a browser. Actual cost: 0.
- Integrated (2026-12-26 night): stream C channels (Telegram bridge, notices, rule-based briefs; fake Telegram only) and stream D execution (heavy jobs; mock runtime, Managed Agents against a fake API only). Cron every minute. Stream A documents (ingestion, versions, search; invented fixtures only) is integrated too. Stream B brain (chat, tools, conversational control; mock model only) is integrated too. Still open: E workspace UI, T-008 first real document set, an approvals decision API (approving a `memory_record` approval must call approveMemory).
- Known red check: the website's branch preview build fails on every branch for lack of a `previews` block; not from HQ code, nothing deployed, owner to decide.
- Parallel build threads (Opus): A documents, B brain, C channels, D execution; E workspace UI starts on B's chat contract. Rules: COORDINATION.md.
- Deploy path: a push to the integration branch touching `_hq/` builds, tests, migrates and deploys staging through Cloudflare Workers Builds. `main` still deploys only the website and only with the owner.
- Needs the owner (none of it blocks current work): monthly AI budget is 0 by her choice for now (D-037), so no real model call yet; later: model API key as a Cloudflare secret, Telegram bot token, mail setup (KG-02). KG-01 answered (D-038).
- Scheduling: planning and integration session every 3 hours, next run 2026-12-27 00:57 UTC.
