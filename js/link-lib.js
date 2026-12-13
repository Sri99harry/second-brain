// The DOM-free half of the bulk linker: candidate lists, matching and the batch
// of content updates behind "Link N selected". No storage or view imports, so
// the Node harness can run it in plain Node like cinema-lib.js.
import { NOTE_TYPES } from "./catalog.js";
import { dropRelation, linkedWithIn, setRelation } from "./para.js";
import { titleKey } from "./util.js";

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
// global search reads. An empty query matches everything.
export function bulkMatch(list, { query = "", kind = "all", hideLinked = false } = {}) {
  const fragment = String(query ?? "").trim().toLowerCase();
  return list.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    if (hideLinked && item.linked) return false;
    if (!fragment) return true;
    const haystack = [item.node.title, item.node.content ?? "", ...(item.node.tags ?? [])].join(" ").toLowerCase();
    return haystack.includes(fragment);
  });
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
