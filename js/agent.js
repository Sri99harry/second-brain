// Brain Agent — asks Gemini a question about the nodes saved on this device.
//
// No backend: the browser calls the Gemini REST API directly with the key the
// user saved in Settings (localStorage). To keep the request small as the brain
// grows, the most relevant nodes are ranked here first and only a compact bundle
// (title, type, year/author, rating, tags, snippet) is sent.
//
// This module holds no state of its own beyond the conversation, and imports no
// storage module, so the ranking and request builders can be tested in Node.

import { esc } from "./util.js";
import { TYPE_LABEL } from "./parser.js";
import { isCinemaType, isMediaType } from "./catalog.js";
import { linkedWithIn, progressIn } from "./para.js";

export const REQUIRED_SETTING = "geminiKey";
export const MODEL = "gemini-3.8-flash";
// The free tier allows 20 requests a day per model, so a used-up 3.8 Flash quota
// would otherwise leave the agent dead until the daily reset. gemini-2.5-flash
// is no longer open to this key (404) and 3.7 Flash sits at its own quota, so the
// backup is 3.6 Flash, which this key can open.
export const FALLBACK_MODEL = "gemini-3.6-flash";
export const endpointFor = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
export const ENDPOINT = endpointFor(MODEL);

export const CONTEXT_LIMIT = 18;
export const SNIPPET_CHARS = 360;
const HISTORY_TURNS = 4;

export const STARTERS = [
  {
    label: "Summarize my recent notes",
    prompt: "Summarize my recent notes and name the threads worth following.",
  },
  {
    label: "What should I watch or read next?",
    prompt: "What should I watch or read next from my shelves? Give me three picks and say why each fits.",
  },
  {
    label: "Find connections",
    prompt: "Find connections between my notes, films, series, books and playlists. Which themes keep coming back?",
  },
];

const STOPWORDS = new Set([
  "a", "about", "all", "am", "an", "and", "any", "are", "as", "at", "be", "been", "but", "by", "can",
  "could", "did", "do", "does", "for", "from", "get", "give", "had", "has", "have", "how", "i", "if",
  "in", "into", "is", "it", "its", "just", "me", "my", "of", "on", "or", "our", "please", "should",
  "show", "so", "some", "tell", "than", "that", "the", "their", "them", "then", "there", "these",
  "they", "this", "to", "up", "us", "was", "we", "were", "what", "when", "which", "who", "why",
  "will", "with", "would", "you", "your", "next", "recent", "recently", "notes", "note", "brain",
  "summarize", "summarise", "find", "connections", "connection", "list", "anything", "think",
]);

// A shelf question ("what should I watch", "books I read") should always pull the
// shelves in, even when the words never appear in a title or a tag.
const TYPE_WORDS = {
  movie: ["movie", "movies", "film", "films", "watch", "watching", "cinema"],
  series: ["series", "show", "shows", "tv", "binge", "season", "episode"],
  book: ["book", "books", "read", "reading", "novel", "novels", "author"],
  playlist: ["playlist", "playlists", "music", "listen", "listening", "song", "songs", "spotify", "youtube"],
  project: ["project", "projects", "progress", "deadline", "deadlines", "status", "deliverable"],
  area: ["area", "areas", "facet", "life", "workstream"],
  task: ["task", "tasks", "todo", "todos", "to-do", "due", "overdue", "priority", "backlog"],
  resource: ["resource", "resources", "bookmark", "bookmarks", "reference", "references", "link"],
};

export function isConfigured(settings) {
  return Boolean(settings && String(settings[REQUIRED_SETTING] ?? "").trim());
}

export function tokensFor(query) {
  const words = String(query ?? "")
    .toLowerCase()
    .replace(/\[\[|\]\]/g, " ")
    .split(/[^a-z0-9-]+/);
  const seen = new Set();
  for (const raw of words) {
    const word = raw.replace(/^-+|-+$/g, "");
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    seen.add(word);
  }
  return [...seen];
}

// `#sci-fi` is one tag, so a hyphenated word is one token and hyphens compare
// like spaces: the tag `sci-fi`, the title "Sci Fi" and the body "sci-fi" all hit.
const flat = (value) => String(value ?? "").toLowerCase().replace(/-+/g, " ").replace(/\s+/g, " ").trim();

export function intentTypes(tokens) {
  const types = new Set();
  for (const [type, words] of Object.entries(TYPE_WORDS)) {
    if (words.some((word) => tokens.includes(word))) types.add(type);
  }
  return types;
}

function daysSince(iso) {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return 9999;
  return (Date.now() - time) / 86400000;
}

