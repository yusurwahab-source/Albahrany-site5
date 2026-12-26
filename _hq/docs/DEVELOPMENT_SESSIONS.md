# DEVELOPMENT SESSIONS

Mechanism: a cloud scheduled task named "ALBAHRANY AI HQ development session" wakes the same development session every 3 hours (created 2026-12-26, first run 2026-12-27 00:57 UTC). It is stopped or paused from the scheduled tasks list in Claude, or by telling the session to stop it. One session only, so runs cannot overlap; a run that finds a turn still working does nothing.

Where the code is: repository Albahrany-site5, folder `_hq/`, integration branch `claude/project-thread-kmj409`. The scheduled session is the planning and integration session; build threads work in their own branches (COORDINATION.md).

Limits: the cloud session cannot read the owner's computer unless it is on and connected; project documents in this folder are then updated at the next connected run. No company documents are moved by these sessions.

Routine: read CLAUDE.md, PROJECT_STATUS.md, MASTER_EXECUTION_PLAN.md and this file; check Git state and run the tests; continue the first executable task; build, test, verify, document; commit; refresh the bundle; write the resume point below. Pause the schedule when every remaining task is blocked; when all approved tasks are done, replace it with a lighter maintenance schedule.

## Log
- 2026-12-26 evening (interactive): T-002 resources created; T-003 done; T-004, T-006, T-010 core implemented and unit tested (10/10); commit b320e6c.
  Resume point: apply migration 0001 to the staging D1 and deploy the staging Worker with a health check (finishes T-002); then T-005 (model layer, resource manager, budgets, mock provider), then T-007 (document ingestion, local first).
- 2026-12-26 late (interactive): code moved into the workspace repository under `_hq/`; T-005 library; staging build trigger created and first deploy verified; coordination rules and workstreams written; build threads A-D opened by the coordinator; three core fixes requested by stream B applied (follow-ups respect the switch, pause applies to background work only, approved records corrected only by an approver) and stream routes matched before the body is read.
  Resume point: merge stream pull requests as they become ready (B's chat contract first, then tell the coordinator so E starts); T-024 roles registry; ask the owner for KG-01 and the monthly AI budget.
