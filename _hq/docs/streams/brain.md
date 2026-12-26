# Stream B: Brain (T-011 with natural-language control, T-018)

## Chat contract v1 (settled; additions only from here)

One function, any channel: `handleMessage(env, user, message, deps?)` from `src/lib/brain/index.js`. It never throws for an ordinary failure (budget, provider, permission): the reply says what happened, in Arabic.

```
message = {
  conversationId?,            // continue a conversation; omit to start one
  channel = 'workspace',      // workspace | telegram_private | telegram_group | email
  externalId?,                // channel's own conversation id (Telegram chat id): finds or creates the conversation
  externalMessageId?,         // channel's own message id: the same id is processed once
  replyTo?,
  text,
  attachments?: [{ r2Key, name, mime }]
}
result = {
  conversationId, messageId, reply,
  sources: [{ kind, id, title }],               // kind: memory_record | document | task
  files:   [{ versionId, name }],
  pending: [{ kind, id, title, options? }],     // kind: confirmation | question; options: [string]
  cost:    { usd },                             // null when the user may not see costs
  duplicate?: true                              // already processed: do not send the reply again
}
```

Rules for callers:
- To answer a `pending` item, send the chosen option (its text or its number) as the next message. There is no second endpoint.
- `telegram_group` is a shared conversation: only `shared` information is ever used in it, whoever asks.
- `r2Key` must start with `inbox/<user.id>/`; anything else is refused, so a caller cannot name someone else's file.
- `reply` is plain text with line breaks. Render it as text, never as HTML.

HTTP (`src/api/chat.js`, `export const routes`; caller already identified):

| Route | Body | Answer |
|---|---|---|
| `POST /api/chat` | `{conversationId?, text, attachments?}` | the result above |
| `POST /api/chat/attachments?name=...` | raw bytes, `Content-Type` = file type, up to 25 MB | `201 {r2Key, name, mime}` |
| `GET /api/chat/conversations` | | `{results: [{id, channel, title, created_at, last_at}]}` |
| `GET /api/chat/conversations/:id/messages` | | `{results: [{id, direction, text, attachments, sources, files, pending, created_at}]}` |
