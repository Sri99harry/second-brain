// The PARA backbone: Projects grouped by their Notion status, then the Areas and
// Resources that hold them. Progress is never stored — every card and the reader
// ask store.js for a fresh rollup over the tasks linked to that project.
import { all, linkedWith, nodesOfType, projectProgress } from "../store.js";
import { NOTE_TYPES, PROJECT_GROUPS } from "../catalog.js";
import { unlinkedQueue } from "../link-lib.js";
import { esc, fmtDay } from "../util.js";
import { emptyState, progressBar } from "../rows.js";

const TABS = [
  { id: "", label: "Projects" },
  { id: "areas", label: "Areas" },
  { id: "notebooks", label: "Notebooks" },
  { id: "topics", label: "Topics" },
  { id: "resources", label: "Resources" },
];

function tabBar(active) {
  return `<nav class="segmented" aria-label="PARA sections">${TABS.map(
    (tab) =>
      `<a class="segment${tab.id === active ? " is-active" : ""}" href="#/projects${
        tab.id ? `/${tab.id}` : ""
      }"${tab.id === active ? ' aria-current="page"' : ""}>${esc(tab.label)}</a>`,
  ).join("")}</nav>`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// A card reads like a Notion card: status first, then the title, the area it is
// filed under, the dates, progress over its linked tasks, and the counts of what
// hangs off it. The empty progress bar is left out rather than drawn at zero.
function projectCard(project) {
  const meta = project.meta ?? {};
  const status = meta.status || "Inbox";
  const progress = projectProgress(project);
  const areas = linkedWith(project, ["area"]);
  const notes = linkedWith(project, NOTE_TYPES);
  const resources = linkedWith(project, ["resource"]);
  const dates = [meta.startDate, meta.endDate].filter(Boolean).map(fmtDay);
  const counts = [
    notes.length ? `${notes.length} note${notes.length === 1 ? "" : "s"}` : "",
    resources.length ? `${resources.length} resource${resources.length === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return `<a class="project-card" href="#/node/${esc(project.id)}">
      <span class="project-top">
        <span class="pill pill-status" data-status="${esc(status)}">${esc(status)}</span>
        ${meta.favorite === true ? `<span class="chip chip-star" title="Favourite">★</span>` : ""}
      </span>
      <span class="project-title">${esc(project.title)}</span>
      ${
        areas.length
          ? `<span class="project-areas">${areas
              .map((area) => `<span class="chip chip-area">${esc(area.title)}</span>`)
              .join("")}</span>`
          : ""
      }
      ${dates.length ? `<span class="project-dates">${esc(dates.join(" → "))}</span>` : ""}
      ${
        progress.total
          ? progressBar(progress.percent, progress)
          : `<span class="project-tasks">${progress.done ? "" : "no tasks yet"}</span>`
      }
      ${counts ? `<span class="project-foot">${esc(counts)}</span>` : ""}
    </a>`;
}

function statusGroup(group) {
  const slug = group.status.replace(/\s+/g, "-");
  const head = `<h2 id="status-${esc(slug)}">${esc(group.status)}</h2><span class="para-count">${group.list.length}</span>`;
  const grid = `<div class="project-grid">${group.list.map(projectCard).join("")}</div>`;
  // Inbox is where captures pile up, so it folds away once it is longer than a
  // single row of cards; a short inbox stays open.
  if (group.status === "Inbox" && group.list.length > 4) {
    return `<details class="status-group status-inbox">
        <summary class="status-head">${head}<span class="status-chevron" aria-hidden="true">▸</span></summary>
        ${grid}
      </details>`;
  }
  return `<section class="status-group" aria-labelledby="status-${esc(slug)}">
      <div class="status-head">${head}</div>
      ${grid}
    </section>`;
}

function areaCard(area) {
  const projects = linkedWith(area, ["project"]);
  const notes = linkedWith(area, NOTE_TYPES);
  const resources = linkedWith(area, ["resource"]);
  return `<a class="link-card" href="#/node/${esc(area.id)}">
      <span class="link-card-title">${esc(area.title)}</span>
      <span class="hint">${projects.length} project${projects.length === 1 ? "" : "s"} · ${notes.length} note${
        notes.length === 1 ? "" : "s"
      } · ${resources.length} resource${resources.length === 1 ? "" : "s"}</span>
    </a>`;
}

