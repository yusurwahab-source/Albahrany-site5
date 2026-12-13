# Transcription evaluation (Iraqi Arabic)

A repeatable check of how well the workspace transcribes starred voice messages (Workers AI Whisper,
`src/lib/transcribe.js`): Iraqi dialect, Arabic mixed with English terms, quantities, equipment names
and USD prices. Brief: `docs/workspace-v2/concepts_brief.md`, section 5, item 4.

**Status:** the kit was checked end to end on 2026-12-13 with two synthetic English clips. No real Iraqi
recordings have been tested yet, so accuracy on Iraqi speech is **unverified**.

## Recording (a staff member, about 10 minutes)

1. Use a phone, in a normal room or on site, as staff really record. No studio, no script voice.
2. Read each sentence in `sentences.json` the way you would say it at work (the dialect wording is a
   guide, not a script: say «باجر» or «بكرة» as you naturally would). English words as you say them.
3. Save one file per sentence, named by its id: `s01.m4a`, `s02.m4a`, ... (WebM, M4A/MP4, Ogg or MP3).
   Several readers make it more reliable: put each reader in their own folder.
4. Keep the recordings outside the repository (they are voices of staff).

## Running

```
node _worker/scripts/stt-eval.mjs --dir D:/stt-recordings/reader1
```

It starts a throwaway local Worker (nothing online changes), transcribes the files with the same code
and model as production, and writes `stt-eval-<date>.md` and `.json` to `.webdev-studio/stt-eval/`
(git-ignored). Needs `npx wrangler login`. Workers AI usage counts toward the account's free daily
allowance (30 recordings are about 3 minutes of audio).

## Reading the result

- **Key terms heard** is the main measure: names, numbers, equipment and prices are what staff rely on.
  Each term accepts digits or words (`12` or «اثنعش»).
- **Character error rate** is a secondary measure. **Word error rate** is only indicative: Whisper
  often writes dialect in standard spelling, which counts as a word error even when it is right.
- Sentences marked uncertain are quoted by Maha only with «تفريغ غير مؤكد».
