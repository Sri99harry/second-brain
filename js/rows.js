import { TYPE_LABEL, TYPE_MARK } from "./parser.js";
import { cinemaGroupFor } from "./catalog.js";
import { projectProgress } from "./store.js";
import { esc, fmtRelative, truncate } from "./util.js";

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function dueChip(iso, done) {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  const overdue = !done && date.getTime() < new Date(new Date().toDateString()).getTime();
  const label = date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `<span class="chip chip-due${overdue ? " is-overdue" : ""}">${overdue ? "overdue " : "due "}${esc(label)}</span>`;
}

// Flags a PARA node carries, shown on its row so a list reads without opening
// anything: project status, task priority and due date, resource host, favourite.
export function nodeBadges(node) {
  const meta = node.meta ?? {};
  const badges = [];
  if (node.type === "project" && meta.status) {
    badges.push(`<span class="chip chip-status" data-status="${esc(meta.status)}">${esc(meta.status)}</span>`);
  }
  if (node.type === "task" && meta.priority) {
    badges.push(
      `<span class="chip chip-priority" data-priority="${esc(meta.priority)}">${esc(meta.priority)}</span>`,
    );
  }
  if (node.type === "task" && meta.dueDate) badges.push(dueChip(String(meta.dueDate), meta.done === true));
  if (node.type === "resource" && meta.url) {
    const host = hostOf(String(meta.url));
    if (host) badges.push(`<span class="chip">${esc(host)}</span>`);
  }
  if (meta.favorite === true) badges.push(`<span class="chip chip-star" title="Favourite">★</span>`);
  if (node.type === "movie" || node.type === "series") {
    if (meta.status) {
      const group = cinemaGroupFor(meta.status)?.key ?? "";
      badges.push(
        `<span class="chip chip-cinema-status" data-group="${esc(group)}">${esc(meta.status)}</span>`,
      );
    }
    if (meta.ratingLabel) badges.push(`<span class="chip">${esc(meta.ratingLabel)}</span>`);
  }
  return badges.join("");
}

export function progressBar(percent, { done = 0, total = 0 } = {}, { label = true } = {}) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  const text = total ? `${value}% · ${done}/${total}` : "no tasks";
  return `<span class="progress" role="img" aria-label="${
    total ? `${done} of ${total} tasks done, ${value}%` : "no tasks linked yet"
  }"><span class="progress-track"><span class="progress-fill" style="width:${value}%"></span></span>${
    label ? `<span class="progress-text">${esc(text)}</span>` : ""
  }</span>`;
}

export function tagPills(tags, limit = 3) {
  if (!tags.length) return "";
  const shown = tags.slice(0, limit);
  const extra = tags.length - shown.length;
  return `<span class="tag-row">${shown
    .map((tag) => `<span class="tag">#${esc(tag)}</span>`)
    .join("")}${extra > 0 ? `<span class="tag">+${extra}</span>` : ""}</span>`;
}

function snippetFor(node) {
  const flat = node.content
    .replace(/\[\[([^[\]]+)\]\]/g, "$1")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/[>*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(flat || `${TYPE_LABEL[node.type]} · no description yet`, 108);
}

export function nodeRow(node, backlinkCount = 0) {
  const done = node.type === "task" && node.meta?.done;
  const progress = node.type === "project" ? projectProgress(node) : null;
  const badges = nodeBadges(node);
  return `<a class="node-row${done ? " is-done" : ""}" href="#/node/${esc(node.id)}">
      <span class="type-mark" data-type="${esc(node.type)}" aria-hidden="true">${TYPE_MARK[node.type]}</span>
      <span class="node-main">
        <span class="node-title">${esc(node.title)}</span>
        <span class="node-snippet">${esc(snippetFor(node))}</span>
        ${progress ? `<span class="node-progress">${progressBar(progress.percent, progress)}</span>` : ""}
        <span class="node-meta">${tagPills(node.tags)}${badges}<span class="meta-text">${TYPE_LABEL[node.type]}</span></span>
      </span>
      <span class="node-right">${esc(fmtRelative(node.updatedAt))}${
        backlinkCount ? `<br>↩ ${backlinkCount}` : ""
      }</span>
    </a>`;
}

export function nodeList(nodes, countFor = () => 0) {
  if (!nodes.length) return "";
  return `<div class="list">${nodes.map((node) => nodeRow(node, countFor(node))).join("")}</div>`;
}

export function emptyState({ title, body, actionLabel, actionAttr, href }) {
  const action = actionAttr
    ? `<button class="btn btn-primary" type="button" ${actionAttr}>${esc(actionLabel)}</button>`
    : href
      ? `<a class="btn btn-primary" href="${href}">${esc(actionLabel)}</a>`
      : "";
  return `<div class="empty">
      <h3>${esc(title)}</h3>
      <p>${esc(body)}</p>
      ${action}
    </div>`;
}

export function errorBanner(message) {
  return `<div class="error-banner" role="alert">
      <span aria-hidden="true">!</span>
      <span>${esc(message)}</span>
    </div>`;
}
