-- Voice messages in the project chat. A voice message is an ordinary ws_chat row (same expiry, same
-- star, same cursor) with empty text and its recording in the private WS bucket:
--   chat-voice/<project>/<cid>.<ext>   ordinary (temporary) messages; an R2 lifecycle rule on this
--                                      prefix also deletes them after 8 days, even if nobody uses the chat
--   chat-kept/<project>/<cid>.<ext>    messages marked important (no lifecycle rule; kept until unmarked)
-- Recorded in the browser (WebM/Opus 24 kbit/s mono, or MP4/AAC on older iPhones), stored as sent.
ALTER TABLE ws_chat ADD COLUMN audio_key TEXT;      -- NULL = a text message
ALTER TABLE ws_chat ADD COLUMN audio_type TEXT;     -- audio/webm or audio/mp4 (from the file's own header)
ALTER TABLE ws_chat ADD COLUMN audio_size INTEGER;  -- bytes
ALTER TABLE ws_chat ADD COLUMN audio_ms INTEGER;    -- length in milliseconds (at most 60 000)
