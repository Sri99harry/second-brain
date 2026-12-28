import { esc } from "./util.js";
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

export function resolveLinks(links, titleMap) {
  return links.map((link) => {
    const node = titleMap.get(link.title.toLowerCase());
    return { title: link.title, id: node ? node.id : null };
  });
}

function inline(source, titleMap) {
  const codes = [];
  let text = source.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });

  const combined = /\[\[([^[\]\n]{1,140})\]\]|(^|[\s([{>*,;:!?])#([a-z0-9][a-z0-9_/-]*)/gi;

  text = text.replace(combined, (full, linkTitle, lead, tag) => {
    if (linkTitle !== undefined) {
      const title = linkTitle.trim();
      const node = titleMap.get(title.toLowerCase());
      if (node) {
        return `<a class="link-ref" href="#/node/${esc(node.id)}" data-node-link="${esc(node.id)}">${esc(title)}</a>`;
      }
      return `<button type="button" class="link-dangling" data-create-link="${esc(title)}" title="No node with this title yet — tap to create it">${esc(title)}</button>`;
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

export function renderBody(raw, titleMap) {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";

  const lines = text.split("\n");
  const out = [];
  let paragraph = [];
  let list = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${inline(esc(paragraph.join("\n")), titleMap)}</p>`);
    paragraph = [];
  };

  const flushList = () => {
    if (!list) return;
    out.push(`<ul>${list.map((item) => `<li>${inline(esc(item), titleMap)}</li>`).join("")}</ul>`);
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
      out.push(`<h3>${inline(esc(heading[2]), titleMap)}</h3>`);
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
      out.push(`<blockquote>${inline(esc(quote[1]), titleMap)}</blockquote>`);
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
