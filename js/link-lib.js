// The DOM-free half of the bulk linker: candidate lists, matching and the batch
// of content updates behind "Link N selected". No storage or view imports, so
// the Node harness can run it in plain Node like cinema-lib.js.
import { NOTE_TYPES } from "./catalog.js";
import { dropRelation, linkedWithIn, setRelation } from "./para.js";
import { relaxedKey, titleKey } from "./util.js";

// Candidate types per host: a project collects notes and resources, an area
// additionally hands out its projects, notebooks and topics file notes and
// resources. Tasks stay out — they are toggled in the task panel.
export const LINK_HOSTS = {
  project: [...NOTE_TYPES, "resource"],
  area: [...NOTE_TYPES, "resource", "project"],
  notebook: [...NOTE_TYPES, "resource"],
  topic: [...NOTE_TYPES, "resource"],
};

export function bulkLinkable(type) {
  return type in LINK_HOSTS;
}

// Every linkable node for a host, with whether a two-way link already exists.
// Self is never a candidate; `linked` follows linkedWithIn in both directions.
export function bulkCandidates(host, nodes) {
  const types = LINK_HOSTS[host?.type];
  if (!host || !types) return [];
  const linkedIds = new Set(linkedWithIn(host, nodes).map((other) => other.id));
  return nodes
    .filter((other) => other.id !== host.id && types.includes(other.type))
    .map((other) => ({
      node: other,
      linked: linkedIds.has(other.id),
      kind: other.type === "project" ? "project" : other.type === "resource" ? "resource" : "note",
    }))
    .sort((a, b) => String(a.node.title).localeCompare(String(b.node.title)));
}

// Case-insensitive on title, body text and tags — the same three fields the
// global search reads. An empty query matches everything. `titleOnly` drops the
// body and tags from the haystack: "Hindu" then finds the lecture page called
// that, not a psychology note that merely mentions it.
export function bulkMatch(list, { query = "", kind = "all", hideLinked = false, titleOnly = false } = {}) {
  const fragment = String(query ?? "").trim().toLowerCase();
  return list.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    if (hideLinked && item.linked) return false;
    if (!fragment) return true;
    const haystack = titleOnly
      ? String(item.node.title ?? "").toLowerCase()
      : [item.node.title, item.node.content ?? "", ...(item.node.tags ?? [])].join(" ").toLowerCase();
    return haystack.includes(fragment);
  });
}

// ---------- Contents pages ----------

const TOKEN = /\[\[([^[\]\n]{1,140})\]\]/g;

// Every distinct outgoing link of a node, from its resolved `links` and from the
// `[[Title]]` tokens still sitting in the prose, deduped the way relations are.
export function outgoingLinks(node) {
  const seen = new Map();
  for (const link of node?.links ?? []) {
    const title = String(link?.title ?? "").trim();
    if (!title) continue;
    const key = relaxedKey(title);
    if (key && !seen.has(key)) seen.set(key, { id: link.id ?? null, title });
  }
  for (const match of String(node?.content ?? "").matchAll(TOKEN)) {
    const title = match[1].trim();
    const key = relaxedKey(title);
    if (key && !seen.has(key)) seen.set(key, { id: null, title });
  }
  return [...seen.values()];
}

const GENERIC_TITLE = /^(contents?|welcome|introduction|intro|index|overview|start here)\b/i;

// A Notion export can hold several course hubs all called "Contents", so a
// generic title needs a second line of identity: the first linked page that
// actually exists, trimmed to a hint.
function contentsHint(source, nodes) {
  const byId = new Map((nodes ?? []).map((n) => [n.id, n]));
  const byKey = new Map();
  for (const n of nodes ?? []) {
    const key = relaxedKey(n.title);
    if (key && !byKey.has(key)) byKey.set(key, n);
  }
  for (const link of outgoingLinks(source)) {
    const target = (link.id && byId.get(link.id)) || byKey.get(relaxedKey(link.title));
    if (!target || target.id === source.id) continue;
    if (!String(target.title ?? "").trim()) continue;
    return target.title;
  }
  return "";
}

