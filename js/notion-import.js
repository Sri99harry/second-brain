// Notion export → second-brain nodes. No DOM and no network calls: the importer
// takes the bytes of a Notion `.zip` and returns a plan, so the whole mapping is
// testable in plain Node (see /tmp/probe/notion-import-check.mjs).
//
// Notion exports a database as a folder holding one `<Title> <32-hex>.md` per row
// and a `<Database> <32-hex>_all.csv` with the row properties. Rows are matched
// to their Markdown by title; the hex id in the filename becomes `meta.notionId`,
// which is what makes a second import update instead of duplicate.

import {
  BOOK_TYPE_VALUES,
  PROJECT_STATUS,
  TASK_PRIORITY,
} from "./catalog.js";
import { relaxedKey } from "./util.js";
import { setRelation } from "./para.js";

// ── zip ─────────────────────────────────────────────────────────────────────
// A full workspace export can arrive as `Part-1.zip` inside the outer zip, so
// nested archives are opened instead of skipped.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_NESTING = 4;

export async function unzip(bytes, { depth = MAX_NESTING } = {}) {
  const files = new Map();
  await readZip(bytes, files, depth);
  return files;
}

async function readZip(bytes, files, depth) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEocd(view);
  if (end < 0) throw new Error("That file is not a zip archive.");

  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const decoder = new TextDecoder("utf-8");

  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== CENTRAL) break;

    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith("/") || name.startsWith("__MACOSX/")) continue;
    if (localOffset + 30 > view.byteLength || view.getUint32(localOffset, true) !== LOCAL) continue;

    const localName = view.getUint16(localOffset + 26, true);
    const localExtra = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localName + localExtra;
    const raw = bytes.subarray(start, start + compressedSize);

    if (/\.zip$/i.test(name) && depth > 0) {
      try {
        await readZip(await inflate(raw, method), files, depth - 1);
      } catch {
        // A damaged inner archive must not lose the rest of the export.
      }
      continue;
    }
    files.set(name, await inflate(raw, method));
  }
  return files;
}

function findEocd(view) {
  const floor = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let i = view.byteLength - 22; i >= floor; i -= 1) {
    if (view.getUint32(i, true) === EOCD) return i;
  }
  return -1;
}

async function inflate(bytes, method) {
  if (method === 0) return bytes.slice();
  if (method !== 8) throw new Error(`Unsupported zip compression (method ${method}).`);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ── names and csv ───────────────────────────────────────────────────────────

const NOTION_ID_ANY = /(^|\s)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$|[._-])/gi;
const NOTION_ID_ONE = /(^|\s)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$|[._-])/i;

export function stripNotionId(name) {
  return String(name ?? "")
    .replace(NOTION_ID_ANY, "$1")
    .replace(/\.(md|csv|zip)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function notionIdOf(name) {
  const match = String(name ?? "").match(NOTION_ID_ONE);
  return match ? match[2].replace(/-/g, "").toLowerCase() : "";
}

// RFC 4180: quotes protect commas and newlines, "" is a literal quote.
export function parseCsv(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim()));
}

export function csvRecords(text) {
  return parseSheet(text).records;
}

// Notion renames relation properties per workspace and appends `1`, `2`… to a
// duplicate name: one edge arrives as "Areas", "Areas 1", "Add Areas",
// "Related to Areas" or "Groups (mythology)". Every spelling is reduced to its
// bare name before the lookup, so all of them reach the same field.
const RELATION_PREFIXES = ["add to ", "add ", "related to ", "linked to ", "linked ", "belongs to ", "belongs ", "parent "];

// Every normalised spelling of a header, most specific first.
function aliasCandidates(name) {
  const out = [columnKey(name)];
  const push = (key) => {
    if (key && !out.includes(key)) out.push(key);
  };
  push(out[0].replace(/\s+\d{1,2}$/, "")); // "areas 1" → "areas"
  for (const prefix of RELATION_PREFIXES) {
    for (const key of [...out]) if (key.startsWith(prefix)) push(key.slice(prefix.length));
  }
  // "Related to Area(s)" normalises to "related to area s" — the trailing "s"
  // is the optional plural, so a second lookup without it still finds the alias.
  for (const key of [...out]) push(key.replace(/ s$/, ""));
  return out;
}

function columnAlias(name) {
  for (const key of aliasCandidates(name)) {
    if (COLUMNS[key]) return COLUMNS[key];
  }
  // Unmapped: the most stripped spelling stays the record key, so "Add Groups
  // (mythology)" and "Groups (mythology)" read as one column.
  const candidates = aliasCandidates(name);
  return candidates[candidates.length - 1];
}

// A relation-shaped name with no entry in COLUMNS links by title anyway: the
// known target words pick the field, anything else ("Groups (mythology)") stays
// an untyped relation, resolved by id first.
const RELATION_NOUNS = [
  ["area", "area"],
  ["project", "project"],
  ["note", "note"],
  ["task", "task"],
  ["resource", "resource"],
  ["notebook", "notebook"],
  ["topic", "topic"],
];

function relationFieldOf(key) {
  const text = String(key ?? "").trim();
  if (!text) return null;
  if (!(RELATION_KEY.test(text) || /^add\b/.test(text))) return null;
  for (const [noun, field] of RELATION_NOUNS) {
    if (new RegExp(`\\b${noun}s?\\b`).test(text)) return field;
  }
  return "";
}

// The raw header row is kept alongside the mapped keys: database detection
// reads the workspace's own property names ("Name Of The Picture", "First Read").
export function parseSheet(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return { headers: [], keys: [], records: [], rows: [] };
  const headers = header.map((name) => String(name ?? "").trim());
  const keys = headers.map(columnAlias);
  // Notion exports a duplicate property twice ("Areas", "Areas 1"); both reduce
  // to one key, so their cells are joined and the relation list unions them.
  const records = rows.map((cells) => {
    const record = {};
    cells.forEach((cell, i) => {
      const key = keys[i] ?? `column${i}`;
      const value = String(cell ?? "");
      if (!value.trim()) {
        if (!(key in record)) record[key] = value;
        return;
      }
      record[key] = record[key] ? `${record[key]}, ${value}` : value;
    });
    return record;
  });
  return { headers, keys, records, rows };
}

// Export Breakdown detail: every header in the sheet, the field it feeds (or
// "unmapped"), how many cells carry a value, and one sample of them.
function describeColumns(sheet) {
  return sheet.headers.map((name, i) => {
    const key = sheet.keys[i];
    const values = sheet.rows
      .map((row) => String(row[i] ?? "").trim())
      .filter(Boolean);
    const relation = relationFieldOf(key);
    let field = "unmapped";
    if (key === "title" || PROPERTY_FIELDS.has(key) || RELATION_FIELDS.includes(key)) field = key;
    else if (relation !== null) field = relation ? `relation: ${relation}` : "relation";
    return { name, field, cells: values.length, sample: values[0] ?? "" };
  });
}

function columnKey(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/\(([^)]*)\)/g, " $1 ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Notion property names differ per workspace, so each one maps to the meta key
// the views already read (`CINEMA_META_FIELDS`, `BOOK_META_FIELDS`).
const COLUMNS = {
  name: "title",
  title: "title",
  "name of the picture": "title",
  "name of the movie": "title",
  "name of the book": "title",
  "book name": "title",
  status: "status",
  priority: "priority",
  date: "dueDate",
  "due date": "dueDate",
  done: "done",
  complete: "done",
  "start date": "startDate",
  "end date": "endDate",
  archive: "archive",
  archived: "archive",
  favorite: "favorite",
  favourite: "favorite",
  notebook: "notebook",
  topic: "topic",
  url: "url",
  link: "url",
  genre: "genres",
  genres: "genres",
  language: "languages",
  languages: "languages",
  rating: "ratingLabel",
  type: "types",
  "type of movies": "types",
  "series type": "seriesType",
  rewatch: "rewatch",
  "where to watch": "whereToWatch",
  "movie series": "movieSeries",
  runtime: "runTime",
  "run time": "runTime",
  "watched on": "watchedOn",
  awards: "awards",
  actors: "actors",
  master: "directors",
  "master directors": "directors",
  directors: "directors",
  director: "directors",
  "based on": "basedOn",
  "adapted from": "adaptedFrom",
  "adapted to cinema": "adaptedMovie",
  author: "author",
  authors: "author",
  year: "year",
  series: "series",
  "first read": "firstRead",
  "times read": "timesRead",
  area: "area",
  areas: "area",
  project: "project",
  projects: "project",
  note: "note",
  notes: "note",
  task: "task",
  tasks: "task",
  resource: "resource",
  resources: "resource",
  // Notion names relation properties after the target's other side, so the same
  // edge arrives as "Related to Projects", "Belongs to Project", "Parent area"…
  "related to area": "area",
  "related to areas": "area",
  "related to project": "project",
  "related to projects": "project",
  "related to note": "note",
  "related to notes": "note",
  "related to task": "task",
  "related to tasks": "task",
  "related to resource": "resource",
  "related to resources": "resource",
  "belongs to project": "project",
  "belongs to area": "area",
  "parent project": "project",
  "parent area": "area",
  "linked project": "project",
  "linked projects": "project",
  "linked area": "area",
  "linked areas": "area",
  "project relation": "project",
  "area relation": "area",
  "note relation": "note",
  "task relation": "task",
  "resource relation": "resource",
  // Notebooks and topics arrive as a relation ("Notebooks", "Related to Topics")
  // and as a plain property ("Notebook": "Garden Log"); both map to the one
  // field, and the importer keeps the text when no node of that name exists.
  notebooks: "notebook",
  "related to notebook": "notebook",
  "related to notebooks": "notebook",
  "parent notebook": "notebook",
  "notebook relation": "notebook",
  "belongs to notebook": "notebook",
  "linked notebook": "notebook",
  "linked notebooks": "notebook",
  topics: "topic",
  "related to topic": "topic",
  "related to topics": "topic",
  "topic relation": "topic",
  "linked topic": "topic",
  "linked topics": "topic",
  book: "book",
  books: "book",
  movie: "movie",
  movies: "movie",
  pictures: "movie",
};

