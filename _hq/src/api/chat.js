// HTTP side of the chat contract (docs/streams/brain.md). Matched before the body is read.
import { json, newId, HttpError } from '../lib/util.js';
import { handleMessage } from '../lib/brain/index.js';
import { listConversations, listMessages } from '../lib/brain/store.js';

const MAX_BYTES = 25 * 1024 * 1024;

export const routes = [
  {
    method: 'POST', pattern: /^\/api\/chat$/,
    async handler(request, env, user) {
      const b = await request.json().catch(() => null);
      if (!b || typeof b !== 'object') throw new HttpError(400, 'bad_request', 'a JSON body is required');
      // the channel is not the caller's to choose: this door is the workspace
      return json(await handleMessage(env, user, { conversationId: b.conversationId, externalMessageId: b.externalMessageId, text: b.text, attachments: b.attachments, role: b.role }));
    },
  },
  {
    method: 'POST', pattern: /^\/api\/chat\/attachments$/,
    async handler(request, env, user) {
      if (Number(request.headers.get('Content-Length') || 0) > MAX_BYTES) throw new HttpError(413, 'too_large', 'the limit is 25 MB');
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength) throw new HttpError(400, 'bad_request', 'empty file');
      if (bytes.byteLength > MAX_BYTES) throw new HttpError(413, 'too_large', 'the limit is 25 MB');
      const name = (new URL(request.url).searchParams.get('name') || 'file').split(/[\\/]/).pop().slice(0, 200);
      const mime = (request.headers.get('Content-Type') || 'application/octet-stream').slice(0, 100);
      const r2Key = `inbox/${user.id}/${newId('up')}`;
      await env.HQ_FILES.put(r2Key, bytes, { httpMetadata: { contentType: mime } });
      return json({ r2Key, name, mime }, 201);
    },
  },
  { method: 'GET', pattern: /^\/api\/chat\/conversations$/, handler: async (request, env, user) => json({ results: await listConversations(env.HQ_DB, user) }) },
  { method: 'GET', pattern: /^\/api\/chat\/conversations\/(\w+)\/messages$/, handler: async (request, env, user, m) => json({ results: await listMessages(env.HQ_DB, user, m[1]) }) },
];
