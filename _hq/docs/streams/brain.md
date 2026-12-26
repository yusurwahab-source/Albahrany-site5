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
  attachments?: [{ r2Key, name, mime }],
  envelope?: { trust, replyTo?: { text, fromBrain } }   // trust 'external' = forwarded words: stored, never obeyed
}
result = {
  conversationId, messageId, reply,
  sources: [{ kind, id, title }],               // kind: memory_record | document | task
  files:   [{ versionId, name }],
  pending: [{ kind, id, title, options? }],     // kind: confirmation | question; options: [string]
  cost:    { usd },                             // null when the user may not see costs
  duplicate?: true,                             // already processed: this is the stored reply
  inProgress?: true                             // with duplicate, workspace only: the first run is still working, reload later
}
```

Rules for callers:
- Same `externalMessageId` again: the stored reply comes back. If the first run left no reply, then for 90 s the workspace gets `inProgress` and other channels get `503 in_progress` (try again later); after that one caller finishes the work, without repeating a task or record already stored.
- To answer a `pending` item, send the chosen option (its text or its number) as the next message. There is no second endpoint.
- `telegram_group` is a shared conversation: only `shared` information is ever used in it, whoever asks.
- `r2Key` must start with `inbox/<user.id>/`; anything else is refused, so a caller cannot name someone else's file.
- `reply` is plain text with line breaks. Render it as text, never as HTML.

HTTP (`src/api/chat.js`, `export const routes`; caller already identified):

| Route | Body | Answer |
|---|---|---|
| `POST /api/chat` | `{conversationId?, externalMessageId?, text, attachments?}` | the result above |
| `POST /api/chat/attachments?name=...` | raw bytes, `Content-Type` = file type, up to 25 MB | `201 {r2Key, name, mime}` |
| `GET /api/chat/conversations` | | `{results: [{id, channel, title, created_at, last_at}]}` |
| `GET /api/chat/conversations/:id/messages` | | `{results: [{id, direction, text, attachments, sources, files, pending, created_at}]}` |

## State (2026-12-26)

Tested = unit tests with scripted model answers; also run once in local `wrangler dev` with real D1 and R2 emulation. No real model has been called (budget 0, D-037), so how well a real model follows the protocol in Iraqi Arabic is **not verified**. Not wired into `index.js`, not deployed.

| Part | State | Where |
|---|---|---|
| Conversations, history, once-only processing, resume after a cut-off | Tested | `store.js` |
| Commands by rule, no model call (T-011/D-026) | Tested | `control.js` |
| Conversation loop, evidence checks, fallback without a budget | Tested | `loop.js`, `index.js` |
| Tools: memory, tasks, reminders, projects, arithmetic, settings, skills, heavy jobs | Tested | `tools.js` |
| Digital employees started and finished as real events, switched off by name | Tested | `index.js` |
| Knowledge gaps and contradictions (T-018) | Tested | `gaps.js` |
| Documents | Blocked on stream A; tested against a fake with the agreed interface | `documents.js` |

Acceptance through `handleMessage`: Tests 3, 4, 5, 8 and T15, T17, T18, T24, T29 pass; Test 6 and the gap rule (asked once, answer saved) pass; Test 9 passes for the group and for a narrowed role.

## How it behaves
1. An open question or confirmation is answered first. An unrelated message closes it.
2. Rules next: "record: ...", "register project ...", switches, spend, open work, settings. A clause is a command only when nothing else is left in it; anything else goes to the conversation. "..., no internet" beside a request applies to that request only.
3. Then the model, in a JSON protocol that needs nothing from the provider (D-029). Code decides what is shown: a company statement needs a source read in that turn, a figure must appear in what was read, said or computed, "done" needs something done. One correction, then "I have no documented information".
4. With no budget, key or allowed provider the records still answer, word for word.

Confirmation ("نعم / لا") is required for: budgets, any setting the model proposes, every heavy job (its cost limit is shown), and any change once a document, a forwarded message or an outside tool result has been read in that turn. The person's yes runs the stored action itself, not a new model answer.

## Wiring at merge (planning thread)
```js
import { routes as chatRoutes } from './api/chat.js';
import { handleMessage } from './lib/brain/index.js';
streamRoutes.push(...chatRoutes);
channels.handleMessage = handleMessage;
```
When stream A merges, replace the body of `src/lib/brain/documents.js` with its re-export; nothing else changes. Results need `versionId`, a `title` or `fileName`, and `text` / `page` for chunks; `currentVersion` may add `evidence`.
Extra tools (web search, T-022): pass `deps.tools = { name: { description, args, needs: 'internet', run(ctx, args) -> { data, items? } } }`. A tool is offered only when the plan allows it.

## Known limits
- Figures written as words ("خمسمية") are not checked; only digits are.
- Contradictions are found for figures with the same unit about the same words, not for differences in meaning.
- A person who may not approve cannot replace an approved record: the new statement is saved as a draft with a row in `approvals` (`subject_kind = 'memory_record'`). Whoever records that approval must also call `approveMemory`.
- `model.default` works by choosing that model's tier; with two enabled models in one tier, `pickModel` would need to read the setting.
- `feature.ocr`, `feature.parallel_agents`, `feature.virtual_computer`, `feature.extra_reviews` are stored; the part that owns each function has to read them.
- Uploads under `inbox/` that are never sent are not cleaned up.
- Until stream A merges, a sent file is stored but not indexed, and the reply says so.

No dependency added.

## Resume point
Wire at merge; connect documents when stream A lands; when a budget exists, run the acceptance tests against a real economy and balanced model and tune the prompt.