const DATABASES = [
  { names: ["area", "areas"], type: "area" },
  { names: ["project", "projects"], type: "project" },
  { names: ["task", "tasks"], type: "task" },
  { names: ["note", "notes"], type: "note" },
  { names: ["resource", "resources"], type: "resource" },
  { names: ["notebook", "notebooks", "journal", "journals"], type: "notebook" },
  { names: ["topic", "topics"], type: "topic" },
  { names: ["pictures", "movie data", "movies", "cinema", "web series", "films"], type: "cinema" },
  { names: ["book", "books", "book world", "novels", "plays", "novel series", "reading"], type: "book" },
];

// Lookup tables hold the option lists the other databases point at, not content.
const LOOKUPS = new Set([
  "genre", "genres", "rating", "ratings", "actor", "actors", "director", "directors",
  "language", "languages", "year", "years", "award", "awards", "rewatch", "where to watch",
  "master", "masters", "status", "type", "types", "tags", "tag", "select", "selects",
  "movie series", "series type", "type of movies", "categories", "category",
]);

function databaseFor(name) {
  const flat = columnKey(stripNotionId(name).replace(/_all$/i, ""));
  const singular = flat.endsWith("s") ? flat.slice(0, -1) : flat;
  for (const entry of DATABASES) {
    if (entry.names.includes(flat) || entry.names.includes(singular)) return entry;
  }
  if (LOOKUPS.has(flat) || LOOKUPS.has(singular)) return null;
  return undefined;
}

// Workspace names are free text ("Movie Data", "Reading Log", "Sprint 12"), so
// when the name says nothing the columns decide. A database that matches
// neither stays a note and is listed as such in the export breakdown.
const SIGNATURES = [
  {
    type: "book",
    strong: ["first read", "times read", "name of the book", "book name", "book type"],
    weak: ["author", "authors", "novel series", "reading status"],
  },
  {
    type: "cinema",
    strong: ["name of the picture", "name of the movie", "watched on", "where to watch"],
    weak: ["director", "directors", "master", "actors", "awards", "rewatch", "movie series", "type of movies", "series type", "runtime", "run time", "rating"],
  },
  {
    type: "project",
    strong: ["start date", "end date"],
    weak: ["progress", "project status", "status"],
  },
  {
    type: "task",
    strong: ["complete", "priority"],
    weak: ["due date", "done", "projects"],
  },
  { type: "resource", strong: ["resource url"], weak: ["url"] },
  { type: "note", strong: ["notebook", "topic"], weak: [] },
];

export function typeFromHeaders(headers) {
  const keys = headers.map(columnKey);
  const has = (key) => keys.includes(key);
  for (const signature of SIGNATURES) {
    if (signature.strong.some(has)) return signature.type;
  }
  let best = "";
  let score = 1;
  for (const signature of SIGNATURES) {
    const hits = signature.weak.filter(has).length;
    if (hits > score) {
      best = signature.type;
      score = hits;
    }
  }
  return best;
}

function resolveDatabase(fileName, headers) {
  const named = databaseFor(fileName);
  if (named === null) return null; // a lookup table
  const signature = typeFromHeaders(headers);
  const type = signature && (!named || named.type === "note") ? signature : named?.type || signature || "note";
  return { type, matchedBy: named && named.type === type ? "name" : signature ? "headers" : "fallback" };
}

// A lookup table's folder holds option pages, never content: any .md under one
// is skipped, at any depth.
function inLookupFolder(path) {
  const parts = String(path).split("/");
  parts.pop();
  return parts.some((part) => databaseFor(part) === null);
}