export function scoreNode(node, tokens, intended = new Set()) {
  let score = 0;
  const title = flat(node.title);
  const content = flat(node.content);
  const meta = node.meta ?? {};
  const extra = flat(
    [
      meta.overview ?? "",
      meta.notes ?? "",
      meta.author ?? "",
      // Cinema lookups, so a question can name a director, a language or a status.
      ...(meta.genres ?? []),
      ...(meta.languages ?? []),
      ...(meta.directors ?? []),
      ...(meta.actors ?? []),
      ...(meta.types ?? []),
      meta.status ?? "",
      meta.ratingLabel ?? "",
      meta.movieSeries ?? "",
      meta.adaptedFrom ?? "",
    ].join(" "),
  );
  const tags = (node.tags ?? []).map(flat);

  for (const token of tokens) {
    const needle = flat(token);
    if (title.includes(needle)) score += 6;
    if (tags.includes(needle)) score += 8;
    else if (tags.some((tag) => tag.includes(needle) || needle.includes(tag))) score += 4;
    if (content.includes(needle)) score += 2;
    if (extra.includes(needle)) score += 1.5;
  }

  if (intended.has(node.type)) score += 7;

  // A rating only speaks to a question that ranked something. "Summarize my
  // recent notes" ranks nothing, so it must fall back on recency instead.
  const rating = Number(meta.rating);
  if (tokens.length && Number.isFinite(rating) && rating > 0) {
    score += rating * (isMediaType(node.type) && intended.size ? 0.8 : 0.3);
  }

  const age = daysSince(node.updatedAt);
  if (age <= 3) score += 3;
  else if (age <= 7) score += 2;
  else if (age <= 30) score += 1;

  score += Math.min((node.links?.length ?? 0) * 0.3, 1);
  return score;
}

export function rankNodes(nodes, query, limit = CONTEXT_LIMIT) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (!list.length) return [];
  const tokens = tokensFor(query);
  const intended = intentTypes(tokens);

  const scored = list.map((node) => ({
    node,
    score: scoreNode(node, tokens, intended),
  }));

  // Nothing in the question matched anything: fall back to the most recent brain,
  // which is what "summarize what I have" means.
  const anySignal = scored.some((entry) => entry.score > 0);
  scored.sort((a, b) => {
    if (anySignal && b.score !== a.score) return b.score - a.score;
    return new Date(b.node.updatedAt) - new Date(a.node.updatedAt);
  });

  return scored.slice(0, Math.max(1, limit)).map((entry) => entry.node);
}

