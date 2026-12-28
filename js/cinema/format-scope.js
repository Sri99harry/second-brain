import { formatIconSvg, formatsForNode, normalizeFormatState } from "../cinema-library-adapter.js";
import { getSettings } from "../store.js";
import { esc } from "../util.js";
import { cinemaRecords } from "./metadata.js";

export const FORMAT_LIBRARY_PRESENTATION = Object.freeze({ canvas: "graphite", posterBackgrounds: false });

const EXPLORE_SECTIONS = [
  { label: "Discover", links: [
    ["genres", "Genres", "Ticket"], ["languages", "Languages", "Book"], ["world-cinema", "World Cinema", "Globe"],
  ] },
  { label: "People & Characters", links: [
    ["actors", "Actors' World", "Comedy"], ["directors", "Directors' World", "Clapper"],
    ["writers", "Writers' World", "Pen"], ["characters-world", "Characters' World", "User"],
  ] },
  { label: "Cinema & Insights", links: [
    ["best-of-cinema", "Best of Cinema", "Star"], ["art", "The Art of Cinema", "Camera"],
    ["adaptations", "Adaptations", "Layers"], ["analytics", "Analytics", "Chart"],
  ] },
];

const explorePaths = {
  Pen: "m4 20 4-1 12-12-3-3L5 16zM14 7l3 3",
  User: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 6 0 0 1 16 0",
  Chart: "M4 4v16h16M8 15v-3m4 3V8m4 7v-5",
};

function exploreIcon(name) {
  const path = explorePaths[name];
  return path
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
    : formatIconSvg(name);
}

const formatThemes = {
  movies: "titanium",
  "web-series": "sapphire",
  sitcoms: "copper",
  miniseries: "amethyst",
  documentaries: "jade",
  "documentary-series": "glacier",
};

export const cinemaFormatTheme = id => Object.hasOwn(formatThemes, id) ? formatThemes[id] : "";

export function cinemaFormatScope(id) {
  const theme = cinemaFormatTheme(id);
  if (!theme) return null;
  const state = normalizeFormatState(getSettings().cinemaFormats);
  const format = state.formats.find(item => item.id === id);
  if (!format) return null;
  const titles = cinemaRecords().filter(node => formatsForNode(node, state).includes(id));
  const ids = new Set(titles.map(title => String(title.id)));
  const hasTitle = id => id != null && ids.has(String(id));
  const linked = rows => rows.filter(row => hasTitle(row.titleId));
  const href = (path = "") => `#/cinema/formats/${encodeURIComponent(id)}${path ? "/" + path : ""}`;
  return {
    id, theme, name: format.name, titles, hasTitle, linked, href,
    landingPalette: ["var(--format-base)", "var(--format-surface)", "var(--format-accent-light)"],
    categoryHref: canonicalHref => href(canonicalHref.slice("#/cinema/".length)),
    characters(book) {
      const journalIds = new Set(linked(book.entries).map(row => String(row.id)));
      const referenceIds = new Set(linked(book.references).map(row => String(row.id)));
      return book.characters.flatMap(profile => {
        const portrayals = linked(profile.portrayals).filter(credit => !credit.missing);
        return portrayals.length ? [{
          ...profile, portrayals, portrayalKeys: portrayals.map(credit => credit.key),
          journalIds: (profile.journalIds || []).filter(key => journalIds.has(String(key))),
          referenceIds: (profile.referenceIds || []).filter(key => referenceIds.has(String(key))),
        }] : [];
      });
    },
  };
}

export function formatNavigation(scope, active = "", tools = "", homeControl = "") {
  const categories = EXPLORE_SECTIONS.some(section => section.links.some(([id]) => id === active));
  return `<header class="format-library-header">
    <a class="format-library-back cinema-back" href="#/cinema/formats"><span aria-hidden="true">&lsaquo;</span> Formats</a>
    ${tools ? "" : `<p class="format-library-wordmark">${esc(scope.name)}</p>`}
    <nav class="format-library-nav" data-cinema-format-nav="${esc(scope.id)}" aria-label="${esc(scope.name)} navigation">
      ${homeControl || `<a href="${scope.href()}" ${!active ? 'aria-current="page"' : ""}>All ${esc(scope.name)}</a>`}
      <details class="format-library-explore">
        <summary ${categories ? 'data-active' : ""}>Explore <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary>
        <div class="format-library-menu format-library-glass" inert>
          ${EXPLORE_SECTIONS.map(({ label, links }) => `<section class="format-library-menu-group" aria-label="${esc(label)}">
            <h2>${esc(label)}</h2>
            ${links.map(([id, name, icon]) => `<a href="${scope.href(id)}" ${id === active ? 'aria-current="page"' : ""}>${exploreIcon(icon)}<span>${esc(name)}</span></a>`).join("")}
          </section>`).join("")}
        </div>
      </details>
      <a href="${scope.href("my-library")}" ${active === "my-library" ? 'aria-current="page"' : ""}>My Library</a>
    </nav>
    ${tools}
  </header>`;
}

export function syncFormatExplore(event) {
  const details = event.target;
  if (details.matches?.(".format-library-explore")) details.querySelector(".format-library-menu").inert = !details.open;
}

export function wrapFormatPage(view, scope, active) {
  const shell = document.createElement("div");
  shell.className = "cinema-format-scope";
  shell.dataset.formatTheme = scope.theme;
  const page = document.createElement("div");
  page.className = "cinema-format-page";
  page.append(...view.childNodes);
  shell.innerHTML = formatNavigation(scope, active);
  shell.addEventListener("toggle", syncFormatExplore, true);
  shell.addEventListener("keydown", event => {
    const disclosure = event.target.closest(".format-library-explore[open]");
    if (event.key !== "Escape" || !disclosure) return;
    disclosure.open = false;
    disclosure.querySelector("summary").focus();
    event.preventDefault();
  });
  shell.append(page);
  view.append(shell);
}