function resourceCard(resource) {
  const url = String(resource.meta?.url ?? "").trim();
  const host = hostOf(url);
  const tags = resource.tags.map((tag) => `#${tag}`).join(" ");
  return `<a class="link-card" href="#/node/${esc(resource.id)}">
      <span class="link-card-title">${esc(resource.title)}</span>
      <span class="hint">${esc([host, tags].filter(Boolean).join(" · ") || "no URL saved")}</span>
    </a>`;
}

function notebookCard(notebook) {
  const notes = linkedWith(notebook, NOTE_TYPES);
  const areas = linkedWith(notebook, ["area"]);
  const topics = linkedWith(notebook, ["topic"]);
  const filed = areas.length ? areas.map((area) => area.title).join(" · ") : "no area yet";
  return `<a class="link-card" href="#/node/${esc(notebook.id)}">
      <span class="link-card-title">${esc(notebook.title)}</span>
      <span class="hint">${notes.length} note${notes.length === 1 ? "" : "s"} · ${
        topics.length ? `${topics.length} topic${topics.length === 1 ? "" : "s"}` : "no topics yet"
      } · ${esc(filed)}</span>
    </a>`;
}

function topicCard(topic) {
  const notes = linkedWith(topic, NOTE_TYPES);
  const notebooks = linkedWith(topic, ["notebook"]);
  return `<a class="link-card" href="#/node/${esc(topic.id)}">
      <span class="link-card-title">${esc(topic.title)}</span>
      <span class="hint">${notes.length} note${notes.length === 1 ? "" : "s"} · ${
        notebooks.length ? `${notebooks.length} notebook${notebooks.length === 1 ? "" : "s"}` : "no notebooks yet"
      }</span>
    </a>`;
}