export function snippetFor(node, chars = SNIPPET_CHARS) {
  const meta = node.meta ?? {};
  const source =
    isMediaType(node.type) && (meta.notes || meta.overview)
      ? [meta.notes, meta.overview].filter(Boolean).join(" — ")
      : String(node.content ?? "");
  const flat = source
    .replace(/\[\[([^[\]]+)\]\]/g, "$1")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/[>*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat;
}

export function contextLine(node, allNodes = null) {
  const meta = node.meta ?? {};
  const label = TYPE_LABEL[node.type] ?? node.type;
  const bits = [`- [[${node.title}]] — ${label}`];
  if (meta.mediaType === "tv" || node.type === "series") bits.push("series");
  if (meta.year) bits.push(String(meta.year));
  if (meta.author) bits.push(`by ${meta.author}`);
  if (meta.provider) bits.push(String(meta.provider));
  if (Number.isFinite(Number(meta.rating)) && Number(meta.rating) > 0) bits.push(`my rating ${meta.rating}/5`);

  // Cinema properties, so "Telugu thrillers in Yet to watch" can be answered.
  if (isCinemaType(node.type)) {
    if (meta.status) bits.push(`status ${meta.status}`);
    if (meta.ratingLabel) bits.push(`rated ${meta.ratingLabel}`);
    if (meta.types?.length) bits.push(String(meta.types.join(" / ")));
    if (meta.genres?.length) bits.push(meta.genres.slice(0, 3).join(", "));
    if (meta.languages?.length) bits.push(String(meta.languages.join(", ")));
    if (meta.directors?.length) bits.push(`directed by ${meta.directors.join(", ")}`);
    if (meta.actors?.length) bits.push(`with ${meta.actors.slice(0, 3).join(", ")}`);
    if (meta.whereToWatch?.length) bits.push(`on ${meta.whereToWatch.join(", ")}`);
    if (meta.movieSeries) bits.push(`part of ${meta.movieSeries}`);
    if (meta.adaptedFrom || meta.basedOn) bits.push(`adapted from ${meta.adaptedFrom || meta.basedOn}`);
    if (meta.rewatch) bits.push(`rewatch ${meta.rewatch}`);
    if (meta.awards?.length) bits.push(`awards: ${meta.awards.slice(0, 2).join(", ")}`);
  }

  // PARA fields, so a question about progress or priorities can be answered.
  if (node.type === "project") {
    bits.push(`status ${meta.status || "Inbox"}`);
    if (meta.startDate || meta.endDate) bits.push(`${meta.startDate || "?"} → ${meta.endDate || "open"}`);
    if (meta.archive === true) bits.push("archived");
    if (allNodes) {
      const progress = progressIn(node, allNodes);
      if (progress.total) bits.push(`${progress.percent}% done (${progress.done}/${progress.total} tasks)`);
      else bits.push("no tasks linked");
    }
  }
  if (node.type === "task") {
    if (meta.priority) bits.push(`${meta.priority} priority`);
    if (meta.dueDate) bits.push(`due ${meta.dueDate}`);
    bits.push(meta.done === true ? "done" : "open");
  }
  if (node.type === "area" && allNodes) {
    bits.push(`${linkedWithIn(node, allNodes, ["project"]).length} projects`);
  }
  if (node.type === "resource" && meta.url) bits.push(String(meta.url));
  if (meta.notebook) bits.push(`notebook ${meta.notebook}`);
  if (meta.topic) bits.push(`topic ${meta.topic}`);
  if (meta.favorite === true) bits.push("favourite");

  if (node.tags?.length) bits.push(node.tags.slice(0, 5).map((tag) => `#${tag}`).join(" "));
  const body = snippetFor(node);
  return body ? `${bits.join(" · ")}\n  ${body}` : bits.join(" · ");
}

export function buildContext(nodes, query, limit = CONTEXT_LIMIT) {
  const picked = rankNodes(nodes, query, limit);
  const shelf = picked.filter((node) => isMediaType(node.type));
  const header = [
    `Saved nodes included: ${picked.length} of ${Array.isArray(nodes) ? nodes.length : 0} (ranked for this question).`,
    shelf.length
      ? `Shelves in context: ${shelf.map((node) => `${node.title} (${TYPE_LABEL[node.type]})`).join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    nodes: picked,
    text: picked.length ? `${header}\n\n${picked.map((node) => contextLine(node, nodes)).join("\n")}` : "The brain is empty.",
  };
}

export function systemPrompt(contextText) {
  return [
    "You are the Brain Agent inside the user's personal Second Brain app.",
    "Answer only from the saved nodes below: the user's notes, films, series, books, playlists, projects, areas, tasks and resources.",
    "Progress percentages, statuses, priorities and due dates are computed from the user's own linked tasks — quote them, never recompute or invent them.",
    "The user asks in plain language: answer in short, useful prose (at most 5 short paragraphs or a tight bullet list).",
    "Ground every claim in saved nodes. Cite a node by writing its exact title inside double square brackets, like [[Dune]].",
    "Use the exact title spelling that appears in the context; never invent a title or a citation.",
    "When the context has nothing relevant, say so in one sentence and suggest what to capture, instead of guessing.",
    "",
    "Saved nodes:",
    contextText,
  ].join("\n");
}

export function buildRequest({ question, nodes, history = [], limit = CONTEXT_LIMIT }) {
  const context = buildContext(nodes, question, limit);
  const turns = history
    .filter((message) => message && message.text && !message.error)
    .slice(-HISTORY_TURNS * 2)
    .map((message) => ({
      role: message.role === "agent" ? "model" : "user",
      parts: [{ text: String(message.text) }],
    }));

  return {
    body: {
      systemInstruction: { parts: [{ text: systemPrompt(context.text) }] },
      contents: [...turns, { role: "user", parts: [{ text: String(question) }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 900, topP: 0.9 },
    },
    context,
  };
}

export function agentError(code, detail = "") {
  const error = new Error(detail || code);
  error.code = code;
  error.detail = detail;
  return error;
}

// Gemini answers 503 UNAVAILABLE on gemini-3.8-flash when it is busy, often on
// the very first question of a session. Two retries turn that into a wait.
export const RETRY_DELAYS_MS = [700, 2000];
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);
// A used-up quota or a model this key cannot open is worth answering on the
// backup model; a network failure, a blocked prompt or a bad key is not.
const SWITCH_MODEL = new Set(["rate-limited", "model-missing"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const ERROR_COPY = {
  "missing-key": {
    title: "No Gemini key yet",
    body: "Paste a free Gemini API key in Settings and the agent starts answering from your own nodes.",
  },
  "key-invalid": {
    title: "That key was not accepted",
    body: "Gemini rejected the saved key. Check it in Settings — a key with a typo or one that was deleted shows this.",
  },
  "rate-limited": {
    title: "Rate limit reached",
    body: "Gemini is throttling this key. Wait a minute and ask again, or use a different key in Settings.",
  },
  "model-missing": {
    title: "Gemini 3.8 Flash is not available for this key",
    body: "The key may need the Generative Language API enabled in Google AI Studio. Try another key.",
  },
  blocked: {
    title: "Gemini declined to answer",
    body: "The request was blocked by Gemini's safety filter. Rephrase the question, or ask about specific nodes.",
  },
  empty: {
    title: "Gemini returned an empty answer",
    body: "Nothing came back — usually a temporary blip. Ask again.",
  },
  network: {
    title: "Could not reach Gemini",
    body: "The connection failed. Check the network and ask again — your notes stay on this device.",
  },
  server: {
    title: "Gemini had a problem",
    body: "The service answered with an error. Try again in a moment.",
  },
  unknown: {
    title: "The agent could not answer",
    body: "Something went wrong on the way to Gemini. Try again.",
  },
};

export function codeForStatus(status, data) {
  const reason = String(data?.error?.status ?? data?.error?.message ?? "");
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(reason)) return "rate-limited";
  if (status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(reason)) {
    return "key-invalid";
  }
  if (status === 400 && /API key not valid|invalid.*key/i.test(reason)) return "key-invalid";
  if (status === 404 || /NOT_FOUND/i.test(reason)) return "model-missing";
  if (status >= 500) return "server";
  return "unknown";
}

export function describeError(error) {
  const copy = ERROR_COPY[error?.code] ?? ERROR_COPY.unknown;
  const detail = error?.code === "network" && error?.detail ? ` (${error.detail})` : "";
  return { code: error?.code ?? "unknown", title: copy.title, body: `${copy.body}${detail}` };
}

export function extractText(data) {
  if (data?.promptFeedback?.blockReason) return "";
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

export async function askGemini({
  question,
  nodes,
  key,
  history = [],
  fetchImpl = typeof fetch === "function" ? fetch : null,
  limit = CONTEXT_LIMIT,
}) {
  const trimmed = String(question ?? "").trim();
  if (!trimmed) throw agentError("empty-question");
  if (!String(key ?? "").trim()) throw agentError("missing-key");
  if (!fetchImpl) throw agentError("network", "this browser has no fetch");

  const { body, context } = buildRequest({ question: trimmed, nodes, history, limit });

  let failure = null;
  for (const model of [MODEL, FALLBACK_MODEL]) {
    const outcome = await callModel({ model, body, key, fetchImpl });
    if (outcome.ok) {
      const text = extractText(outcome.data);
      if (!text) throw agentError("empty");
      return { text, cited: citationsIn(text), context, used: context.nodes.length, model };
    }
    failure = outcome.error;
    if (!SWITCH_MODEL.has(failure.code) || model === FALLBACK_MODEL) throw failure;
  }
  throw failure ?? agentError("unknown");
}

// One model, with the retries a busy 3.8 Flash needs. Resolves to either the
// parsed reply or the error the caller may answer with the next model.
async function callModel({ model, body, key, fetchImpl }) {
  let response = null;
  let data = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      response = await fetchImpl(endpointFor(model), {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": String(key).trim() },
        body: JSON.stringify(body),
      });
    } catch (error) {
      return { ok: false, error: agentError("network", error?.message ?? "") };
    }

    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (response.ok || !TRANSIENT_STATUS.has(response.status) || attempt === RETRY_DELAYS_MS.length) break;
    await sleep(RETRY_DELAYS_MS[attempt]);
  }

  if (!response.ok) return { ok: false, error: agentError(codeForStatus(response.status, data)) };
  if (data?.promptFeedback?.blockReason) return { ok: false, error: agentError("blocked") };
  return { ok: true, data };
}

export function citationsIn(text) {
  const found = [];
  const seen = new Set();
  const re = /\[\[([^[\]\n]{1,140})\]\]/g;
  let match;
  while ((match = re.exec(String(text ?? "")))) {
    const title = match[1].trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    found.push(title);
  }
  return found;
}

// Render an answer: escaped, **bold**, paragraphs, and each [[Title]] becomes a
// link to the node it names. A title with no node stays visible but inert.
export function answerHtml(text, resolve = () => null) {
  const safe = esc(String(text ?? ""))
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");

  const linked = safe.replace(/\[\[([^[\]\n]{1,140})\]\]/g, (full, rawTitle) => {
    const title = rawTitle.trim();
    const node = resolve(title);
    if (node?.id) {
      return `<a class="agent-cite" href="#/node/${esc(node.id)}" data-node-link="${esc(node.id)}">${title}</a>`;
    }
    return `<span class="agent-cite is-missing" title="No node with this title yet">${title}</span>`;
  });

  return linked
    .split(/\n{2,}/)
    .map((para) => `<p>${para.trim().replace(/\n/g, "<br>")}</p>`)
    .filter((para) => para !== "<p></p>")
    .join("");
}

// Conversation lives here so it survives a Home re-render and a tab switch.
export const conversation = {
  messages: [],
  pending: false,
};

export function clearConversation() {
  conversation.messages.length = 0;
  conversation.pending = false;
}