const cell = (cells, ...keys) => {
  for (const key of keys) {
    const value = cells[key];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
};

const list = (value) =>
  String(value ?? "")
    .split(/\s*[,;]\s*/)
    .map((item) => item.trim())
    .filter(Boolean);

// A relation cell holds titles in three shapes: a markdown link
// ("[Build Garden](Build%20Garden%20aaa….md)"), a bare page name with its id
// ("Seed list bbb….md") and — the one Notion now writes most — the title with
// the page URL in parentheses, commas and all:
//   "1. Introduction to Psychology (https://www.notion.so/1-Introduc…-<32hex>?pvs=21)"
// The URL carries the page id, so the entry keeps it: an id survives a title the
// reader later renames, which a title match does not. Only gaps between links
// are split on `,` `;` `·`, so a comma inside the title in front of a link stays.
const RELATION_ENTRY =
  /\[([^\]\n]+)\]\(\s*([^)\s]+)\s*\)|([^[(]*?)\s*\(\s*(https?:\/\/(?:www\.)?notion\.so\/[^)\s]*)\s*\)/g;
const LINK_SEPARATOR = /[,;·\n]/;
const NOTION_ID_IN_URL = /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function cleanRelationTitle(value) {
  let text = String(value ?? "")
    .replace(/^[-*]\s+/, "")
    .replace(/^[,;·\s]+/, "")
    .trim();
  if (!text) return "";
  try {
    text = decodeURIComponent(text);
  } catch {
    // A stray % is not worth dropping the relation over.
  }
  text = text.replace(/\s+/g, " ").trim();
  if (/\.md$/i.test(text)) text = stripNotionId(text.split("/").pop());
  return text.replace(/\s+/g, " ").trim();
}

function notionIdIn(value) {
  const match = String(value ?? "").match(NOTION_ID_IN_URL);
  return match ? match[1].replace(/-/g, "").toLowerCase() : "";
}

export function relationEntries(value) {
  const raw = String(value ?? "");
  const entries = [];
  const seenIds = new Set();
  const seenTitles = new Set();

  const push = (titleText, url) => {
    const title = cleanRelationTitle(titleText);
    if (!title) return;
    const notionId = notionIdIn(url) || notionIdIn(title.match(/[\w-]+\.md$/i)?.[0] ?? "");
    if (notionId && seenIds.has(notionId)) return;
    const key = relaxedKey(title);
    if (!notionId && seenTitles.has(key)) return;
    if (notionId) seenIds.add(notionId);
    seenTitles.add(key);
    entries.push({ title, notionId });
  };

  const pushGap = (text) => {
    for (const part of String(text).split(LINK_SEPARATOR)) {
      const title = part.trim();
      if (title) push(title, "");
    }
  };

  let last = 0;
  for (const match of raw.matchAll(RELATION_ENTRY)) {
    const [whole, linkTitle, linkTarget, bareTitle, bareUrl] = match;
    // Text before a link is that link's own title; anything after the last link
    // and before the next one is a plain list, so it splits on separators.
    if (linkTitle !== undefined) {
      pushGap(raw.slice(last, match.index));
      push(linkTitle, linkTarget);
    } else {
      push(bareTitle, bareUrl);
    }
    last = match.index + whole.length;
  }
  pushGap(raw.slice(last));
  return entries;
}

export function relationTitles(value) {
  return relationEntries(value).map((entry) => entry.title);
}

// A page body opens with its properties as `Key: Value` lines — the same names
// the database CSV uses ("Areas: Health", "Status: In progress"). Notion writes
// them for every page, inside a database or not, so they are read for row pages
// too: a relation the CSV left out still links, and the text never shows as prose.
const RELATION_FIELDS = ["area", "project", "note", "task", "resource", "notebook", "topic"];
// Notion writes its own bookkeeping into the same block as the user's
// properties, alphabetically — `Cover` before `Notebook`, `Created time` before
// `Topics`. These are stripped from the prose and never warned about.
const NOTION_META = new Set(
  [
    "created time",
    "created",
    "last edited time",
    "last edited",
    "updated",
    "edited",
    "cover",
    "icon",
    "files & media",
    "files and media",
    "files",
    "attachments",
    "links",
    "public url",
    "url",
    "share",
    "share link",
    "slug",
    "published",
    "type",
    "archived",
    "in trash",
    "inline",
    "formula",
    "rollup",
    "relation",
    "unique id",
    "id",
  ].map((key) => key.replace(/\s+/g, " ").trim()),
);
const PROPERTY_FIELDS = new Set(
  Object.values(COLUMNS).filter(
    (key) => key !== "title" && key !== "types" && !["area", "project", "note", "task", "resource"].includes(key),
  ),
);
// The value is optional: Notion writes `Cover: ` and `Files & media: ` empty, and
// those lines must not end the block.
const PROPERTY_LINE = /^([A-Za-z][\w &/'’().-]{0,40}?)\s*[:：]\s*(.*)$/;

const isMetaKey = (field) => NOTION_META.has(String(field).toLowerCase().replace(/\s+/g, " ").trim());

// A value that carries a link or a list under a relation-shaped name is a
// relation whatever the exact column is called — that is how
// `Groups (mythology):` and `Related to …` arrive.
const RELATION_KEY = /\b(relation|relations|related)\b|\blinked\b|\bgroup(s)?\b|\bbelongs?\b/i;

function looksLikeRelation(key, value) {
  const raw = String(value ?? "").trim();
  if (!raw) return false;
  if (RELATION_KEY.test(String(key))) return true;
  return /notion\.so|\[\[/.test(raw);
}

// Reads the leading block only: a blank line, a heading or a line that is not
// `Key:` ends it, so prose that happens to contain a colon is left alone. No
// line cap and no early stop on an unknown key: Notion's property order is
// alphabetical, and the relation lines sit at the bottom of the list.
function scanProperties(markdown) {
  const lines = String(markdown ?? "").split("\n");
  const relations = [];
  const props = {};
  const unknown = [];
  const drop = new Set();
  let started = false;
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i].replace(/^[*>\s-]+/, "").trim();
    if (!text || /^#{1,6}\s/.test(text)) {
      if (started) break;
      continue;
    }
    const match = text.match(PROPERTY_LINE);
    if (!match) break;
    const field = columnAlias(match[1]);
    const value = match[2].trim();
    started = true;
    drop.add(i);
    if (!value) continue; // `Cover: `, `Files & media: ` — a property, nothing to read
    if (RELATION_FIELDS.includes(field) || looksLikeRelation(match[1], value)) {
      relations.push({ field: RELATION_FIELDS.includes(field) ? field : "", value });
      continue;
    }
    if (PROPERTY_FIELDS.has(field)) {
      if (props[field] == null) props[field] = value;
      continue;
    }
    if (!isMetaKey(match[1]) && !isMetaKey(field)) unknown.push(match[1].trim());
  }
  return { relations, props, unknown, drop, lines };
}

// The relations a page carries about itself, with the property they came from
// so the plan can tell a Notebook edge from a Topic edge when it links.
export function readPageProperties(markdown) {
  const scan = scanProperties(markdown);
  const relations = [];
  for (const { field, value } of scan.relations) {
    for (const entry of relationEntries(value)) relations.push({ ...entry, field });
  }
  return { relations, props: scan.props, unknown: scan.unknown };
}

export function pageHeader(markdown) {
  return readPageProperties(markdown)
    .relations.map((entry) => entry.title)
    .join("\n");
}

function stripPropertyLines(text) {
  const scan = scanProperties(text);
  if (!scan.drop.size) return text;
  return scan.lines.filter((_, index) => !scan.drop.has(index)).join("\n");
}

const bool = (value) => /^(yes|true|1|y|✓|checked|done)$/i.test(String(value ?? "").trim());

const date = (value) => {
  const raw = String(value ?? "").trim();
  const match = raw.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : raw;
};

const compact = (meta) => {
  for (const key of Object.keys(meta)) {
    const value = meta[key];
    if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) delete meta[key];
  }
  return meta;
};

// ── page bodies ─────────────────────────────────────────────────────────────

// A linked-database view exports as `[Untitled](notion.so/…)` plus the view's
// configuration lines. Neither is part of the page's prose, and left in place the
// title becomes a dangling `[[Untitled]]` link, so the pair is dropped together —
// only when the view lines really follow it.
const VIEW_LINK = /^(?:\[\[([^[\]\n]{1,80})\]\]|\[([^\]\n]{1,120})\]\(([^)\n]{0,300})\))\s*$/;
const VIEW_OPTION = /^\s*(filters?|sorts?|sort|show|calculations?|properties?|group\s*by|filter\s+by)\s*:/i;
const VIEW_HEADING = /^#{1,6}\s*(tasks?|resources?|notes?|databases?|pages?|untitled)\s*$/i;

