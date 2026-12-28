import { all, findByTitle, getSettings, stats } from "../store.js";
import { TYPES, TYPE_LABEL } from "../parser.js";
import {
  STARTERS,
  answerHtml,
  askGemini,
  clearConversation,
  conversation,
  describeError,
  isConfigured,
} from "../agent.js";
import { emptyState, nodeList } from "../rows.js";
import { esc } from "../util.js";

function typeChips(active, counts) {
  const items = [{ key: "all", label: "All", count: counts.nodes }];
  for (const type of TYPES) {
    const count = counts.byType[type] ?? 0;
    if (count === 0 && active !== type) continue;
    items.push({ key: type, label: TYPE_LABEL[type], count });
  }
  return `<div class="chips" role="group" aria-label="Filter by type">${items
    .map((item) => {
      const href = item.key === "all" ? "#/dashboard" : `#/dashboard?type=${item.key}`;
      const isActive = active === item.key;
      return `<a class="chip${isActive ? " is-active" : ""}" href="${href}"${
        isActive ? ' aria-current="true"' : ""
      }>${esc(item.label)}<span class="n">${item.count}</span></a>`;
    })
    .join("")}</div>`;
}

function messageHtml(message) {
  if (message.role === "user") {
    return `<div class="agent-msg is-user">
        <span class="agent-who">You</span>
        <div class="agent-bubble">${esc(message.text).replace(/\n/g, "<br>")}</div>
      </div>`;
  }
  if (message.error) {
    return `<div class="agent-msg is-agent">
        <span class="agent-who">Brain Agent</span>
        <div class="agent-bubble is-error" role="alert">
          <strong>${esc(message.error.title)}</strong>
          <span>${esc(message.error.body)}</span>
        </div>
      </div>`;
  }
  return `<div class="agent-msg is-agent">
      <span class="agent-who">Brain Agent${message.used ? ` · ${message.used} nodes read` : ""}</span>
      <div class="agent-bubble">${answerHtml(message.text, findByTitle)}</div>
    </div>`;
}

function transcriptHtml(configured) {
  if (!configured) {
    return `<div class="agent-notice">
        <span class="agent-notice-mark" aria-hidden="true">✦</span>
        <div>
          <strong>The agent needs a key first.</strong>
          <span>The key is free and stays in this browser. Add it once and the bar answers from your own nodes.</span>
        </div>
        <a class="btn btn-primary btn-sm" href="#/settings">Open Settings</a>
      </div>`;
  }

  if (!conversation.messages.length) {
    return `<p class="agent-empty">Ask about anything you saved — a film you rated, a thread in your notes, a book you keep circling. Answers cite the nodes they came from.</p>`;
  }

  const pending = conversation.pending
    ? `<div class="agent-msg is-agent is-pending" aria-live="polite">
        <span class="agent-who">Brain Agent</span>
        <div class="agent-loading" aria-label="Gemini is thinking">
          <span></span><span></span><span></span>
        </div>
      </div>`
    : "";

  return conversation.messages.map(messageHtml).join("") + pending;
}

function paintAgent(view) {
  const configured = isConfigured(getSettings());
  const transcript = view.querySelector("#agent-transcript");
  const clear = view.querySelector("#agent-clear");
  const send = view.querySelector("#agent-send");
  const input = view.querySelector("#agent-input");
  const hint = view.querySelector("#agent-hint");

  if (!transcript) return;
  transcript.innerHTML = transcriptHtml(configured);
  transcript.dataset.pending = String(conversation.pending);

  if (clear) clear.hidden = conversation.messages.length === 0;
  if (send) send.disabled = conversation.pending || !configured;
  if (input) input.disabled = conversation.pending;

  if (hint) {
    hint.innerHTML = !configured
      ? `<span class="dot is-warn" aria-hidden="true"></span>No Gemini key saved — the agent cannot answer yet.`
      : conversation.pending
        ? `<span class="dot" aria-hidden="true"></span>Reading your nodes and asking Gemini…`
        : `<span class="dot" aria-hidden="true"></span>Answers stay grounded in your ${stats().nodes} saved node${
            stats().nodes === 1 ? "" : "s"
          } · cited as [[Node]].`;
  }

  if (conversation.pending) transcript.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function runTurn(view, question) {
  const text = String(question ?? "").trim();
  if (!text || conversation.pending) return;

  const history = conversation.messages.filter((message) => !message.error);
  conversation.messages.push({ role: "user", text });
  conversation.pending = true;
  paintAgent(view);

  try {
    const result = await askGemini({
      question: text,
      nodes: all(),
      key: getSettings().geminiKey,
      history,
    });
    conversation.messages.push({ role: "agent", text: result.text, used: result.used });
  } catch (error) {
    // A missing key or a rate limit is an expected answer, not a bug: the bubble
    // explains it. Anything unrecognised still reaches the console.
    if (!error?.code || error.code === "unknown") console.error(error);
    conversation.messages.push({ role: "agent", error: describeError(error) });
  } finally {
    conversation.pending = false;
    paintAgent(view);
    const transcript = view.querySelector("#agent-transcript");
    if (transcript) transcript.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

function bindAgent(view) {
  const form = view.querySelector("#agent-form");
  const input = view.querySelector("#agent-input");

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input.value;
    input.value = "";
    runTurn(view, value);
  });

  view.querySelector("#agent-clear")?.addEventListener("click", () => {
    clearConversation();
    paintAgent(view);
    input?.focus();
  });

  view.querySelectorAll("[data-agent-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (conversation.pending) return;
      runTurn(view, chip.dataset.agentPrompt);
    });
  });

  paintAgent(view);
}

export function renderHome(view) {
  const nodes = all();
  const counts = stats();
  const typeFilter = new URLSearchParams(location.hash.split("?")[1] ?? "").get("type") || "all";
  const backlinkCount = (node) =>
    nodes.filter(
      (other) =>
        other.id !== node.id &&
        other.links.some(
          (link) => link.id === node.id || (link.id === null && link.title.toLowerCase() === node.title.toLowerCase()),
        ),
    ).length;

  const filtered =
    typeFilter === "all" ? nodes.slice(0, 12) : nodes.filter((node) => node.type === typeFilter).slice(0, 24);

  const isEmpty = nodes.length === 0;

  view.innerHTML = `
    <section class="hero">
      <span class="eyebrow">Second Brain / Day Four</span>
      <h1>Capture the mess. Keep the thread.</h1>
      <p class="lede">A mobile-first command center for quick capture, unified search, shared #tags, and backlinks — with a Brain Agent that answers from everything you saved.</p>
      <div class="hero-actions">
        <button class="btn btn-primary" type="button" data-open-capture>Capture a thought</button>
        <span class="hero-note">Everything stays on this device · export anytime</span>
      </div>
    </section>

    <section class="agent-panel" aria-labelledby="agent-panel-heading">
      <div class="agent-head">
        <h2 id="agent-panel-heading">Ask your brain</h2>
        <button class="btn btn-quiet btn-sm" type="button" id="agent-clear" hidden>Clear</button>
      </div>

      <div class="agent-transcript" id="agent-transcript" aria-live="polite"></div>

      <form class="agent" id="agent-form" aria-label="Brain Agent">
        <div class="agent-inner">
          <span class="agent-mark" aria-hidden="true">✦</span>
          <label class="sr-only" for="agent-input">Ask your Brain Agent</label>
          <input
            class="agent-input"
            id="agent-input"
            name="question"
            autocomplete="off"
            placeholder="Ask across your notes, films, books…"
          />
        </div>
        <button class="agent-send" id="agent-send" type="submit" aria-label="Send to Brain Agent">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h13"/><path d="m12 6 6 6-6 6"/></svg>
        </button>
      </form>

      <div class="agent-starters" role="group" aria-label="Starter questions">
        ${STARTERS.map(
          (starter) =>
            `<button class="agent-chip" type="button" data-agent-prompt="${esc(starter.prompt)}">${esc(starter.label)}</button>`,
        ).join("")}
      </div>

      <p class="agent-hint" id="agent-hint"></p>
    </section>

    <form class="search-bar" id="quick-search" role="search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
      <label class="sr-only" for="quick-search-input">Search everything</label>
      <input id="quick-search-input" name="q" type="search" placeholder="Search everything — title, text or #tag" autocomplete="off" />
    </form>

    <section class="stats" aria-label="Brain at a glance">
      <div class="stat"><span class="stat-value" data-stat="nodes">${counts.nodes}</span><span class="stat-label">Nodes</span></div>
      <div class="stat"><span class="stat-value" data-stat="links">${counts.links}</span><span class="stat-label">Links</span></div>
      <div class="stat"><span class="stat-value" data-stat="tags">${counts.tags}</span><span class="stat-label">Tags</span></div>
      <div class="stat"><span class="stat-value" data-stat="types">${
        Object.values(counts.byType).filter((n) => n > 0).length
      }</span><span class="stat-label">Types in use</span></div>
    </section>

    <section aria-labelledby="recent-heading">
      <div class="section-head">
        <h2 id="recent-heading">${typeFilter === "all" ? "The thread" : `${TYPE_LABEL[typeFilter] ?? "Nodes"}`}</h2>
        <span class="count">${filtered.length} of ${nodes.length}</span>
      </div>
      ${typeChips(typeFilter, counts)}
      ${
        isEmpty
          ? emptyState({
              title: "Nothing captured yet",
              body: "Your brain is empty on purpose. Start with one messy line — a thought, a film, a task, anything. Tags and links are parsed as you write.",
              actionLabel: "Capture the first node",
              actionAttr: "data-open-capture",
            })
          : filtered.length
            ? nodeList(filtered, backlinkCount)
            : emptyState({
                title: `No ${TYPE_LABEL[typeFilter] ?? "nodes"} yet`,
                body: "Nothing of this type in the brain. Capture one, or switch the filter back to everything.",
                actionLabel: "Show everything",
                href: "#/dashboard",
              })
      }
    </section>
  `;

  bindAgent(view);

  const searchForm = view.querySelector("#quick-search");
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = view.querySelector("#quick-search-input").value.trim();
    location.hash = value ? `#/search?q=${encodeURIComponent(value)}` : "#/search";
  });
}