const trimHint = (title, max = 42) => {
  const text = String(title ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
};

// Pages that can seed a whole batch: titled Contents*, or holding five or more
// outgoing links (an index page written by hand). The host itself never appears.
export function contentsSources(nodes, host = null) {
  const list = [];
  for (const node of nodes ?? []) {
    if (!node || node.id === host?.id || node.type === "task") continue;
    const title = String(node.title ?? "").trim();
    if (!title) continue;
    const links = outgoingLinks(node);
    if (!/^contents/i.test(title) && links.length < 5) continue;
    list.push({
      node,
      linkCount: links.length,
      hint: contentsHint(node, nodes),
      generic: GENERIC_TITLE.test(title),
    });
  }
  return list.sort((a, b) => String(a.node.title).localeCompare(String(b.node.title)));
}

// The option text: "Contents — e.g. 1.1 Introduction… (14 links)". The hint is
// only shown for a generic title, where the name alone cannot tell two apart.
export function contentsLabel(source, { hintLength = 42 } = {}) {
  const title = String(source?.node?.title ?? "").trim();
  const count = source?.linkCount ?? 0;
  const hint = source?.generic ? trimHint(source.hint, hintLength) : "";
  const head = hint ? `${title} — e.g. ${hint}` : title;
  return `${head} (${count} link${count === 1 ? "" : "s"})`;
}

// Which candidates a Contents page names: by id first, then by the relation's
// relaxed title. Targets that are tasks, media or missing land in `missing`.
export function contentsSelection(source, candidates, nodes = []) {
  const byId = new Map((candidates ?? []).map((item) => [item.node.id, item.node]));
  const byKey = new Map();
  for (const item of candidates ?? []) {
    const key = relaxedKey(item.node.title);
    if (key && !byKey.has(key)) byKey.set(key, item.node);
  }
  const lookupId = new Map((nodes ?? []).map((n) => [n.id, n]));
  const ids = [];
  const seen = new Set();
  const missing = [];
  for (const link of outgoingLinks(source)) {
    const known = (link.id && lookupId.get(link.id)) || null;
    const target = (link.id && byId.get(link.id)) || byKey.get(relaxedKey(known?.title ?? link.title));
    if (!target) {
      const title = String(known?.title ?? link.title ?? "").trim();
      if (title) missing.push(title);
      continue;
    }
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    ids.push(target.id);
  }
  return { ids, missing };
}

// The batch: one content update per touched node — the host gains [[Other]]
// for every selection, each selected node gains [[Host]] in return. Re-linking
// is a no-op (setRelation is idempotent) and nothing is returned twice.
// Linking a project from an area replaces the project's previous area, so
// "one project, one area" still holds.
export function bulkLinkUpdates(host, selected, nodes) {
  if (!host || !Array.isArray(selected) || !selected.length) return [];
  const areaKey = titleKey(host.title);
  const updates = new Map();

  const base = (id) => (id === host.id ? host : nodes.find((n) => n.id === id));
  const put = (id, content) => updates.set(id, { id, content: String(content ?? "") });

  for (const other of selected) {
    if (!other || other.id === host.id) continue;
    if (titleKey(other.title) === areaKey) continue;
    let content = setRelation(other.content ?? "", host.title);
    if (host.type === "area" && other.type === "project") {
      const oldArea = (other.links ?? [])
        .map((link) => nodes.find((n) => (link.id ? n.id === link.id : titleKey(n.title) === titleKey(link.title))))
        .find((n) => n && n.type === "area" && titleKey(n.title) !== areaKey);
      content = dropRelation(content, oldArea?.title ?? "");
    }
    put(other.id, content);
    put(host.id, setRelation(updates.get(host.id)?.content ?? host.content ?? "", other.title));
  }

  return [...updates.values()].filter((update) => {
    const node = nodes.find((n) => n.id === update.id) ?? (update.id === host.id ? host : null);
    return node ? (node.content ?? "") !== update.content : false;
  });
}
