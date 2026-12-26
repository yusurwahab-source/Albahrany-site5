# Stream C: Channels (T-015, delivery part of T-010, rule-based part of T-017)

## State
| Part | State |
|---|---|
| Telegram inbound (private and group), files to R2, retry, ordering, albums | Tested with a fake Telegram; smoke-tested in local `wrangler dev` with real local D1 and R2 |
| Outbound: replies, files, delivery status, rate limits | Same (sending files: unit tests only) |
| Notices: reminders and follow-ups to Telegram and `GET /api/notices` | Same |
| Morning brief and evening summary from tasks and approvals, no model call | Tested (unit) |
| Optional email archive copy | Hook tested with a fake; no real mail sender exists |
| Integrated, deployed, tried with a real bot | No |

## Blocked
- A real bot: the owner creates it in Telegram, and the token is entered as a Cloudflare secret (never in chat or Git).
- Each user's Telegram numeric id must be put in `users.telegram_id`. A person who writes to the bot before that is dropped and logged; the id is in the `access.denied` event.
- The rest of T-017 (agenda, quotations, changes in documents) waits for those data sources.

## Wiring needed (planning thread)
```js
import { handleMessage } from './lib/brain/index.js';
import { makeRoutes } from './api/telegram.js';
import { runChannels } from './lib/channels/run.js';
const channels = { handleMessage, getFile: async (env, user, versionId) => ({ bytes, name, mime }) };  // adapt stream A's getFile
streamRoutes.push(...makeRoutes(channels));
// at the end of scheduled(): await runChannels(env, channels);
```
1. Cron every minute (`"triggers": { "crons": ["* * * * *"] }`): it drives reminders, retries and briefs.
2. Pass the Worker's `ctx` to route handlers as a fifth argument. Without it the webhook still works, but work stops if Telegram gives up waiting.
3. Cloudflare Access must not cover `/telegram/webhook`; it checks its own secret.
4. Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (random, `A-Z a-z 0-9 _ -`). Variable: `TELEGRAM_BOT_USERNAME`. Then the owner calls `POST /api/telegram/webhook` once.
5. No dependency was added.

Until `handleMessage` is passed, incoming messages are stored and wait.

## Behaviour
- **Once:** the key is (chat, message id), not `update_id`, which Telegram may restart at random after a quiet week. A message is stored before Telegram gets its 200.
- **Order:** one message at a time per chat, oldest first among those that have arrived; one that arrives late waits for the one being handled. An album becomes one brain message.
- **Retry:** three attempts, then the sender is told. A 4xx refusal from the brain is not retried.
- **Who:** only active users with a matching `telegram_id`. Bots, channels and anonymous admins are ignored (loop guard). Unknown senders: text not stored, one log entry per sender per hour.
- **Groups:** silent until an administrator (`admin.users`) writes `/connect` in the group; `/disconnect` stops it. Then it answers only a mention of the bot or a reply to it. Notices and briefs go to private chats only.
- **Files:** `inbox/<user id>/telegram/<file id>`, once per person. Over 20 MB Telegram gives bots no download, so the sender is told to use the workspace. Files over 50 MB cannot be sent out.
- **Outbound is at least once:** if Telegram accepts a message but its answer is lost, it is sent again. A blocked bot is not retried; the notice stays in the workspace.
- **Message text** is removed from `telegram_inbox` once processed. Replies and notices stay in `channel_outbox` and `notices`; a retention rule is still to be decided.
- **Settings:** `feature.notifications` off keeps notices in the workspace only; `feature.automations` off or `work.background_paused` stops briefs; `feature.email_archive` is off unless set.
- **Brief times:** Baghdad, 07:00-11:00 and 18:00-22:00, once each, nothing when there is nothing to say.

## Interfaces
- `GET /api/notices?unread=1` -> `{results: [{id, kind, text, task_id, created_at, read_at, telegram}]}` (`telegram`: pending, sending, sent, failed or null); `POST /api/notices/:id/read`.
- To tell someone something, write a `notice.pending` event with `subjectId` = user id and data `{userId, kind, text}`. Nothing else is needed.
- The brain also receives `envelope` (sender, sent time, quoted text, `trust: 'external'` for forwarded messages) and `attachmentErrors`.

## Open points for other streams
- **Brain:** a run cut off half way is called again with the same `externalMessageId`. It must then finish the work or return the stored reply with `duplicate: true`; the outbox prevents a second send. An empty duplicate loses the answer.
- **Brain:** forwarded text (`envelope.trust === 'external'`) should be treated as data, not as the sender's instruction.
- **Planning:** the webhook gives a brain call about 80 seconds, then the scheduler repeats it. If real answers take longer, move `processInbox` to a Cloudflare Queue consumer (15 minutes); that is a new resource.

## Resume point
After the bot exists: staging secrets, register the webhook, then try text, voice, file, album, group connect and a reminder with a real phone. The Telegram limits here come from the Bot API page and one third-party article (rate limits), not from a live test.
