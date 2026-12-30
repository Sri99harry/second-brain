// Host glue for Luna's cross-module relationships component
// (js/cinema/relationships/view.js). Existing node links are projected read-only
// through relationshipsFromLinks; note bodies and node.links are never
// rewritten. Typed Cinema edges live in account-scoped device storage through
// openCinemaDetails; cross-module target records remain references by node id.
import { all, captureLocalOwner, openCinemaDetails } from "../store.js";
import { esc, go } from "../util.js";
import { mountRelationships } from "../cinema/relationships/view.js";
import { DEFAULT_TYPES, prepareRelationship, relationKey, relationshipsFromLinks } from "../cinema/relationships/model.js";
import { getLocalTitleRelationships } from "../cinema/ratings/preview-store.js";

const CINEMA_TYPES = new Set(["movie", "series"]);
export const RECORD_TYPE_LABELS = { book: "Literature", playlist: "Music", note: "Notes", thought: "Notes", research: "Notes", project: "Projects" };
const LINK_READONLY =
  "This relationship comes from a [[link]] in the record's note body. The preview never rewrites note bodies; edit the link on the record itself.";

export function relationshipNodes() {
  return all();
}

function isNodeLink(id) {
  return String(id ?? "").startsWith("node-link:");
}

// Existing node links plus account-local typed relationships, each edge exposed once.
// Entries whose target was deleted keep a readable label so the
// component shows "Missing record" and the host can still remove them.
export function mergedRelationships(nodes = relationshipNodes()) {
  const seen = new Set();
  const out = [];
  for (const r of relationshipsFromLinks(nodes)) {
    const key = relationKey(r, DEFAULT_TYPES);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  for (const owner of nodes.filter((node) => CINEMA_TYPES.has(node.type))) {
    for (const r of getLocalTitleRelationships(owner.id)) {
      const key = relationKey(r, DEFAULT_TYPES);
      if (seen.has(key)) continue;
      seen.add(key);
      const copy = { ...r };
      const hasId = (id) => id != null && nodes.some((n) => String(n.id) === String(id));
      if (!hasId(copy.targetId)) copy.targetLabel = copy.targetLabel || `Missing record (${copy.targetId})`;
      out.push(copy);
    }
  }
  return out;
}

export function relationshipHref(id) {
  const node = relationshipNodes().find((n) => String(n.id) === String(id));
  if (!node) return null;
  if (CINEMA_TYPES.has(node.type)) return `#/cinema/title/${encodeURIComponent(node.id)}`;
  return `#/cinema/record/${encodeURIComponent(node.id)}`;
}

export function savePreviewRelationship(descriptor, nodes = relationshipNodes()) {
  if (isNodeLink(descriptor?.id)) throw new Error(LINK_READONLY);
  const relationships = mergedRelationships(nodes);
  let prepared = prepareRelationship(descriptor, { nodes, relationships, types: DEFAULT_TYPES });
  let source = nodes.find(n => n.id === prepared.sourceId);
  let target = nodes.find(n => n.id === prepared.targetId);
  // A link initiated on a book, note or playlist belongs to its Cinema endpoint.
  if (!CINEMA_TYPES.has(source.type)) {
    if (!CINEMA_TYPES.has(target.type)) throw Error("Choose a Cinema title at one end of the relationship.");
    const type = DEFAULT_TYPES.find(t => t.id === prepared.type);
    [source, target] = [target, source];
    prepared = {...prepared, sourceId:source.id, targetId:target.id, type:type.inverseId || type.id};
  }
  const existing = relationships.find(r => r.id === prepared.id);
  if (existing && existing.sourceId !== source.id) throw Error("Edit the target or remove the original relationship first.");
  const stored = {...prepared, id:prepared.id ?? crypto.randomUUID(),
    sourceLabel:source.title || "", targetLabel:target.title || ""};
  const record = openCinemaDetails(source.id);
  const local = record.relationships;
  const index = local.findIndex(edge => edge.id === stored.id);
  if (index >= 0) local[index] = stored;
  else local.push(stored);
  record.save({relationships:local});
  return stored;
}

export function removePreviewRelationship(descriptor) {
  if (isNodeLink(descriptor?.id)) throw new Error(LINK_READONLY);
  const owner = relationshipNodes().find((node) => CINEMA_TYPES.has(node.type) &&
    getLocalTitleRelationships(node.id).some((edge) => String(edge.id) === String(descriptor?.id)));
  if (!owner) throw new Error("Relationship is unavailable.");
  const record = openCinemaDetails(owner.id);
  record.save({relationships:record.relationships.filter(edge => edge.id !== descriptor.id)});
}

export function mountRelationshipHost(container, anchorId) {
  const current = captureLocalOwner();
  function requireSession() {
    if (!current()) throw Error("Account changed. Reopen this record.");
  }
  let view = null;
  const refresh = () => {
    const nodes = relationshipNodes();
    view?.setData({ nodes, relationships: mergedRelationships(nodes) });
  };
  const nodes = relationshipNodes();
  view = mountRelationships(container, {
    nodes,
    anchorId,
    relationships: mergedRelationships(nodes),
    types: DEFAULT_TYPES,
    lockSourceOnEdit: true,
    onSave: (descriptor) => {
      requireSession();
      savePreviewRelationship(descriptor, relationshipNodes());
      refresh();
    },
    onRemove: (descriptor) => {
      requireSession();
      removePreviewRelationship(descriptor);
      refresh();
    },
    onOpenRecord: (id) => {
      const href = relationshipHref(id);
      if (href) go(href);
    },
  });
  return view;
}

export function relationshipsSectionHtml() {
  return `<section class="panel stage6-relationships" id="title-relationships" aria-labelledby="relationships-heading">
      <div class="panel-head">
        <h2 id="relationships-heading">Relationships</h2>
        <span class="chip">Account-local</span>
      </div>
      <p class="hint">Connect this title with Literature, Music, Notes and Projects records: adaptations, original source material, soundtracks, composers and related projects. Existing [[links]] are read from the notes and preserved as they are; typed Cinema relationships sync when Cinema cloud sync is enabled.</p>
      <div id="relationships-host"></div>
    </section>`;
}

export function renderCinemaRecordPage(view, recordId) {
  const nodes = relationshipNodes();
  const record = nodes.find((n) => String(n.id) === String(recordId));
  if (!record) {
    view.innerHTML = `
      <header class="cinema-head">
        <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
        <div class="section-head"><h2>Record not found</h2></div>
      </header>
      <div class="section-head"><p>This record is not in the store. It may have been deleted.</p>
      <p><a href="#/cinema">Back to the Cinema entrance</a></p></div>`;
    return;
  }
  const label = RECORD_TYPE_LABELS[record.type] || record.type || "Record";
  const excerpt = String(record.content || "").trim();
  const shortened = excerpt.length > 600 ? `${excerpt.slice(0, 600)}…` : excerpt;
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>${esc(record.title || "Untitled")}</h2><span class="chip chip-type">${esc(label)}</span></div>
      <a class="btn btn-quiet" href="#/node/${encodeURIComponent(record.id)}">Open record</a>
    </header>
    <div class="cinema-readonly" role="note">This record is read-only here. Typed relationships sync when Cinema cloud sync is enabled. Notes, links and backlinks are preserved.</div>
    <section class="panel" aria-labelledby="record-excerpt-heading">
      <div class="panel-head"><h3 id="record-excerpt-heading">Record notes</h3></div>
      <p>${shortened ? esc(shortened) : "No notes on this record yet."}</p>
    </section>
    ${relationshipsSectionHtml()}`;
  mountRelationshipHost(view.querySelector("#relationships-host"), record.id);
}
