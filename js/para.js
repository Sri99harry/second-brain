// Relation helpers over plain node arrays. No storage import, so the Brain Agent
// and the Node test harness can rank and roll up without a browser.
import { titleKey } from "./util.js";

// The other end of every relation touching `node`, in both directions: a project
// writes [[Area]] in its body while a task writes [[Project]] in its own, and the
// PARA boxes need the union or half of them would look empty.
export function linkedWithIn(node, nodes, types = null) {
  if (!node || !Array.isArray(nodes)) return [];
  const key = titleKey(node.title);
  const seen = new Map();
  const add = (other) => {
    if (other && other.id !== node.id) seen.set(other.id, other);
  };

  for (const link of node.links ?? []) {
    add(nodes.find((other) => (link.id ? other.id === link.id : titleKey(other.title) === titleKey(link.title))));
  }
  for (const other of nodes) {
    if (other.id === node.id) continue;
    if ((other.links ?? []).some((link) => link.id === node.id || (link.id == null && titleKey(link.title) === key))) {
      add(other);
    }
  }

  const list = [...seen.values()].sort((a, b) => String(a.title).localeCompare(String(b.title)));
  return types ? list.filter((other) => types.includes(other.type)) : list;
}

// A relation is a [[Title]] token on its own line — the shape the importer and
// the pickers write. Adding is idempotent; dropping removes only a standalone
// token line, so prose that mentions the same title is left alone.
const TOKEN_LINE = /^\[\[([^[\]\n]{1,140})\]\]$/;

export function setRelation(content, title) {
  const text = String(content ?? "");
  const clean = String(title ?? "").trim();
  if (!clean) return text;
  const existing = text.split("\n").some((line) => {
    const match = line.trim().match(TOKEN_LINE);
    return match && titleKey(match[1]) === titleKey(clean);
  });
  if (existing) return text;
  return `${text.replace(/\s+$/, "")}${text.trim() ? "\n\n" : ""}[[${clean}]]`;
}

export function dropRelation(content, title) {
  const key = titleKey(title ?? "");
  const kept = String(content ?? "")
    .split("\n")
    .filter((line) => {
      const match = line.trim().match(TOKEN_LINE);
      return !(match && titleKey(match[1]) === key);
    })
    .join("\n");
  return kept.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
}

// Live rollup over the tasks linked to a project: completed over total. Computed
// on demand and never persisted, so it can never drift from the tasks.
export function progressIn(project, nodes) {
  const tasks = linkedWithIn(project, nodes, ["task"]);
  const done = tasks.filter((task) => task.meta?.done === true).length;
  return {
    total: tasks.length,
    done,
    percent: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
  };
}
