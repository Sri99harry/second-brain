# Decisions

## Brain Agent calls Gemini straight from the browser (Day 4)
- `js/agent.js` imports no storage module: the view passes in `nodes` and the key, so ranking and request building run in plain Node for tests (`/tmp/probe/agent-check.mjs`: 26 assertion groups plus 6 retry/fallback groups).
- Context is ranked locally before the call (keywords, `#tags`, titles, ratings when the question names a shelf, recency otherwise). Budget: 18 nodes, 360-char snippets; the bundle lives in `systemInstruction`, never in `generationConfig`.
- The key travels in the `x-goog-api-key` header, not the query string, and stays in `localStorage` only — it is never written to Firestore.
- Gemini is asked to cite with `[[Exact Title]]`; `answerHtml()` turns each citation into a `#/node/<id>` link and leaves unknown titles inert.
- Model: `gemini-3.8-flash` (`js/agent.js:16`), reached at `generativelanguage.googleapis.com/v1beta`.

## Model, revalidation and the fallback (Day 5)
- `MODEL = "gemini-3.8-flash"`; the "not available for this key" error title and the model named in Settings copy follow it.
- 3.8 Flash is a thinking model: `thoughtsTokenCount` counts against `generationConfig.maxOutputTokens` (900 here), so long answers can truncate before visible text.
- It answers `503 UNAVAILABLE` under load, often on the first question of a session: `askGemini` retries 429/5xx twice (`RETRY_DELAYS_MS = [700, 2000]`), three attempts total. 403 and other 4xx are not retried.
- `FALLBACK_MODEL = "gemini-3.6-flash"`: on `rate-limited` or `model-missing` the same request is repeated once on the backup model, and the result carries `model` naming who answered. Network, blocked and key errors never fall back.
- This key's free tier allows **20 generateContent requests a day per model**, so eval runs use it up; `gemini-2.5-flash` now returns 404 NOT_FOUND ("no longer available to new users") and `gemini-3.7-flash` is also at its quota, which is why 3.6 Flash is the backup.
- Eval set `/tmp/probe/eval-agent.mjs`: 8 golden questions over a 10-node fixture, real calls, scores retrieval, grounding and fabricated citations.
- `sw.js` cache version is bumped (`v12` as of this change) whenever a cached JS/CSS file changes, or the service worker keeps serving the old copy.
