import { esc, titleKey } from "./util.js";
import { ALL_TYPES, BASE_LABEL, BASE_MARK, MEDIA_CATALOG } from "./catalog.js";

export const TYPES = ALL_TYPES;

export const TYPE_LABEL = {
  ...BASE_LABEL,
  ...Object.fromEntries(Object.entries(MEDIA_CATALOG).map(([type, entry]) => [type, entry.label])),
};

export const TYPE_MARK = {
  ...BASE_MARK,
  ...Object.fromEntries(Object.entries(MEDIA_CATALOG).map(([type, entry]) => [type, entry.mark])),
};

const TAG_PREFIX = "(?:^|[\\s([{>*,;:!?])";
const TAG_NAME = "#([a-z0-9][a-z0-9_/-]*)";

export function extractTags(text) {
  const found = [];
  const re = new RegExp(TAG_PREFIX + TAG_NAME, "gi");
  let match;
  while ((match = re.exec(String(text ?? "")))) {
    const tag = match[1].toLowerCase().replace(/[-/]+$/, "");
    if (tag && !found.includes(tag)) found.push(tag);
  }
  return found;
}

export function extractLinks(text) {
  const found = [];
  const seen = new Set();
  const re = /\[\[([^[\]\n]{1,140})\]\]/g;
  let match;
  while ((match = re.exec(String(text ?? "")))) {
    const title = match[1].trim();
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    found.push({ title, id: null });
  }
  return found;
}

export function linkTitleIndex(nodes) {
  const index = new Map();
  for (const node of nodes) {
    const key = titleKey(node.title);
    index.set(key, index.has(key) ? null : node.id);
  }
  return index;
}

export function resolveLinks(links, savedLinks, titles) {
  const saved = new Map(savedLinks.filter(link => typeof link?.title === "string")
    .map(link => [titleKey(link.title), link]));
  return links.map((link) => {
    const key = titleKey(link.title);
    // Keep both explicit targets and unresolved entries. A missing target can
    // arrive in a later snapshot, so absence must not reassign the saved ID.
    if (saved.has(key)) return { ...saved.get(key), title: link.title };
    return { title: link.title, id: titles.get(key) ?? null };
  });
}

function inline(source, links, sourceId) {
  const codes = [];
  let text = source.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });

  const combined = /\[\[([^[\]\n]{1,140})\]\]|(^|[\s([{>*,;:!?])#([a-z0-9][a-z0-9_/-]*)/gi;

  text = text.replace(combined, (full, linkTitle, lead, tag) => {
    if (linkTitle !== undefined) {
      const title = linkTitle.trim();
      const link = links.get(titleKey(title));
      if (link?.node) {
        const id = esc(link.node.id);
        return `<a class="link-ref" href="#/node/${id}" data-node-link="${id}">${title}</a>`;
      }
      return link?.canCreate
        ? `<button type="button" class="link-dangling" data-create-link="${title}" data-link-source="${esc(sourceId)}" title="Create and link a new node">${title}</button>`
        : `<span class="link-dangling" title="Unresolved link">${title}</span>`;
    }
    const name = tag.toLowerCase().replace(/[-/]+$/, "");
    return `${lead ?? ""}<button type="button" class="inline-tag" data-tag="${esc(name)}">#${esc(name)}</button>`;
  });

  text = text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\n/g, "<br>")
    .replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);

  return text;
}

export function renderBody(raw, outgoingLinks, sourceId) {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";

  const lines = text.split("\n");
  const out = [];
  let paragraph = [];
  let list = null;
  const links = new Map(outgoingLinks.map(link => [titleKey(esc(link.title)), link]));
  const renderInline = text => inline(esc(text), links, sourceId);

  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${renderInline(paragraph.join("\n"))}</p>`);
    paragraph = [];
  };

  const flushList = () => {
    if (!list) return;
    out.push(`<ul>${list.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
    list = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushList();
      out.push(`<h3>${renderInline(heading[2])}</h3>`);
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      flushParagraph();
      list = list ?? [];
      list.push(bullet[1]);
      continue;
    }

    const quote = /^>\s+(.*)$/.exec(trimmed);
    if (quote) {
      flushParagraph();
      flushList();
      out.push(`<blockquote>${renderInline(quote[1])}</blockquote>`);
      continue;
    }

    flushList();
    paragraph.push(trimmed);
  }

  flushParagraph();
  flushList();
  return out.join("");
}

export function tagCounts(nodes) {
  const map = new Map();
  for (const node of nodes) {
    for (const tag of node.tags) {
      const entry = map.get(tag) ?? { tag, count: 0, types: new Set() };
      entry.count += 1;
      entry.types.add(node.type);
      map.set(tag, entry);
    }
  }
  return [...map.values()]
    .map((entry) => ({ tag: entry.tag, count: entry.count, types: [...entry.types].sort() }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