function projectsTab(route) {
  const areas = nodesOfType("area");
  const areaId = route.query.get("area") ?? "";
  const showArchived = route.query.get("archived") === "1";

  let projects = nodesOfType("project");
  if (!showArchived) projects = projects.filter((project) => project.meta?.archive !== true);
  if (areaId) projects = projects.filter((project) => linkedWith(project, ["area"]).some((area) => area.id === areaId));

  const groups = PROJECT_GROUPS.map((status) => ({
    status,
    list: projects.filter((project) => (project.meta?.status || "Inbox") === status),
  })).filter((group) => group.list.length);

  const filters = `<div class="chip-row" role="group" aria-label="Filter projects">
      <a class="chip${areaId ? "" : " is-active"}" href="#/projects">All areas</a>
      ${areas
        .map(
          (area) =>
            `<a class="chip${area.id === areaId ? " is-active" : ""}" href="#/projects?area=${esc(area.id)}${
              showArchived ? "&archived=1" : ""
            }">${esc(area.title)}</a>`,
        )
        .join("")}
      <a class="chip${showArchived ? " is-active" : ""}" href="#/projects?${showArchived ? "" : "archived=1"}${
        areaId ? `&area=${esc(areaId)}` : ""
      }">${showArchived ? "Hiding nothing" : "Show archived"}</a>
    </div>`;

  const areaShelf = areas.length
    ? `<section class="panel para-shelf" aria-labelledby="areas-heading">
        <div class="panel-head">
          <h2 id="areas-heading">Areas</h2>
          <a class="hint" href="#/projects/areas">All ${areas.length} →</a>
        </div>
        <div class="link-list">${areas.map(areaCard).join("")}</div>
      </section>`
    : "";
  const notebooks = nodesOfType("notebook");
  const notebookShelf = notebooks.length
    ? `<section class="panel para-shelf" aria-labelledby="notebooks-heading">
        <div class="panel-head">
          <h2 id="notebooks-heading">Notebooks</h2>
          <a class="hint" href="#/projects/notebooks">All ${notebooks.length} →</a>
        </div>
        <div class="link-list">${notebooks.slice(0, 4).map(notebookCard).join("")}</div>
      </section>`
    : "";
  const resources = nodesOfType("resource");
  const resourceShelf = resources.length
    ? `<section class="panel para-shelf" aria-labelledby="resources-heading">
        <div class="panel-head">
          <h2 id="resources-heading">Resources</h2>
          <a class="hint" href="#/projects/resources">All ${resources.length} →</a>
        </div>
        <div class="link-list">${resources.slice(0, 4).map(resourceCard).join("")}</div>
      </section>`
    : "";

  const body = groups.length
    ? groups.map(statusGroup).join("")
    : emptyState({
        title: areaId ? "No projects in this area yet" : "No projects yet",
        body: "A project is a node with a status and a date range. Write [[Area name]] inside it to file it, and link tasks to it to fill the progress bar.",
        actionLabel: "New project",
        actionAttr: "data-open-capture data-capture-type=\"project\"",
      });

  const triage = unlinkedQueue(all()).length;
  return `<header class="page-head">
      <h1 class="page-title">Projects</h1>
      <div class="page-actions">
        <a class="btn btn-quiet btn-sm" href="#/triage">Link Triage${triage ? ` · ${triage}` : ""}</a>
        <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="project">New project</button>
      </div>
    </header>
    ${filters}
    ${body}
    ${groups.length ? `<div class="para-shelves">${areaShelf}${notebookShelf}${resourceShelf}</div>` : ""}`;
}

function areasTab() {
  const areas = nodesOfType("area");
  if (!areas.length) {
    return emptyState({
      title: "No areas yet",
      body: "Areas sit above projects: Health, Work, Reading. Link a project to one with [[Area name]] and it appears here automatically.",
      actionLabel: "New area",
      actionAttr: "data-open-capture data-capture-type=\"area\"",
    });
  }
  return `<header class="page-head">
      <h1 class="page-title">Areas</h1>
      <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="area">New area</button>
    </header>
    <div class="link-list">${areas.map(areaCard).join("")}</div>`;
}

function notebooksTab() {
  const notebooks = nodesOfType("notebook");
  if (!notebooks.length) {
    return emptyState({
      title: "No notebooks yet",
      body: "A notebook holds the notes of one subject inside an area. Link a note to it with [[Notebook name]], or pick it in the note's editor, and the note appears inside.",
      actionLabel: "New notebook",
      actionAttr: "data-open-capture data-capture-type=\"notebook\"",
    });
  }
  return `<header class="page-head">
      <h1 class="page-title">Notebooks</h1>
      <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="notebook">New notebook</button>
    </header>
    <div class="link-list">${notebooks.map(notebookCard).join("")}</div>`;
}

function topicsTab() {
  const topics = nodesOfType("topic");
  if (!topics.length) {
    return emptyState({
      title: "No topics yet",
      body: "A topic is the thread that runs through notes in different notebooks — Memory, Soil, Pricing. A note joins a topic through [[Topic name]], a notebook through its own link.",
      actionLabel: "New topic",
      actionAttr: "data-open-capture data-capture-type=\"topic\"",
    });
  }
  return `<header class="page-head">
      <h1 class="page-title">Topics</h1>
      <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="topic">New topic</button>
    </header>
    <div class="link-list">${topics.map(topicCard).join("")}</div>`;
}

function resourcesTab() {
  const resources = nodesOfType("resource");
  if (!resources.length) {
    return emptyState({
      title: "No resources yet",
      body: "A resource is a link worth keeping — a video, an article, a tool. Give it a URL and link it to the projects and areas it serves.",
      actionLabel: "New resource",
      actionAttr: "data-open-capture data-capture-type=\"resource\"",
    });
  }
  return `<header class="page-head">
      <h1 class="page-title">Resources</h1>
      <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="resource">New resource</button>
    </header>
    <div class="link-list">${resources.map(resourceCard).join("")}</div>`;
}

export function renderProjects(view, route) {
  const tab = route.param ?? "";
  const known = TABS.some((entry) => entry.id === tab);
  const active = known ? tab : "";
  const content =
    active === "areas"
      ? areasTab()
      : active === "notebooks"
        ? notebooksTab()
        : active === "topics"
          ? topicsTab()
          : active === "resources"
            ? resourcesTab()
            : projectsTab(route);
  view.innerHTML = `${tabBar(active)}${content}`;
}
