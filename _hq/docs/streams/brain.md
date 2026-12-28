# Stream B: Brain (T-011 with natural-language control, T-018)

## Chat contract v1 (settled; additions only from here)

One function, any channel: `handleMessage(env, user, message, deps?)` from `src/lib/brain/index.js`. An ordinary failure (budget, provider, permission) is not thrown: the reply says what happened, in Arabic. It throws `HttpError` only for a bad request (400), a conversation that is not the caller's (404), and `503 in_progress` (below).

```
message = {
  conversationId?,            // continue a conversation; omit to start one
  channel = 'workspace',      // workspace | telegram_private | telegram_group | email
  externalId?,                // channel's own conversation id (Telegram chat id): finds or creates the conversation
  externalMessageId?,         // channel's own message id: the same id is processed once
  replyTo?,
  text,
  attachments?: [{ r2Key, name, mime, kind? }],   // kind 'voice' | 'video_note': kept with the message, never filed as a document
  role?,                      // a name from the roles registry: this employee does this message (added 2026-12-27 for T-037)
  envelope?: { trust, replyTo?: { text, fromBrain } }   // trust 'external' = forwarded words: stored, never obeyed
}
result = {
  conversationId, messageId, reply,
  sources: [{ kind, id, title }],               // kind: memory_record | document | task | project
  files:   [{ versionId, name }],
  pending: [{ kind, id, title, options? }],     // kind: confirmation | question; options: [string]
  role:    { name, title } | null,              // who really did the work; null when nobody did (a command, a refusal, a failed model)
  cost:    { usd },                             // null when the user may not see costs
  duplicate?: true,                             // already processed: this is the stored reply
  inProgress?: true                             // with duplicate, workspace only: the first run is still working, reload later
}
```

Rules for callers:
- Same `externalMessageId` again: the stored reply comes back. If the first run left no reply, then for 90 s the workspace gets `inProgress` and other channels get `503 in_progress` (try again later); after that one caller finishes the work, without repeating a task or record already stored.
- To answer a `pending` item, send the chosen option (its text or its number) as the next message. There is no second endpoint.
- `telegram_group` is a shared conversation: only `shared` information is ever used in it, whoever asks.
- `role` counts for that message only and gives no permission: a yes is still a yes, and a refusal a refusal. Plain records and commands are still done by rule, and then `role` in the result names whoever did them. A role that is off answers that it is off; an unknown name is `400 bad_request` and stores nothing. A second delivery of the same message, and "try again", keep the role of the first try.
- `r2Key` must start with `inbox/<user.id>/`; anything else is refused, so a caller cannot name someone else's file.
- `reply` is plain text with line breaks. Render it as text, never as HTML.

HTTP (`src/api/chat.js`, `export const routes`; caller already identified):

| Route | Body | Answer |
|---|---|---|
| `POST /api/chat` | `{conversationId?, externalMessageId?, text, attachments?, role?}` | the result above |
| `POST /api/chat/attachments?name=...` | raw bytes, `Content-Type` = file type, up to 25 MB | `201 {r2Key, name, mime}` |
| `GET /api/chat/conversations` | | `{results: [{id, channel, title, created_at, last_at}]}` |
| `GET /api/chat/conversations/:id/messages` | | `{results: [{id, direction, text, attachments, sources, files, pending, role, created_at}]}` |

## State (2026-12-26)

Tested = unit tests with scripted model answers; also run once in local `wrangler dev` with real D1 and R2 emulation. A real model has been called on staging since 2026-12-27 (D-052); how well it follows the protocol in Iraqi Arabic is still **not measured**. Wired on the integration branch.