// The view's link line comes in three shapes: `[db](notion.so/…)` from an export,
// `[Untitled](Untitled.md)` from a Markdown export, and `[[Untitled]]` after an
// older build already turned the .md link into a wiki link.
function isViewLink(line) {
  const match = line.trim().match(VIEW_LINK);
  if (!match) return false;
  const title = (match[1] ?? match[2] ?? "").trim();
  if (/^untitled$/i.test(title)) return true;
  return /notion\.so|\.md(?:#|$)/i.test((match[3] ?? "").trim());
}

// A heading whose whole section was the view (`### Tasks` above `[[Untitled]]`)
// would otherwise be left standing over nothing.
function dropTrailingHeading(kept) {
  let last = kept.length - 1;
  while (last >= 0 && !kept[last].trim()) last -= 1;
  if (last >= 0 && VIEW_HEADING.test(kept[last].trim())) kept.length = last;
}

function stripViewBlocks(text) {
  const lines = text.split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isViewLink(lines[i])) {
      let next = i + 1;
      while (next < lines.length && VIEW_OPTION.test(lines[next])) next += 1;
      if (next > i + 1) {
        i = next - 1;
        dropTrailingHeading(kept);
        continue;
      }
    }
    kept.push(lines[i]);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function cleanBody(markdown, title) {
  let text = String(markdown ?? "").replace(/^\uFEFF/, "");
  if (title) {
    const heading = text.match(/^\s*#\s+(.+?)\s*$/m);
    if (heading && heading[1].trim() === title.trim()) {
      text = text.slice(0, heading.index) + text.slice(heading.index + heading[0].length);
    }
  }
  return stripViewBlocks(stripPropertyLines(text))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images are not exported, so their paths would be dead
    .replace(/\[([^\]\n]+)\]\(([^)\n]*?)(?:%20|\s)?[0-9a-f]{32}\.md(?:#[^)]*)?\)/gi, "[[$1]]")
    .replace(/\[([^\]\n]+)\]\(\1\.md\)/g, "[[$1]]")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── the plan ────────────────────────────────────────────────────────────────

const MEDIA_KINDS = new Set(["cinema", "book"]);
const MEDIA_NODE_TYPES = new Set(["movie", "series", "book", "cinema"]);
// A page stored as a bare note before its database was understood becomes its
// real type on the next import — upward only, never back to a note.
const RETYPE_TYPES = new Set(["area", "notebook", "topic", "project", "task", "resource"]);

export function buildImportPlan({ files, existing = [], skipMedia = false }) {
  const texts = new Map();
  for (const [path, bytes] of files) {
    if (/\.(md|csv)$/i.test(path)) texts.set(path, new TextDecoder("utf-8").decode(bytes));
  }

  const byFolder = new Map();
  const topFolders = new Map();
  for (const path of texts.keys()) {
    const slash = path.lastIndexOf("/");
    const folder = slash < 0 ? "" : path.slice(0, slash);
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(path);
    if (/\.md$/i.test(path)) {
      const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
      topFolders.set(top, (topFolders.get(top) ?? 0) + 1);
    }
  }

  const plan = {
    nodes: [],
    counts: {},
    warnings: [],
    sources: [],
    folders: [],
    unrecognised: [],
    skipMedia,
    skippedMedia: 0,
  };
  const bump = (key, by = 1) => {
    plan.counts[key] = (plan.counts[key] ?? 0) + by;
  };
  const known = new Map();
  // Notes and projects that predate meta.notionId (captured by hand, or imported
  // by an older build) are matched by what they are, never by a bare title: a
  // type + title pair is only used when it is unique in the store.
  const byTypeTitle = new Map();
  // Retype candidates: a stored generic note, matched by its relaxed title so a
  // page that gained its database type is updated, not duplicated.
  const byNoteTitle = new Map();
  // A film or a book with no notion id still matches the reader's own entry by
  // name, so a re-import fills gaps instead of adding a twin.
  const byMediaTitle = new Map();
  for (const node of existing) {
    const id = node?.meta?.notionId;
    if (id) known.set(String(id), node.id);
    if (node?.type && node?.title) {
      const key = `${node.type}:${columnKey(node.title)}`;
      byTypeTitle.set(key, byTypeTitle.has(key) ? null : node);
    }
    if (node?.type === "note" && node?.title) {
      const key = relaxedKey(node.title);
      byNoteTitle.set(key, byNoteTitle.has(key) ? null : node);
    }
    if (MEDIA_NODE_TYPES.has(node?.type) && node?.title) {
      const key = `${node.type === "cinema" ? "cinema" : node.type}:${relaxedKey(node.title)}`;
      byMediaTitle.set(key, byMediaTitle.has(key) ? null : node);
    }
  }
  const matchExisting = (notionId, type, title) => {
    const byId = known.get(String(notionId));
    if (byId) return existing.find((node) => node.id === byId) ?? null;
    const candidate = byTypeTitle.get(`${type}:${columnKey(title)}`);
    if (candidate && candidate.type === type) return candidate;
    const key = relaxedKey(title);
    if (!key) return null;
    if (type === "movie" || type === "series" || type === "book") {
      return byMediaTitle.get(`${type}:${key}`) ?? null;
    }
    if (RETYPE_TYPES.has(type)) return byNoteTitle.get(key) ?? null;
    return null;
  };

  // A database is a CSV, and Notion often writes two copies of it — `<Name> <hex>.csv`
  // and `<Name> <hex>_all.csv` — with the row pages in a folder of the same name.
  // Several databases share the export root, so CSVs are walked one at a time: one
  // per folder would read only the first database in the root and lose the rest.
  const folderOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
  const baseOf = (path) =>
    stripNotionId(path.split("/").pop()).replace(/\.csv$/i, "").replace(/_all$/i, "").trim();
  const chosen = new Map();
  for (const path of texts.keys()) {
    if (!/\.csv$/i.test(path)) continue;
    const key = `${folderOf(path)}/${baseOf(path)}`.toLowerCase();
    const previous = chosen.get(key);
    if (!previous || (/_all\.csv$/i.test(path) && !/_all\.csv$/i.test(previous))) chosen.set(key, path);
  }

  const databaseFolders = new Map();
  const databaseRows = new Set();
  const ambiguousPages = new Set();
  // Folders of the databases the reader chose to leave out; their .md pages must
  // not fall through to the notes sweep and come back as plain notes.
  const mediaFolders = new Set();
  // Notion's row folders hold no files of their own, so the folder list has to
  // include ancestors, not only folders that directly contain a file.
  const allFolders = new Set(byFolder.keys());
  for (const path of texts.keys()) for (const ancestor of ancestorsOf(path)) allFolders.add(ancestor);
  // The folder a row's own page sits in (Notion nests it as <DB>/<Row id>/), and
  // which node owns it, so a note written under a project comes back linked to it.
  const rowFolderOwner = new Map();
  // A row page may also sit beside its CSV ("Notes/Title <id>.md") rather than in
  // a folder of its own; the folder *named after it* is where a nested database
  // would live, so that key is recorded too.
  const pageFolderOwner = new Map();
  const rowsByCsv = new Map();
  // Shallow databases first: a table nested inside a note's folder needs that
  // note's row to exist before its rows can link to it.
  const csvOrder = [...chosen.values()].sort(
    (a, b) => String(a).split("/").length - String(b).split("/").length,
  );
  // A relation cell anywhere in the export names its target with the page id
  // ("Garden (https://www.notion.so/Garden-<id>)"), so the id of a row whose own
  // title drifted is known before its folder is read.
  const sheets = new Map();
  const titleIds = new Map();
  for (const csvPath of chosen.values()) {
    const sheet = parseSheet(texts.get(csvPath));
    sheets.set(csvPath, sheet);
    for (const record of sheet.records) {
      for (const value of Object.values(record)) {
        for (const entry of relationEntries(value)) {
          if (!entry.notionId) continue;
          const key = relaxedKey(entry.title);
          if (key && !titleIds.has(key)) titleIds.set(key, String(entry.notionId).toLowerCase());
        }
      }
    }
  }
  for (const csvPath of csvOrder) {
    const folder = folderOf(csvPath);
    const base = baseOf(csvPath).toLowerCase();
    const rowFolders = [...allFolders].filter(
      (candidate) =>
        candidate &&
        candidate !== folder &&
        folderOf(candidate) === folder &&
        stripNotionId(candidate.split("/").pop()).toLowerCase() === base,
    );
    // Row pages are nested one level deeper than the database folder
    // (<DB>/<Row id>/<Row id>.md), so row-page matching looks through every
    // descendant folder; only the database folder itself holds rows alone.
    const under = (root) =>
      [...allFolders].filter((candidate) => candidate === root || candidate.startsWith(`${root}/`));
    const paths = [
      ...(folder ? (byFolder.get(folder) ?? []) : []),
      ...rowFolders.flatMap((rowFolder) => under(rowFolder).flatMap((at) => byFolder.get(at) ?? [])),
    ];

    const sheet = sheets.get(csvPath);
    const resolved = resolveDatabase(csvPath.split("/").pop(), sheet.headers);
    if (resolved === null) {
      bump("lookupRows", sheet.records.length);
      plan.sources.push({
        path: csvPath,
        type: "lookup",
        matchedBy: "name",
        rows: sheet.records.length,
        headers: sheet.headers,
        columns: describeColumns(sheet),
      });
      continue;
    }

    databaseFolders.set(folder, resolved.type);
    for (const rowFolder of rowFolders) databaseFolders.set(rowFolder, resolved.type);
    if (skipMedia && MEDIA_KINDS.has(resolved.type)) {
      // The reader's films and books are their own catalog: the import neither
      // adds rows nor touches an existing film or book.
      mediaFolders.add(folder);
      for (const rowFolder of rowFolders) mediaFolders.add(rowFolder);
      plan.skippedMedia += sheet.records.length;
      bump("skippedMedia", sheet.records.length);
      plan.sources.push({
        path: csvPath,
        type: resolved.type,
        matchedBy: resolved.matchedBy,
        skipped: true,
        rows: sheet.records.length,
        headers: sheet.headers,
        columns: describeColumns(sheet),
      });
      continue;
    }
    plan.sources.push({
      path: csvPath,
      type: resolved.type,
      matchedBy: resolved.matchedBy,
      rows: sheet.records.length,
      headers: sheet.headers,
      columns: describeColumns(sheet),
    });

    const pages = pagesByTitle(paths, texts);
    pages.ambiguous = ambiguousPages;
    const rowTitles = sheet.records.map((record) => cell(record, "title") || "Untitled");
    for (const record of sheet.records) {
      const title = cell(record, "title") || "Untitled";
      const page = takePage(pages, title, titleIds.get(relaxedKey(title)) ?? "", rowTitles);
      if (page) databaseRows.add(page.path);
      const node = recordToNode(record, { title, page, kind: resolved.type });
      if (node.unrecognised?.length) {
        plan.unrecognised.push({ path: page?.path ?? csvPath, keys: node.unrecognised });
      }
      delete node.unrecognised;
      const prior = matchExisting(node.meta.notionId, node.type, node.title);
      if (prior) node.id = prior.id;
      node.previous = prior;
      if (page) {
        rowFolderOwner.set(folderOf(page.path), node);
        const base = stripNotionId(page.path.split("/").pop());
        pageFolderOwner.set(`${folderOf(page.path)}/${base}`, node);
      }
      plan.nodes.push(node);
      rowsByCsv.set(csvPath, [...(rowsByCsv.get(csvPath) ?? []), node]);
      bump(node.type === "movie" || node.type === "series" ? "cinema" : node.type);
    }
  }

  // A database that lives inside a note's own folder is that note's table:
  // `Notes/Krsna Songs/Songs.csv` rows belong to the note, a parent relation the
  // export never writes as a column.
  for (const [csvPath, rows] of rowsByCsv) {
    const owner = rowFolderOwner.get(folderOf(csvPath)) ?? pageFolderOwner.get(folderOf(csvPath));
    if (!owner || !["note", "thought", "research"].includes(owner.type)) continue;
    const ownerId = owner.meta?.notionId ?? "";
    for (const row of rows) {
      if (row === owner) continue;
      const dup = (row.relations ?? []).some(
        (entry) =>
          (ownerId && entry.notionId === ownerId) || columnKey(entry.title) === columnKey(owner.title),
      );
      if (!dup) row.relations.push({ title: owner.title, notionId: ownerId, field: "note" });
    }
  }

  // Pages outside any database still belong in the brain, as notes — except the
  // row file of a database (its data is the CSV) and anything in a lookup table.
  const importedPerFolder = new Map();
  // Every .md file of a folder is accounted for in the breakdown: a row's own
  // page, a page in a database folder that claimed no row, or a note.
  const folderDetail = new Map();
  const detailFor = (top) => {
    if (!folderDetail.has(top)) folderDetail.set(top, { rowPages: 0, dbPages: 0, unclaimed: [], typed: 0, mediaPages: 0 });
    return folderDetail.get(top);
  };
  for (const path of texts.keys()) {
    if (!/\.md$/i.test(path)) continue;
    if (inLookupFolder(path)) continue;

    const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (ancestorsOf(path).some((ancestor) => mediaFolders.has(ancestor))) {
      detailFor(top).mediaPages += 1;
      continue; // films and books the reader asked to leave out
    }
    if (databaseRows.has(path)) {
      detailFor(top).rowPages += 1;
      continue; // the row's own page: the CSV carries its data
    }
    if (ambiguousPages.has(path)) {
      detailFor(top).unclaimed.push(path.split("/").pop());
      continue; // a truncated name two rows claim: report it, never guess
    }
    if (folder && databaseFolders.has(folder)) {
      const detail = detailFor(top);
      detail.dbPages += 1;
      const file = path.split("/").pop();
      const title = stripNotionId(file) || "Untitled";
      const pageText = texts.get(path) ?? "";
      // The database's own index page and Notion's empty placeholders carry no
      // row, so they are reported, not imported.
      if (isDatabaseIndexPage(file, folder) || isEmptyStub(title, pageText)) {
        detail.unclaimed.push(file);
        continue;
      }
      // A page written into a typed folder is a row in that database even when
      // the sheet never listed it (`Tasks/Task 1.md` with an empty CSV).
      const node = recordToNode({}, {
        title,
        page: { path, file, text: pageText },
        kind: databaseFolders.get(folder),
      });
      if (node.unrecognised?.length) plan.unrecognised.push({ path, keys: node.unrecognised });
      delete node.unrecognised;
      const prior = matchExisting(node.meta.notionId, node.type, node.title);
      if (prior) node.id = prior.id;
      node.previous = prior;
      plan.nodes.push(node);
      bump(node.type === "movie" || node.type === "series" ? "cinema" : node.type);
      detail.typed += 1;
      continue;
    }

    const ancestors = ancestorsOf(path);
    const insideDatabase = ancestors.find((ancestor) => databaseFolders.has(ancestor));
    if (insideDatabase === folder) {
      detailFor(top).rowPages += 1;
      continue; // the row's own file
    }

    const file = path.split("/").pop();
    const title = stripNotionId(file) || "Untitled";
    const notionId = notionIdOf(file) || `title:${columnKey(title)}`;
    // A page nested inside a database row belongs to that row — that is the
    // Project↔Note relation Notion's export never writes as a column.
    const owner = ancestorsOf(path)
      .reverse()
      .map((ancestor) => rowFolderOwner.get(ancestor))
      .find(Boolean);
    const prior = matchExisting(notionId, "note", title);
    const pageText = texts.get(path);
    // A page's own `Areas:` / `Projects:` header line is a relation too — Notion
    // writes it into markdown pages exported on their own, with no column to read.
    const pageProperties = readPageProperties(pageText);
    if (pageProperties.unknown.length) {
      plan.unrecognised.push({ path, keys: pageProperties.unknown });
    }
    const relations = [...pageProperties.relations];
    if (owner && owner.title !== title) {
      const ownerId = owner.meta?.notionId ?? "";
      const dup = relations.some(
        (entry) => (ownerId && entry.notionId === ownerId) || columnKey(entry.title) === columnKey(owner.title),
      );
      if (!dup) relations.push({ title: owner.title, notionId: ownerId });
    }
    plan.nodes.push({
      id: prior?.id,
      title,
      type: "note",
      content: cleanBody(pageText, title),
      meta: { notionId },
      previous: prior,
      relations,
      sourcePath: path,
    });
    bump("note");
    importedPerFolder.set(top, (importedPerFolder.get(top) ?? 0) + 1);
  }

  plan.folders = [...topFolders.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([folder, md]) => {
      const detail = folderDetail.get(folder) ?? { rowPages: 0, dbPages: 0, unclaimed: [] };
      return {
        folder: folder || "(zip root)",
        md,
        notes: importedPerFolder.get(folder) ?? 0,
        rowPages: detail.rowPages,
        dbPages: detail.dbPages,
        typed: detail.typed,
        mediaPages: detail.mediaPages,
        unclaimed: detail.unclaimed,
      };
    });

  linkRelations(plan, existing);
  plan.counts.total = plan.nodes.length;
  plan.existing = existing;
  return plan;
}

// Every folder a file sits under, nearest last.
function ancestorsOf(path) {
  const parts = String(path).split("/");
  parts.pop();
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

// The database's own page sits in its folder under the database's name; it is
// the index, not a row.
function isDatabaseIndexPage(file, folder) {
  const database = folder.split("/").pop();
  return columnKey(stripNotionId(file)) === columnKey(stripNotionId(database));
}

// Notion writes an empty page for every property it could not fill; those must
// not become empty tasks or projects.
function isEmptyStub(title, text) {
  if (!/^untitled$/i.test(String(title).trim())) return false;
  return cleanBody(text, "").trim() === "";
}

// ── folder linking ──────────────────────────────────────────────────────────

// Folder names that only say what kind of container Notion uses, never which
// one: a page under `Export-…/Projects/Database/Build Garden <id>/` is filed by
// "Build Garden", and the rest of the chain is noise.
const GENERIC_FOLDERS = new Set([
  "database", "databases", "note", "notes", "project", "projects", "area", "areas",
  "notebook", "notebooks", "topic", "topics", "resource", "resources", "task", "tasks",
  "untitled", "inbox", "me vs me",
]);

const FOLDER_PARENT_TYPES = ["area", "project", "notebook", "topic", "note"];
const FOLDER_CHILD_TYPES = ["thought", "note", "research", "resource", "project", "notebook", "topic"];

// The folders a page sits in, nearest first, cleaned: Notion's 32-char id and
// the export's own root are dropped, and generic containers are skipped.
// `Projects/Build Garden <id>/Seed list <id>.md` yields ["Build Garden"].
export function folderAncestors(path) {
  const parts = String(path ?? "").split("/");
  parts.pop();
  const names = [];
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const name = stripNotionId(parts[i]);
    if (!name) continue;
    if (/^export(\b|[-–\s])/i.test(name) || /^me vs me$/i.test(name)) continue;
    if (GENERIC_FOLDERS.has(name.toLowerCase())) continue;
    names.push(name);
  }
  return names;
}

// A folder name is matched to at most one node of each type; two nodes sharing
// the title mean a guess, and a guess files the page under the wrong project.
function folderIndex(nodes) {
  const index = new Map(FOLDER_PARENT_TYPES.map((type) => [type, new Map()]));
  const identity = (node, type) => node.id ?? node.meta?.notionId ?? `${type}:${columnKey(node.title)}`;
  for (const node of nodes) {
    if (!node?.title || !index.has(node.type)) continue;
    const relaxed = relaxedKey(node.title);
    if (!relaxed) continue;
    const byTitle = index.get(node.type);
    const list = byTitle.get(relaxed) ?? [];
    const key = identity(node, node.type);
    // The same page can arrive twice (plan row + stored page); two different
    // pages that share a title stay two, and that is an ambiguity.
    if (!list.some((other) => identity(other, node.type) === key)) list.push(node);
    byTitle.set(relaxed, list);
  }
  return index;
}

function folderParents(index, name) {
  const relaxed = relaxedKey(name);
  if (!relaxed) return [];
  const found = [];
  for (const type of FOLDER_PARENT_TYPES) {
    const matches = index.get(type)?.get(relaxed);
    if (matches && matches.length === 1) found.push([type, matches[0]]);
  }
  // One folder name can be both a note and a container; the container is what
  // the page was filed under, so the note is not linked as well.
  return found.some(([type]) => type !== "note") ? found.filter(([type]) => type !== "note") : found;
}

function alreadyRelated(child, parent) {
  const key = columnKey(parent.title);
  const named = (list) => list.some((entry) => columnKey(typeof entry === "string" ? entry : entry?.title) === key);
  if (named(child.relations ?? [])) return true;
  if (linkTitles(child.content).some((title) => columnKey(title) === key)) return true;
  return linkTitles(child.previous?.content).some((title) => columnKey(title) === key);
}

function projectHasArea(child) {
  return (child.relations ?? []).some((entry) => typeof entry === "object" && entry.field === "area");
}

// The edges the export never writes: a page filed under a project's, area's,
// notebook's, topic's or parent note's folder belongs to that node. Nearest
// ancestor wins per type, at most one edge per type, never the page itself, and
// nothing a CSV relation or the row-folder owner already links. A project takes
// one area at most, and none when it already names an area (one project, one area).
export function folderLinkEdges(nodes, existing = []) {
  const index = folderIndex([...nodes, ...existing]);
  const areaIndex = index.get("area");
  const areaNodes = areaIndex ? [...areaIndex.values()].flat() : [];
  const edges = [];
  const seen = new Set();
  for (const child of nodes) {
    if (!child?.sourcePath || !FOLDER_CHILD_TYPES.includes(child.type)) continue;
    const childKey = columnKey(child.title);
    const used = new Set();
    for (const name of folderAncestors(child.sourcePath)) {
      const nameKey = columnKey(name);
      if (!nameKey || nameKey === childKey) continue;
      for (const [type, parent] of folderParents(index, name)) {
        if (used.has(type)) continue;
        if (parent === child || columnKey(parent.title) === childKey) continue;
        if (type === "area" && child.type === "project") {
          if (projectHasArea(child) || areaNodes.some((area) => alreadyRelated(child, area))) {
            used.add("area");
            continue;
          }
        }
        if (alreadyRelated(child, parent)) {
          used.add(type);
          continue;
        }
        used.add(type);
        const id = `${childKey}→${type}:${columnKey(parent.title)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        edges.push({ child, parent, type });
      }
    }
  }
  return edges;
}


// The id inside a title or a URL cell: Notion writes relation cells as
// "Title (https://www.notion.so/Title-<id>)", so the id can end at a bracket.
function idInText(text) {
  const source = String(text ?? "");
  const match =
    source.match(/[0-9a-f]{32}(?![0-9a-f])/i) ||
    source.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match ? match[0].replace(/-/g, "").toLowerCase() : "";
}

function pagesByTitle(paths, texts) {
  const pages = { byKey: new Map(), byRelaxed: new Map(), byId: new Map(), claimed: new Set(), all: [] };
  const push = (map, key, entry) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  };
  for (const path of paths) {
    const file = path.split("/").pop();
    if (!/\.md$/i.test(file)) continue;
    const entry = { path, file, text: texts.get(path) };
    const title = stripNotionId(file);
    pages.all.push(entry);
    push(pages.byKey, columnKey(title), entry);
    push(pages.byRelaxed, relaxedKey(title), entry);
    const id = notionIdOf(file);
    if (id && !pages.byId.has(id)) pages.byId.set(id, entry);
  }
  return pages;
}

// A row's page is matched by the Notion id in its filename first — that survives
// an emoji or a renamed word on either side — then by the exact name, then by
// the relaxed one. A page is handed out once. Notion cuts long page filenames at
// 50 characters, so last the row pairs with a page whose name is a long prefix
// of its title, provided exactly one row on the sheet claims that prefix.
function takePage(pages, title, idHint = "", rowTitles = []) {
  const take = (entry) => {
    if (!entry || pages.claimed.has(entry.path)) return null;
    pages.claimed.add(entry.path);
    return entry;
  };
  for (const id of [idInText(title), String(idHint ?? "").toLowerCase()]) {
    if (!id) continue;
    const entry = take(pages.byId.get(id));
    if (entry) return entry;
  }
  const shift = (queue) => {
    while (queue && queue.length) {
      const entry = take(queue.shift());
      if (entry) return entry;
    }
    return null;
  };
  const exact = shift(pages.byKey.get(columnKey(title))) ?? shift(pages.byRelaxed.get(relaxedKey(title)));
  if (exact) return exact;
  const rowKey = relaxedKey(title);
  if (rowKey.length < 28) return null;
  const pageKey = (entry) => relaxedKey(stripNotionId(entry.file));
  const candidates = pages.all.filter((entry) => {
    if (pages.claimed.has(entry.path)) return false;
    const key = pageKey(entry);
    return key.length >= 28 && rowKey.startsWith(key);
  });
  const matches = candidates.filter(
    (entry) => rowTitles.filter((other) => relaxedKey(other).startsWith(pageKey(entry))).length === 1,
  );
  if (candidates.length && !matches.length) {
    // Two rows share this prefix: the page cannot belong to either, and it must
    // not come back later as a note or a stray row.
    for (const entry of candidates) pages.ambiguous?.add(entry.path);
    return null;
  }
  if (!matches.length) return null;
  // The longest prefix is the most specific page; a tie is ambiguous, so the
  // page stays unclaimed and the breakdown reports it.
  const longest = Math.max(...matches.map((entry) => pageKey(entry).length));
  const best = matches.filter((entry) => pageKey(entry).length === longest);
  if (best.length !== 1) {
    for (const entry of best) pages.ambiguous?.add(entry.path);
    return null;
  }
  return take(best[0]);
}

function recordToNode(cells, { title, page, kind }) {
  const source = page?.text ?? "";
  const notionId = notionIdOf(page?.file ?? "") || `title:${columnKey(title)}`;
  const meta = { notionId };
  const name = title.trim() || "Untitled";
  // The page's own property lines fill what the CSV left out — a relation column
  // missing from the sheet still links, and "Status: Done" on the page counts.
  const properties = readPageProperties(source);
  const record = { ...cells };
  for (const [key, value] of Object.entries(properties.props)) {
    if (!cell(record, key)) record[key] = value;
  }
  const relations = properties.relations.map((entry) => ({ ...entry }));
  // Every column is read, not a fixed list: a relation column Notion named after
  // the other database ("Add Projects", "Groups (mythology)") carries the same
  // edges as one called "Projects", and duplicate columns were joined above.
  for (const [key, value] of Object.entries(record)) {
    const field = RELATION_FIELDS.includes(key) ? key : relationFieldOf(key);
    if (field === null) continue;
    for (const entry of relationEntries(value)) {
      relations.push({ ...entry, field });
    }
  }

  if (kind === "cinema") {
    const types = list(cell(record, "types"));
    const series = types.some((value) => /series/i.test(value)) || /series/i.test(cell(record, "seriesType"));
    Object.assign(meta, {
      status: cell(record, "status"),
      types,
      seriesType: cell(record, "seriesType"),
      genres: list(cell(record, "genres")),
      languages: list(cell(record, "languages")),
      movieSeries: cell(record, "movieSeries"),
      runTime: cell(record, "runTime"),
      directors: list(cell(record, "directors")),
      actors: list(cell(record, "actors")),
      awards: list(cell(record, "awards")),
      whereToWatch: list(cell(record, "whereToWatch")),
      rewatch: cell(record, "rewatch"),
      watchedOn: date(cell(record, "watchedOn")),
      basedOn: cell(record, "basedOn"),
      // The reader resolves this title with findByTitle, so it is stored plain;
      // linkRelations adds the [[Title]] link that makes the backlink.
      adaptedFrom: list(cell(record, "adaptedFrom"))[0],
      year: cell(record, "year"),
    });
    relations.push(...list(cell(record, "movie", "movies")));
    return { type: series ? "series" : "movie", title: name, content: cleanBody(source, name), meta: compact(meta), relations };
  }

  if (kind === "book") {
    const bookType = list(cell(record, "types"))[0] || BOOK_TYPE_VALUES[0];
    Object.assign(meta, {
      author: cell(record, "author"),
      bookType: BOOK_TYPE_VALUES.includes(bookType) ? bookType : bookType,
      genres: list(cell(record, "genres")),
      languages: list(cell(record, "languages")),
      ratingLabel: cell(record, "ratingLabel"),
      year: cell(record, "year"),
      series: cell(record, "series"),
      status: cell(record, "status"),
      firstRead: date(cell(record, "firstRead")),
      timesRead: cell(record, "timesRead"),
      adaptedMovie: list(cell(record, "adaptedMovie"))[0],
    });
    if (cell(record, "done")) meta.done = bool(cell(record, "done"));
    relations.push(...relationEntries(cell(record, "book", "books")));
    return { type: "book", title: name, content: cleanBody(source, name), meta: compact(meta), relations };
  }

  const type = ["area", "project", "task", "note", "resource", "notebook", "topic"].includes(kind)
    ? kind
    : "note";
  const status = cell(record, "status");
  const priority = cell(record, "priority");
  const looseNotebook = relationTitles(cell(record, "notebook")).join(", ");
  const looseTopic = relationTitles(cell(record, "topic")).join(", ");
  Object.assign(meta, {
    status: type === "project" ? status || "Inbox" : undefined,
    priority: type === "task" ? (TASK_PRIORITY.includes(priority) ? priority : priority || "Medium") : undefined,
    dueDate: type === "task" ? date(cell(record, "dueDate")) : undefined,
    startDate: type === "project" ? date(cell(record, "startDate")) : undefined,
    endDate: type === "project" ? date(cell(record, "endDate")) : undefined,
    url: type === "resource" ? cell(record, "url") : undefined,
    // The text is a fallback for a name with no node behind it; the link is the
    // real edge and the reader prefers it.
    notebook: type === "note" ? looseNotebook || undefined : undefined,
    topic: type === "note" ? looseTopic || undefined : undefined,
  });
  if (cell(record, "done")) meta.done = bool(cell(record, "done"));
  if (cell(record, "archive")) meta.archive = bool(cell(record, "archive"));
  if (cell(record, "favorite")) meta.favorite = bool(cell(record, "favorite"));
  if (type === "project" && !PROJECT_STATUS.includes(meta.status)) meta.status = "Inbox";

  return {
    type,
    title: name,
    content: cleanBody(source, name),
    meta: compact(meta),
    relations: dedupeRelations(relations),
    // Planning only: where the page sat in the export, for folder linking. Never
    // written to the node (applyImport copies named fields only).
    sourcePath: page?.path ?? "",
    unrecognised: properties.unknown,
  };
}

// The same edge can arrive twice — a CSV column and the page's own `Areas:` line
// — so entries collapse on the relaxed title, which is what the store links by.
function dedupeRelations(relations) {
  const seen = new Set();
  const kept = [];
  for (const entry of relations) {
    const key = columnKey(entry.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  return kept;
}

// Relations are kept as `[[Title]]` in the body: the store reads links from
// content only, and that is what fills backlinks and the project rollup. The
// resolution is id first — a page's Notion id survives a rename on either side —
// and falls back to the title when the export carries no id.
function linkRelations(plan, existing = []) {
  const byTitle = new Map();
  const byId = new Map();
  for (const node of plan.nodes) {
    byTitle.set(columnKey(node.title), node);
    const id = node.meta?.notionId;
    if (id) byId.set(String(id).toLowerCase(), node.title);
  }
  // A stored node the export names by id but that this plan does not create (it
  // was deleted here, or lives in another export) resolves to the title it has.
  for (const node of existing) {
    const id = node?.meta?.notionId;
    if (!id || !node?.title) continue;
    const key = String(id).toLowerCase();
    if (!byId.has(key)) byId.set(key, node.title);
  }
  const byRelaxed = new Map();
  for (const node of plan.nodes) {
    byRelaxed.set(relaxedKey(node.title), node);
  }
  // A title the export spells slightly differently from the stored page still
  // links: the stored spelling wins, because that is what the store resolves.
  const storedTitles = new Map();
  for (const node of existing) {
    if (node?.title) storedTitles.set(relaxedKey(node.title), node.title);
  }
  const resolve = (entry) => {
    const title = typeof entry === "string" ? entry : String(entry?.title ?? "");
    const notionId = typeof entry === "string" ? "" : String(entry?.notionId ?? "").toLowerCase();
    if (notionId && byId.has(notionId)) {
      const target = byTitle.get(columnKey(byId.get(notionId)));
      if (target) return { title: target.title, target, known: true };
      return { title: byId.get(notionId), target: null, known: true };
    }
    const key = relaxedKey(title);
    const target = byTitle.get(columnKey(title)) ?? byRelaxed.get(key) ?? null;
    if (target) return { title: target.title, target, known: true };
    const stored = storedTitles.get(key);
    return { title: stored ?? title, target: null, known: Boolean(stored) };
  };
  const backlinks = new Map();

  // A note may name a Notebook or Topic the export never included as a row. The
  // link has to land anyway, so the plan grows one stub of that type — unless a
  // node of that type and title already exists in the store.
  const stubKey = (type, title) => `${type}:${columnKey(title)}`;
  const held = new Set(existing.filter((node) => node?.type && node?.title).map((node) => stubKey(node.type, node.title)));
  const stubs = new Set();
  for (const node of plan.nodes) {
    for (const entry of node.relations ?? []) {
      if (typeof entry !== "object" || !["notebook", "topic"].includes(entry.field)) continue;
      const { title, target } = resolve(entry);
      const key = columnKey(title);
      if (target || !key || held.has(stubKey(entry.field, title)) || stubs.has(stubKey(entry.field, title))) {
        continue;
      }
      const stub = {
        title,
        type: entry.field,
        content: "",
        meta: entry.notionId ? { notionId: entry.notionId } : {},
        relations: [],
        previous: null,
      };
      stubs.add(stubKey(entry.field, title));
      plan.nodes.push(stub);
      byTitle.set(key, stub);
      if (entry.notionId) byId.set(entry.notionId.toLowerCase(), title);
    }
  }

  // Folder path is an edge Notion never writes as a column: a lecture note under
  // `Projects/Build Garden <id>/` gets its [[Build Garden]] link here, before the
  // backlink pass so the project sees it too.
  const folderEdges = folderLinkEdges(plan.nodes, existing);
  const planNodes = new Set(plan.nodes);
  for (const { child, parent } of folderEdges) {
    appendLink(child, parent.title);
    if (!planNodes.has(parent)) continue;
    if (!backlinks.has(parent)) backlinks.set(parent, new Set());
    backlinks.get(parent).add(child.title);
  }
  if (folderEdges.length) plan.counts.folderLinks = folderEdges.length;
  // The path was planning input only; the plan carries content and meta, not
  // where the zip happened to put the file.
  for (const node of plan.nodes) if ("sourcePath" in node) delete node.sourcePath;

  for (const node of plan.nodes) {
    const entries = [...(node.relations ?? [])];
    if (node.meta?.adaptedFrom) entries.push(node.meta.adaptedFrom);
    if (node.meta?.adaptedMovie) entries.push(node.meta.adaptedMovie);
    for (const entry of entries) {
      const { title, target, known } = resolve(entry);
      if (target === node) continue;
      // A free-text Notes cell ("Studies") is prose, not a relation: it links
      // only when it names a page this plan or the store really has, or the
      // `[[Studies]]` token dangles in the brain forever.
      if (!target && !known && typeof entry === "object" && entry.field === "note" && !entry.notionId) continue;
      // Write the node's own title, never the CSV cell text: the store resolves
      // [[tokens]] by exact (lowercased) title, so "Health - Fitness" for a node
      // named "Health & Fitness" would leave the relation dangling.
      appendLink(node, title, Boolean(target));
      if (target) {
        if (!backlinks.has(target)) backlinks.set(target, new Set());
        backlinks.get(target).add(node.title);
      }
    }
  }

  for (const [node, titles] of backlinks) {
    for (const title of titles) appendLink(node, title);
  }
}

// A relation naming the node's own title is only skipped when it really points
// at nothing: a film and its book can share a title, and that link must exist.
function appendLink(node, title, sameTitledTarget = false) {
  const clean = String(title ?? "").trim();
  if (!clean) return;
  if (!sameTitledTarget && columnKey(clean) === columnKey(node.title)) return;
  const token = `[[${clean}]]`;
  if (node.content.includes(token)) return;
  node.content = node.content ? `${node.content}\n\n${token}` : token;
}

const TOKEN = /\[\[([^[\]\n]{1,140})\]\]/g;

function linkTitles(content) {
  const titles = [];
  for (const match of String(content ?? "").matchAll(TOKEN)) {
    const title = match[1].trim();
    if (title) titles.push(title);
  }
  return titles;
}

// A re-import over a page an older build stored with Notion's property block
// still at the top ("Created time: …", "Cover: ", "Notebook: …") removes those
// lines and the `[Untitled]` view block — nothing else: prose below stays as it
// is, and the reader sees the count in the import summary.
export function cleanImportedProse(content) {
  const text = String(content ?? "");
  if (!text.trim()) return { content: text, removedLines: 0 };
  const scan = scanProperties(text);
  const before = text.split("\n").length;
  const kept = scan.drop.size ? scan.lines.filter((_, index) => !scan.drop.has(index)).join("\n") : text;
  const cleaned = stripViewBlocks(kept);
  return { content: cleaned, removedLines: Math.max(0, before - cleaned.split("\n").length) };
}

// The Settings "Clean Notion view blocks" pass over what the store already
// holds: one update per page still carrying property lines or a view block, and
// the leftover `Untitled` stubs — empty, untagged, and named by nothing anymore.
export function notionViewCleanup(nodes) {
  const list = (nodes ?? []).filter(Boolean);
  const updates = [];
  const after = new Map();
  for (const node of list) {
    const content = String(node.content ?? "");
    const cleaned = content.trim() ? cleanImportedProse(content) : { content, removedLines: 0 };
    if (cleaned.content !== content) {
      updates.push({ id: node.id, title: node.title, content: cleaned.content, removedLines: cleaned.removedLines });
      after.set(node.id, cleaned.content);
    } else {
      after.set(node.id, content);
    }
  }

  const referenced = new Set();
  for (const node of list) {
    for (const title of linkTitles(after.get(node.id))) referenced.add(relaxedKey(title));
    if (after.get(node.id) === node.content && node.content) {
      for (const link of node.links ?? []) if (link?.title) referenced.add(relaxedKey(link.title));
    }
  }

  const stubs = [];
  for (const node of list) {
    if (relaxedKey(String(node.title ?? "")) !== "untitled") continue;
    if (String(after.get(node.id) ?? "").trim()) continue;
    if ((node.tags ?? []).length) continue;
    if (referenced.has("untitled")) continue;
    stubs.push({ id: node.id, title: node.title });
  }
  return { updates, stubs };
}

// Re-import over a node the store already holds: the local prose is master, and
// only the relations the export proves are missing are added. Meta fills empty
// keys and never overwrites a value the reader edited.
const IMPORT_PROTECTED_META = new Set([
  "poster", "backdrop", "tmdbId", "imdbId", "overview", "cover", "pages",
  "olKey", "olChecked", "adaptation",
]);

export function mergeImport(prior, incoming) {
  if (!prior) {
    return { content: String(incoming.content ?? ""), meta: { ...(incoming.meta ?? {}) }, addedLinks: 0, removedLines: 0 };
  }
  const cleaned = cleanImportedProse(prior.content ?? "");
  const content = cleaned.content;
  const present = new Set(linkTitles(content).map(relaxedKey));
  let merged = content;
  let addedLinks = 0;
  for (const title of linkTitles(incoming.content)) {
    const key = relaxedKey(title);
    if (!key || present.has(key)) continue;
    merged = setRelation(merged, title);
    present.add(key);
    addedLinks += 1;
  }
  const meta = { ...(prior.meta ?? {}) };
  for (const [key, value] of Object.entries(incoming.meta ?? {})) {
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) continue;
    if (key === "notionId") {
      if (!meta.notionId) meta.notionId = value;
      continue;
    }
    // TMDB / Open Library fields belong to the enricher, never to a re-import.
    if (IMPORT_PROTECTED_META.has(key)) continue;
    if (meta[key] == null || meta[key] === "") meta[key] = value;
  }
  return { content: merged, meta, addedLinks, removedLines: cleaned.removedLines };
}

// A note whose title is a project's title is the project's own page imported as a
// page before nested row folders were understood. Reported, never deleted here.
export function duplicateProjectNotes(nodes) {
  const projects = new Map();
  for (const node of nodes) {
    if (node?.type === "project") projects.set(columnKey(node.title), node);
  }
  return nodes.filter((node) => {
    if (node?.type !== "note") return false;
    const project = projects.get(columnKey(node.title));
    if (!project) return false;
    const noteId = String(node.meta?.notionId ?? "");
    return !noteId || noteId !== String(project.meta?.notionId ?? "");
  });
}

// Plain text on purpose: it is meant to be copied out of the page and pasted
// back, so it names every CSV, how it was recognised and what it contains.
export function breakdownText(plan) {
  const lines = ["EXPORT BREAKDOWN", `CSVs found: ${plan.sources.length}`];
  for (const source of plan.sources) {
    const via = source.type === "lookup"
      ? ""
      : source.skipped
        ? " (skipped)"
        : ` (${source.matchedBy}${source.matchedBy === "fallback" ? " — no name or column signature matched" : ""})`;
    lines.push(`  ${source.path}`);
    lines.push(`    → ${source.type}${via} · ${source.rows} rows · ${source.headers.join(" | ") || "no headers"}`);
    // Every column, not the first six: a duplicate relation column ("Projects 1")
    // sits where Notion puts it, often past the sixth.
    for (const column of source.columns ?? []) {
      const sample = column.sample ? ` — e.g. “${column.sample}”` : "";
      lines.push(`      ${column.name} → ${column.field} · ${column.cells} filled${sample}`);
    }
  }
  lines.push("", "TOP-LEVEL FOLDERS (markdown files)");
  for (const folder of plan.folders) {
    lines.push(
      `  ${folder.folder} → ${folder.md} .md: ${folder.rowPages} row pages, ${folder.dbPages} unclaimed in a database folder, ${folder.notes} imported as notes`,
    );
    if (folder.typed) lines.push(`    ${folder.typed} page(s) imported with their database's type (no row on the sheet)`);
    if (folder.mediaPages) lines.push(`    ${folder.mediaPages} film/book page(s) left out (Skip Movies & Books)`);
    if (folder.unclaimed?.length) lines.push(`    unclaimed: ${folder.unclaimed.join(", ")}`);
  }
  if (plan.counts.folderLinks) {
    lines.push("", `FILED BY FOLDER: ${plan.counts.folderLinks} link(s) from the page's folder path`);
  }
  if (plan.unrecognised?.length) {
    lines.push("", "PROPERTY LINES NOT RECOGNISED (kept as prose)");
    for (const entry of plan.unrecognised) {
      lines.push(`  ${entry.path}`);
      lines.push(`    ${entry.keys.join(", ")}`);
    }
  }
  return lines.join("\n");
}

export function summarise(plan, existing = plan.existing ?? []) {
  const order = ["area", "notebook", "topic", "project", "task", "note", "resource", "cinema", "book"];
  const labels = {
    area: "areas",
    notebook: "notebooks",
    topic: "topics",
    project: "projects",
    task: "tasks",
    note: "notes",
    resource: "resources",
    cinema: "films & series",
    book: "books",
  };
  // Counted from the plan's nodes, not from the rows: a Notebook or Topic stub
  // the export never listed is still a node the import creates.
  const counts = {};
  for (const node of plan.nodes) {
    const key = node.type === "movie" || node.type === "series" ? "cinema" : node.type;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const parts = order
    .filter((key) => counts[key])
    .map((key) => `${counts[key]} ${labels[key]}`);
  if (plan.counts.lookupRows) parts.push(`${plan.counts.lookupRows} lookup rows skipped`);
  if (plan.skippedMedia) parts.push(`${plan.skippedMedia} films & books skipped`);

  const byTitle = new Map();
  for (const node of plan.nodes) byTitle.set(columnKey(node.title), node);
  // A link that lands on a page already in the store is an edge too: on a
  // re-import the other side of the relation is often not in the plan at all.
  const inStore = new Map();
  for (const node of existing) {
    if (!node?.type || !node?.title) continue;
    const key = columnKey(node.title);
    if (!inStore.has(key)) inStore.set(key, node);
  }
  const edges = {
    "area+project": new Set(),
    "note+project": new Set(),
    "area+note": new Set(),
    "area+notebook": new Set(),
    "note+notebook": new Set(),
    "note+topic": new Set(),
    "notebook+topic": new Set(),
  };
  for (const node of plan.nodes) {
    for (const title of linkTitles(node.content)) {
      const key = columnKey(title);
      const other = byTitle.get(key) ?? inStore.get(key);
      if (!other || other === node) continue;
      if (other.meta?.notionId && other.meta.notionId === node.meta?.notionId) continue;
      const pair = [node, other]
        .map((side) => `${side.type}:${columnKey(side.title)}`)
        .sort()
        .join("|");
      const types = [node.type, other.type].sort().join("+");
      if (edges[types]) edges[types].add(pair);
    }
  }
  const updated = plan.nodes.filter((node) => node.previous).length;

  return {
    total: plan.nodes.length,
    text: parts.length ? parts.join(" · ") : "No importable rows found.",
    links: {
      areasToProjects: edges["area+project"].size,
      notesToProjects: edges["note+project"].size,
      notesToAreas: edges["area+note"].size,
      notebooksToAreas: edges["area+notebook"].size,
      notesToNotebooks: edges["note+notebook"].size,
      notesToTopics: edges["note+topic"].size,
      notebooksToTopics: edges["notebook+topic"].size,
    },
    unrecognised: plan.unrecognised ?? [],
    created: plan.nodes.length - updated,
    updated,
  };
}

// Writes the plan through the store, yielding so a large workspace does not
// freeze the tab while the sync queue fills.
export async function applyImport(plan, { save, onProgress } = {}) {
  if (typeof save !== "function") throw new Error("applyImport needs a save function");
  let done = 0;
  let created = 0;
  let updated = 0;
  let retyped = 0;
  let cleanedLines = 0;
  let cleanedNotes = 0;
  // With "Skip Movies & Books" on, a film or book never reaches the store, even
  // if a plan built without the option is applied.
  const planned = (Array.isArray(plan?.nodes) ? plan.nodes : []).filter(Boolean);
  const nodes = plan?.skipMedia ? planned.filter((node) => !MEDIA_NODE_TYPES.has(node.type)) : planned;
  for (const node of nodes) {
    const prior = node.previous ?? null;
    if (prior) {
      const merged = mergeImport(prior, node);
      // A page that was a bare note before its database was understood takes its
      // real type in place; a typed page is never turned back into a note.
      const type = prior.type === "note" && RETYPE_TYPES.has(node.type) ? node.type : prior.type;
      const payload = { id: prior.id, content: merged.content, meta: merged.meta };
      if (type !== prior.type) {
        payload.type = type;
        retyped += 1;
      }
      save(payload);
      updated += 1;
      if (merged.removedLines) {
        cleanedLines += merged.removedLines;
        cleanedNotes += 1;
      }
    } else {
      save({
        id: node.id,
        title: node.title,
        type: node.type,
        content: node.content,
        createdAt: node.createdAt,
        meta: node.meta,
      });
      created += 1;
    }
    done += 1;
    if (onProgress) onProgress(done, nodes.length);
    if (done % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { total: done, created, updated, retyped, cleanedLines, cleanedNotes };
}
