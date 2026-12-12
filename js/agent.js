// Brain Agent — placeholder module.
//
// Day 1 ships the input bar and this file only. The Gemini call is wired in a
// later step; until then `handleDump` refuses instead of pretending to work.
// The key it will read is saved from Settings into localStorage, never in code.

export const AGENT_STATUS = "ui-only";

export const AGENT_STATUS_TEXT =
  "UI only today — Gemini wiring lands in step 3. Use + to capture for now.";

export const REQUIRED_SETTING = "geminiKey";

export function isConfigured(settings) {
  return Boolean(settings && String(settings[REQUIRED_SETTING] ?? "").trim());
}

/**
 * Turn a messy dump into structured nodes (title, type, tags, links).
 * Not implemented in Day 1.
 */
export async function handleDump() {
  throw new Error("Brain Agent is not wired yet — the bar is UI-only in Day 1.");
}