| Part | State | Where |
|---|---|---|
| Conversations, history, once-only processing, resume after a cut-off | Tested | `store.js` |
| Commands by rule, no model call (T-011/D-026) | Tested | `control.js` |
| Conversation loop, evidence checks, fallback without a budget | Tested | `loop.js`, `index.js` |
| Tools: memory, tasks, reminders, projects, arithmetic, settings, skills, heavy jobs | Tested | `tools.js` |
| Heavy jobs name library skills (at most 3): only those switched on, and in production approved, are listed and accepted; the person sees them before the yes | Tested with a stand-in for the job runner | `tools.js`, `index.js` |
| Heavy jobs take a letterhead by name (`identity`) with the company_docs skill: approved ones and `neutral` only, an unknown name is asked back, the choice is shown before the yes; one made for a single party is not offered in the group | Tested with a stand-in for the job runner | `tools.js`, `index.js` |
| Working rules of D-048 (T-040), see below | Tested with invented files and scripted answers | `control.js`, `offers.js`, `mail.js` |
| Digital employees started and finished as real events, switched off by name | Tested | `index.js` |
| "Try again" runs the person's last failed request again, with its files, quoted message and CC, and says what the first try already did | Tested | `index.js`, `store.js`, `control.js` |
| A file is read whole, part by part, by its id (`read_document`); files sent earlier in the conversation are named to the model | Tested with stream A's real library | `documents.js`, `tools.js` |
| Knowledge gaps and contradictions (T-018) | Tested | `gaps.js` |
| Documents: files sent in chat are filed, searched, latest version with its reason, handed over | Tested with stream A's real library | `documents.js`, `tools.js` |

Acceptance through `handleMessage`: Tests 1 (invented files), 3, 4, 5, 8 and T15, T17, T18, T24, T29 pass; Test 6 and the gap rule (asked once, answer saved) pass; Test 9 passes for the group and for a narrowed role.

## How it behaves
1. An open question or confirmation is answered first. An unrelated message closes it.
2. Rules next: "record: ...", "register project ...", switches, spend, open work, settings. A clause is a command only when nothing else is left in it; anything else goes to the conversation. "..., no internet" beside a request applies to that request only.
3. Then the model, in a JSON protocol that needs nothing from the provider (D-029). Code decides what is shown: a company statement needs a source read in that turn, a figure must appear in what was read, said or computed, "done" needs something done. One correction, then "I have no documented information".
4. With no budget, key or allowed provider the records still answer, word for word.

Confirmation ("نعم / لا") is required for: budgets, any setting the model proposes, every heavy job (its cost limit and skills are shown), and any change once a document, a forwarded message or an outside tool result has been read in that turn. The person's yes runs the stored action itself, not a new model answer.

"Try again" (rule, `asksRetry`): a request that failed for the budget, the provider, too many steps, a refused answer or an internal error is kept in `meta.retry` of the reply for 48 hours. The words "try again" and nothing else run it again. Commands, voice notes and small talk in between do not lose it; a later request the model answered does. In the group each person repeats only their own.

What is stored (rule, `parseHoldings`): how many projects or files there are, which projects, the files of one project. Counted in the database within what the person may see (shared only in the group), no model. The words for project are recognised when cut short or with one wrong letter. Anything more specific ("the late projects") goes on to the model, which has `list_projects` (`projects.js`): files by kind, open tasks and last activity per project, or only the projects without a kind of file. Counts cover what the person may see, are left out without the right to them, and are shared-only in the group. `entities.status` holds `registered` (no state recorded) or the state a person stated.

One question in two messages: when the person's previous message is under two minutes old and was not understood (or is still being worked on), a following message of up to three words is read together with it. Its own rules are tried first; thanks, yes, no and the like are never joined.

Language: Iraqi Arabic, unless the last thing the person wrote that is long enough to tell (four Latin words) is in another language, or the message names a language. A reply without Arabic letters is sent back to the model once.

Instructions: the part that is the same for every message comes first; `cacheChars` tells `runModel` how long it is. Provider and `runModel` (shared core) must use it: until then nothing is cached.

