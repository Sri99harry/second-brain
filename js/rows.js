import { TYPE_LABEL, TYPE_MARK } from "./parser.js";
import { esc, fmtRelative, truncate } from "./util.js";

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
  return `<a class="node-row${done ? " is-done" : ""}" href="#/node/${esc(node.id)}">
      <span class="type-mark" data-type="${esc(node.type)}" aria-hidden="true">${TYPE_MARK[node.type]}</span>
      <span class="node-main">
        <span class="node-title">${esc(node.title)}</span>
        <span class="node-snippet">${esc(snippetFor(node))}</span>
        <span class="node-meta">${tagPills(node.tags)}<span class="meta-text">${TYPE_LABEL[node.type]}</span></span>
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