## Working rules (D-048)
Held by code, whatever the model writes:
- "Register only": the words or the file are stored and the turn ends; no model, search, job or message.
- "The information only": only the six reading tools exist in that request.
- "Preliminary": the answer starts with a line that says so.
- A letter or e-mail is a draft and says so. There is no sending tool. One added later must carry `sends: true`: it then waits for the person every time, and is not offered when a draft was asked for. An address that appears nowhere in the conversation is refused. A text that mentions an attachment without a file is pointed out.
- "The same CC": taken from the quoted message, or from the only CC line in the last 50 messages of the conversation, and the source is named. None or several: the brain asks, then continues the original request.
- Money figures from documents carry a line with kind, file, project, version, date, page and currency, or say which of these is not written.
- The word profit is refused for the difference between two offers unless a cited source uses it. Figures under different options of one document are never added. A figure from an annex is added to another document's only when the person asks for the sum.
- "The latest offer" (rule, no model): newest file, latest draft, last sent and last approved, each apart. A state counts only when the library returns it as proven; otherwise "no recorded proof".
- "R2 was sent on ..." or "... was approved" (`states.js`, rule, no model): a person's plain statement, never a question, plan or forwarded message. The brain shows the file it understood and records it through `recordState` after the yes, with the person and their words as evidence. Several possible versions: the person chooses. "... was not sent" takes a record back. Recording an approval needs `memory.approve` as well as `document.write`. The model has no tool for this.
- A file from a private chat is stored as the sender's own. It becomes shared when the message says it is for the company, or later with "شارك الملف ويا الشركة". Files sent in the Workspace or the group are shared as before.

Asked of the model only (not provable by code): no design or pricing hidden in an "information only" text, no sum of alternatives stated in words, scope compared before a difference is judged.

## Wiring
Wired in `index.js` by the planning thread (3524bc1).
`src/lib/brain/documents.js` already points at stream A's library.
Extra tools (web search, T-022): pass `deps.tools = { name: { description, args, needs: 'internet', run(ctx, args) -> { data, items? } } }`. A tool is offered only when the plan allows it.

## When the brain asks, and where counts come from
- A learning question is added to a calm answer only when the request is about it (two shared words, `related` in `gaps.js`), at most one a day. "شنو الأسئلة المفتوحة" lists what is open, also questions left unanswered before; not in the group.
- A contradiction is asked about only when the answer cites one of its sides. Two files of one kind in one project (or with no known project), one of them marked by name or revision as revising, may differ: both are shown with their versions.
- A model reply that states a number of projects is sent back unless `list_projects` ran in that request.

## Project state and office roles (brain's part of T-024)
- States: `open`, `on_hold`, `done`, `cancelled`, in `entities.status` (no migration). "مشروع X خلص" is recorded by rule at once, needs `memory.write`, and is undone by saying another state; each change is the event `project.state {from, to}`. Longer sentences go to the model's `set_project_state`. A state is never inferred.
- `list_projects` gives `state`, `state_since` and `overdue_tasks` (open tasks past their due time), and filters by `state`. "Late" is not a state: it means overdue tasks.
- `document_controller`, `project_manager` and `executive_assistant` are chosen for their kind of request after the specialists. Rule answers that are their work (latest offer, project state, task list) write `role.started` and `role.finished` too; a role that is off refuses. 
- Tools and skills per role are in the registry (`definition.tools`, `definition.skills`, migration 0201). An executive role owns its tools: when the model or a confirmed action uses one, that role starts (once per turn) and finishes, and a role that is off takes its tools away. For the other roles the lists only guide the model.
  - `executive_assistant`: tasks and reminders. `knowledge_manager`: saving, correcting, open questions. `document_controller`: the current document. `project_manager`: registering, states, the list. `operations_manager`: `review_work`. `coordination_officer`: `check_coordination`.
- `office.js`, by rule and as tools, without a model:
  - "شنو المتأخر / الشغل الواقف": late tasks, tasks without an update for 7 days, approvals waiting for the asker for 2 days, projects recorded as open without movement for 30 days.
  - "شوف التعارضات / شغل مكرر": open tasks with nearly the same title in one project (a suspicion), tasks with no one assigned, open tasks on projects that are not open, contradictions not settled (private chats and workspace only).
- Both answer when asked. The coordination pass below runs them on a schedule when that is switched on.

## Coordination engine (T-025, Test 13)
- **Links** (`depend.js`, table `dependencies`, migration 0202): a document, record or task was built on a document or an approved record. Only a person states a link, in conversation (`link_items`, confirmed with a yes once files were read; `show_links` shows both directions). A circle is refused. A link needs `memory.write` and both ends visible to the person.
- **Changes** (`coordination.js`, `runCoordination(env, nowMs)`, for the scheduler): another version of a document is approved, an approval is withdrawn, or an approved record is replaced by an approved one. Everything built on it, near or far, gets a row in `review_flags` once. A newer file that nobody approved is not a change; it is only listed under "built on an older version" when the source has no approved version.
- **Tasks**: one review task per change, person and project, with a notice and a follow-up after 2 days (the core follow-up tells the requester about silence). The person is the one who does the task, filed the current version, or stated the record; the owner when that person may not see it. `received` is true once the notice was read or the task written on. Closing the task closes its flags.
- **Privacy**: a flag, its task and its notice are as narrow as the narrowest item on the way.
- **Internal review**: `feature.internal_review`, off by default, "شغل المراجعة الداخلية". Sunday 08:00-12:00 Baghdad, once, to each owner: `review_work`, `check_coordination`, failures repeated 3 times in the week, AI cost of the week and month.
- **Guards**: no model call anywhere in the pass, so it costs nothing; asking about the result in conversation goes through the usual budget. Each item is visited once per change, each event handled once, one pass at a time (lease), and nothing the pass writes is a change it reacts to. It waits while background work is paused or the coordination officer is off, and catches up afterwards. With automations off, for all or one project, flags are kept and no task is opened until they are on again.
- **Needed in `src/index.js`** (planning thread), before the `channels` part: `await part('coordination', () => runCoordination(env));` with `import { runCoordination } from './lib/brain/coordination.js';`. Until then nothing runs by itself.
- `start_heavy_job` passes the working digital employee as `role` (T-021).

## Engineering roles (T-027)
- `roleFor` sends a request to the HVAC, fire, elevator or BMS engineer when it has an engineering word (equipment, load, select, design, specifications, similar) and names a discipline; the first discipline named wins. Quantity tables go to the quantity surveyor, a technical review to the engineering reviewer. Quotations stay with the quotation specialist.
- Each engineering role has a working guide (`definition.guide`, migration 0203), given to the model with the role. General practice only: no company data and no code figures.
- `similar_projects` (`engineering.js`): searches the files for each keyword apart, groups by project, most matches first, with what was missing and what was found nowhere. Files that could not be read are not searched.
- `equipment_list`: code writes the list under the reply. A line needs a source read in this turn or a named assumption; its figures must be in that source, in the user's words or worked out by `calculate`; prices are refused; an unknown quantity is written as unknown.
- Every engineering answer and list ends with the note that the responsible engineer has to review it. "The information only" gets neither a list nor the note.
- Who the responsible engineer is, is not recorded: approval of a list has no button yet; a file made from it is approved like any document.

## Early alerts (T-030)
- `src/lib/brain/alerts.js`: `findAlerts` finds by rule, with the reader's own rights: tasks without a date and untouched for 14 days, recorded promises past their date, our quotations marked sent with no signed contract filed since, reviews nobody did, and for the owner also long overdue tasks of others, stalled projects, unsettled contradictions and a day whose AI cost is at least 1 USD and 3 times the usual one. No model call, nothing changed, nothing sent outside.
- Routing: the person responsible hears first; the owner hears when it stays open (7 or 14 days) or when only the owner can decide. The list shows "needs your decision" before "to follow up".
- `runAlerts` runs inside `runCoordination` (its lease and pause apply), once a morning per person between 09:00 and 13:00 Baghdad, at most 7 items, through `notice.pending` (kind `early_alert`). `alerts_told` (migration 0204) keeps what was told: again once after 14 days, then left alone; a settled finding is forgotten.
- Off by default (`feature.early_alerts`): "شغل التنبيه المبكر". "شنو يحتاج انتباهي" shows everything at any time, in a private chat only. Halted follow-ups (`feature.auto_followups`) and done or cancelled projects are respected.
- Not covered: the validity date of a quotation (not stored as a field), an answer to a quotation that is not a signed contract, and the margin check (waits for the margin rules, KG-09).

## Research jobs (brain's part of T-022)
- `start_heavy_job` with the `research` skill always asks for the open network. Before the person is asked, the brain refuses when internet use or deep research is off (naming the words that switch it on), when the request said "our files only", or when private content was used in the conversation.
- The confirmation shows what earlier jobs with the same skills cost (`estimateJob`), or that there is no measurement yet, beside the cost limit.
- A switch turned off between the question and the yes is explained in Arabic (`REFUSED` in `index.js`).
- Company files together with an open network are refused while the job is prepared, before the person is asked; the reason is given in Arabic and offers two separate jobs.

## Research, creative and governance roles (T-033)
- `roleFor` order: named specialists, makers (final check, presentation, design, content), engineers, then research, development, risk and security, then office work. A design or a post about a discipline is not engineering.
- Each of the 13 roles has a guide (migration 0205). The three study roles reach for the `research` skill, the presentation role for `pptx`.
- Answers of the creative roles end with the note that nothing is published before the owner approves. The brain has no publishing tool: batches are published by the separate media agent (`media-automation`). There is no live link between the two yet.
- **Checks of their own** (`checks.js`, migration 0206), from the records and without a model. Each has a tool for the model and a short request answered by rule:
  - security reviewer: `security_check`, "راجع الأمان": who may change what, refused attempts, changed settings, roles and Telegram links. Needs `events.read`; private chat only; no names of private items.
  - automation engineer: `find_repeated_work`, "شنو الشغل اللي يتكرر": tasks and the person's own requests that came back on 3 different days in 60 days.
  - skills developer: `review_skills`, "راجع المهارات": runs, unfinished runs, average cost, never used. It does not judge the files a skill made.
  - risk analyst: `project_risks`, "راجع مخاطر مشروع ...": late and unowned tasks, sent offers without a contract, changed sources, missing papers, no movement.
- `LIMITS` in `checks.js` says what each of the four cannot do; code writes it under their answers.
- The date and the hour support only a date or an hour in an answer, never an amount or a quantity (`nowFigures`).

## Studies and their review (brain's part of T-023)
- `study` follows the internet rules of `research`.
- When a study has finished, `offerReviews` (in the coordination pass) sends its owner one notice, kind `review_offer`. "راجع الدراسة" prepares the review with its cost limit; only a yes starts it (`review_heavy_job`, also for other finished jobs through the model).
- The review counts on the same task as the work, so the limit shown is what `budget.task_usd` has left for that task.

## What each employee says about itself (`profiles.js`, for T-037)
- `roleProfiles(env, user)`: per role `can`, `cannot`, `waiting: [{ code, text }]`, `ask`, `without_ai`. Stream E spreads it into `team()`; history and "working" stay with that page.
- `can` comes from the tools the role has now. Files and studies are named only when heavy work is on, a runtime is enabled with its secret, and the skill may be used in this environment. A new tool needs words in `ABILITIES`; a new role needs a `PROFILES` entry (tested).
- `test/unit/brain-role-sheet.test.mjs` is the evidence sheet: one sample request (`ask`) for each of the 35 roles, checked by the event of the role that handled it. It proves routing with a scripted model, not the quality of real answers.
- Routing added: technical researcher, accounting, supplier follow-up, client follow-up, cost estimate. The commercial roles still have no guide of their own (T-028).
- When a heavy job is offered (the rule, in one place): `planWork` in `resources.js` switches the sandbox on only for an advanced request ("study the whole project") with heavy tasks on. The brain widens that in `think()`: a role whose tools include `start_heavy_job` is offered it for its own request too, when the request is not lightweight, heavy tasks are on, and a runtime is enabled with its secret. Offered is not started: every heavy job, by either way, waits for a yes to its cost limit. Deep research is not widened; it needs its own switch. The comment in `resources.js` ("never automatic: only for an advanced request") describes the first half only; proposed wording for its owner: "only for an advanced request; the brain also offers a job to a role whose work it is (brain.md), and each one waits for a yes".

## Security review (T-036, the brain's and the channels' part)
Reviewed 2026-12-27 by reading the code of the brain, `api/chat.js`, `api/telegram.js` and `channels/`, and by tests with a scripted model that does what an injected instruction asks (`brain-security.test.mjs`; each hole in the brain was seen failing first). **Not covered:** a real model, a real Telegram chat, the workspace page and the website's proxy.

| Found | Weight | Now |
|---|---|---|
| Content read from a file made writes wait for a yes only in the same turn. The summary carried the file's words into the next turns, where a tool could act on them. | High | A reply made from outside or private content is marked, and while it is among the last ten messages, writes wait. The same for file text shown without a model |
| A quote of the brain's own message on Telegram was fully trusted, also when that message repeated a file | Medium | Trusted only when the message is found in this conversation and carried nothing from outside |
| The question before the yes left things out: details and date of a task, the person and time of a reminder, which task was changed, what a correction replaces, which job is stopped | High | It names all of them. A yes covers what is written in it |
| A private note read in a turn could end up in a task or record that everybody sees | High | Such a turn waits for a yes and says that shared work is seen by all |
| A partner's private question that had no answer was listed word for word among the owner's open questions | Medium | It stays with the person who asked. The owner no longer sees what the others asked in vain |
| From the group, a task that is not shared could be updated by its id, and its title was then shown there | Medium | Refused as "no such task"; the same for stopping a job |
| `record_gap` and the project list asked for no permission, and a file could plant a question | Low | Both ask for one; a question from a file waits for a yes |
| A yes still ran the tool of an employee who had been switched off for the project after the question | Low | Checked again at the yes |
| Settings and paid jobs were put to people who may not do them, and refused only after their yes | Low | Refused before the question |
| A reminder to somebody else arrived as the system's own words | Low | It says who it is from |
| Text sent through an inline bot (`via_bot`) counted as the sender's own words | Low | External, like a forwarded message (`channels/inbox.js`, stream C's file) |
| A file name could hold line breaks and direction marks | Low | Removed |

Looked at and found in order: the caller cannot choose the channel, the trust or somebody else's conversation over HTTP; the webhook secret; unknown senders, bots and channels; forwarded messages run nothing, not even "yes"; a group works only after an administrator connects it and only when addressed; one-time links; only the person who was asked can answer; files leave for a chat only after a permission check at sending time.

**What a partner can and cannot reach** (a test runs every tool as every role, and as a user without permissions):
- Can: search, read and write shared and restricted company knowledge, files, tasks and projects; state that a file was sent; see costs and the activity check; start paid jobs within the limit, after a yes, and stop their own.
- Cannot: change settings, budgets, models or employees; approve knowledge, files or letterheads; replace a record the owner approved (it becomes a draft); stop somebody else's job; see anybody's private notes, files or open questions.
- Staff: the same, without starting, reviewing or stopping paid jobs.

**Fewer questions after a file was read** (`order.js`). Reading never waits. A new task, reminder or record is done at once when the message itself orders that kind of work and every word, figure, person and project in it stands in the message (other forms of a word count, a time needs some mention of time, and what was stored is then shown with its time). So nothing in it can have come from the file. The question stays for: a question, a negation, messages over 300 characters (often pasted text), and every change to something that is there already (task state, corrections, project state, links, jobs, settings).

What remains:
- The mark lasts ten messages, and a reply that only repeats an earlier marked reply is not marked again. Otherwise one file would make a Telegram chat ask for ever.
- A colleague's shared notes and tasks count as inside words. Someone who copies an outside text into one makes it trusted.
- Whether a real model resists an instruction in a file is not measured. The barrier is that the code asks before anything is changed; what the reply says can still be coloured by the file.
- Text quoted from another chat (`external_reply`) is not passed to the brain at all, so the person gets an answer without it.

## Learning how to work (T-032, `learn.js`, migration 0207)
- **Teach:** the owner writes «علم مهندس التكييف: ...», «تعلم: ...» for all work, or «من هسه دايماً ...». Nothing is spent or changed before a yes.
- **Trial:** up to two requests (the owner's own last ones for that employee, then the role's sample) are answered twice, side by side: with the version in use and with the new one. Tools that write or send are not offered, and there is no internet or heavy work. The model calls count against the budgets like any other.
- **Decision:** a version that loses an answer the old one had, that gave no answer at all, or whose trial was stopped (budget, provider) is not offered. Otherwise the owner sees both answers and says yes or no. A yes is refused when another version was approved since the trial.
- **Take back:** «رجع تعليمات مهندس التكييف» returns to the version before, at once. Every version stays in `role_instructions` with its result.
- An instruction is text for the model, placed under the rules. Permissions, approvals and the checks on an answer are code, so it cannot change them. It applies to everybody who asks that employee. Only `roles.write` (the owner) teaches.
- **Corrections:** «جوابك غلط» after an answer is kept in `lessons` with the answer and the employee; the words are shown only to the person who said them.
- **Review:** «راجع أداءك» or «شنو تعلمت» counts the last 30 days by rule: answered, not found, not finished and why, corrected, and the instructions in force. An employee corrected three times or more is named, with how to teach it. The brain writes no instruction by itself.
- **Not covered:** the packaged heavy skills (`_hq/skills/`) ship with the code. Their versions change by a tested release and go back with it, not from the chat. The trial compares outcomes by rule; whether an answer is better is the owner's judgement.

## Website requests (HQ side of T-034, `website.js`, migration 0208)
**Contract for the website Worker (stream E, staging first).** The way in is a named entrypoint, not a route: only a Worker of this account that binds it can call it, and the public address of HQ never reaches it. So there is no shared secret to set or leak.
```jsonc
"services": [ { "binding": "HQ_INTAKE", "service": "albahrany-hq-staging", "entrypoint": "websiteIntake" } ]
```
`env.HQ_INTAKE.fetch('https://hq.internal/requests', { method: 'POST', body: JSON.stringify({ id, services, name, contact, text }) })`
- `id`: the reference, `AB-2026-0001`. `services`: list of keys from `_build/services.json`; an unknown key becomes `other`. `name` up to 120, `contact` up to 250 (telephone and e-mail in one line), `text` up to 5000 characters; longer is cut. No attachments. All five are required.
- `201 { ref, created: true }`, or `200 { ref, created: false }` when the reference is already there: sending again is safe, and the first content stays. `400` = against the contract, do not repeat. `5xx` or a thrown error = try again later.
- Call it after the request is saved, with `ctx.waitUntil`. A failure here must never change what the visitor is told. HQ must be deployed with the entrypoint before the website binds it.

**What happens.** One opportunity and one shared task, "follow up request AB-…", requested by the owner, with nobody assigned and a follow-up after 24 hours. No model call, search, message or project. The task is the state: when it is closed, the request leaves the list.

**A visitor's words are never ours.** The task holds only the reference and the service. The text is stored in `opportunities`, shown line by line as a quotation with a note that it is a visitor's and unconfirmed, and reading it marks the conversation as outside text: anything that writes then waits for a yes, in the next message too. Contact details are not shown in the group.

**In the chat, by rule:** «شنو طلبات الموقع» and «طلب AB-2026-0001»; the model has `website_requests`, and the sales role works with it. In `sources` the kind is `opportunity`, with the reference as id.

Checked in local workerd with two Workers: the binding answers 201, 200 and 400, the public address 404. Not deployed.

## Answer quality and work that is handed over (2026-12-27)
**Attempts** (`brain_attempts`, migration 0210, `src/lib/brain/trace.js`). One row per model call, tool call, reading, check and delivery: request, release, plan rule, model, role, tool, state of the reading, passages, matches, time, cost, stop reason, code. Codes: `JSON_INVALID`, `OUTPUT_TRUNCATED`, `SOURCE_MISSING`, `FACT_CONFLICT`, `UNSUPPORTED_NUMBER`, `IMAGE_NOT_READ`, `TOOL_UNAVAILABLE`, `BUDGET_BLOCKED`. Never a text, name, figure or the reason in words. A `deliver` row means the reply was stored; that it reached the person is checked in the page.

**Files.** `files` holds only what the answer hands over, once per version id; the person's own attachments are in `stored`. A stored file is not a read one: `read_document` reads a picture or the scanned pages of a PDF only when their content is asked for (`vision.js`; two readings must agree on figures), and the text is kept with its version, page and confidence.

**Claims** (`claims.js`, `units.js`). A figure needs its own currency, unit, party and version in a source. What the person wrote is an input for a calculation, not a company source. One repair per kind of mistake, then the wrong claim is dropped and the rest is kept. A write is never repeated by a repair.

**Hand-overs** (`team.js`, migration 0211). `brain_delegations`: goal (a fixed word), allowed versions, role, cost limit, status, code, output. `brain_outputs`: the result. Unique per message, role and goal, so a retry finds the work instead of paying again. Four employees work on request: document_controller, engineering_reviewer, quotation_specialist, executive_assistant. Clear cases go by rule; otherwise the model has one tool, `delegate`, which lists only those who are available. A colleague reads only the files it was given and cannot delegate further.

**Comparison of offers.** Controller finds the versions by rule; the quotation specialist makes the table in one call, each cell with a quotation; code checks every cell against its offer and asks again for the wrong ones only; `quality_assurance` checks currency and scope by rule. No difference across currencies, no verdict on scopes that differ. An unchecked table is not shown.

**Native tool use** is behind `feature.native_tools` (off): `protocol.js` has both protocols, permissions and argument checks are the same.

**Names, versions, days.** A project is recognised by its registered name, the part before or inside the brackets, or one telling word after "project", "for" or "in" when a single project has that word (`findProject`, `hintedProject`). `list_documents` and `read_document` name the earlier files of the same document in `older_versions`. The prompt lists the coming 14 days with their weekdays; such a date may be said about a task, never as a fact of a file. "Record a task ..." goes to the assistant whatever the task is about.

**Thinking** follows the model's own level unless `model.effort` (low, medium, high) is set.

**Test.** `test/eval/`: `cases.json` (questions), `answers.json` (reference answers, never sent to a model), `drive.js` (runs them in the workspace page).

## Backups (T-035)
The daily copy of the database, its state on the system page and the way back: [backup.md](backup.md).

## Known limits
- Links are only those people stated; the brain does not find dependencies in files by itself. Production holds none yet.
- A review task lists the items; they are closed together, not one by one.
- Project names have no visibility: everyone with `memory.read` sees them, also when registered in a private chat (kept so on purpose, D-038).
- Figures written as words ("خمسمية") are not checked; only digits are.
- Contradictions are found for figures with the same unit about the same words, not for differences in meaning.
- A person who may not approve cannot replace an approved record: the new statement is saved as a draft with a row in `approvals` (`subject_kind = 'memory_record'`). The core approvals endpoint calls `approveMemory`.
- `model.default` works by choosing that model's tier; with two enabled models in one tier, `pickModel` would need to read the setting.
- `feature.parallel_agents`, `feature.virtual_computer`, `feature.extra_reviews` are stored; the part that owns each function has to read them.
- "The same CC" looks in the conversation only, not in stored e-mail files.
- Alternatives are recognised by the words option or alternative (خيار، بديل) before the figures.
- Files filed as shared from private chats before this change keep their visibility.
- A request that failed before `meta.retry` existed cannot be repeated by "try again"; it has to be sent again.
- Uploads under `inbox/` that are never sent are not cleaned up.

No dependency added.

## Resume point
A budget exists on staging (D-052). Run the acceptance tests against a real economy and balanced model and tune the prompt.
