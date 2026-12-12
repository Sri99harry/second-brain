// The PARA backbone: Projects grouped by their Notion status, then the Areas and
// Resources that hold them. Progress is never stored — every card and the reader
// ask store.js for a fresh rollup over the tasks linked to that project.
import { linkedWith, nodesOfType, projectProgress } from "../store.js";
import { NOTE_TYPES, PROJECT_GROUPS } from "../catalog.js";
import { esc, fmtDay } from "../util.js";
import { emptyState, progressBar } from "../rows.js";

const TABS = [
  { id: "", label: "Projects" },
  { id: "areas", label: "Areas" },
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

function projectCard(project) {
  const meta = project.meta ?? {};
  const progress = projectProgress(project);
  const areas = linkedWith(project, ["area"]);
  const dates = [meta.startDate, meta.endDate].filter(Boolean).map(fmtDay);
  const foot = [
    areas.map((area) => area.title).join(", "),
    progress.total ? `${progress.total} task${progress.total === 1 ? "" : "s"}` : "no tasks",
  ]
    .filter(Boolean)
    .join(" · ");

  return `<a class="project-card" href="#/node/${esc(project.id)}">
      <span class="project-top">
        <span class="project-title">${esc(project.title)}</span>
        ${meta.favorite === true ? `<span class="chip chip-star" title="Favourite">★</span>` : ""}
      </span>
      ${dates.length ? `<span class="project-dates">${esc(dates.join(" → "))}</span>` : ""}
      ${progressBar(progress.percent, progress)}
      <span class="project-foot">${esc(foot)}</span>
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

  const body = groups.length
    ? groups
        .map(
          (group) => `<section class="status-group" aria-labelledby="status-${esc(group.status.replace(/\s+/g, "-"))}">
            <div class="status-head">
              <h2 id="status-${esc(group.status.replace(/\s+/g, "-"))}">${esc(group.status)}</h2>
              <span class="para-count">${group.list.length}</span>
            </div>
            <div class="project-grid">${group.list.map(projectCard).join("")}</div>
          </section>`,
        )
        .join("")
    : emptyState({
        title: areaId ? "No projects in this area yet" : "No projects yet",
        body: "A project is a node with a status and a date range. Write [[Area name]] inside it to file it, and link tasks to it to fill the progress bar.",
        actionLabel: "New project",
        actionAttr: "data-open-capture data-capture-type=\"project\"",
      });

  return `<header class="page-head">
      <h1 class="page-title">Projects</h1>
      <button class="btn btn-primary btn-sm" type="button" data-open-capture data-capture-type="project">New project</button>
    </header>
    ${filters}
    ${body}`;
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
    <div class="link-list">${areas
      .map((area) => {
        const projects = linkedWith(area, ["project"]);
        const notes = linkedWith(area, NOTE_TYPES);
        const resources = linkedWith(area, ["resource"]);
        return `<a class="link-card" href="#/node/${esc(area.id)}">
            <span class="link-card-title">${esc(area.title)}</span>
            <span class="hint">${projects.length} project${projects.length === 1 ? "" : "s"} · ${notes.length} note${
              notes.length === 1 ? "" : "s"
            } · ${resources.length} resource${resources.length === 1 ? "" : "s"}</span>
          </a>`;
      })
      .join("")}</div>`;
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
    <div class="link-list">${resources
      .map((resource) => {
        const url = String(resource.meta?.url ?? "").trim();
        const host = hostOf(url);
        const tags = resource.tags.map((tag) => `#${tag}`).join(" ");
        return `<a class="link-card" href="#/node/${esc(resource.id)}">
            <span class="link-card-title">${esc(resource.title)}</span>
            <span class="hint">${esc([host, tags].filter(Boolean).join(" · ") || "no URL saved")}</span>
          </a>`;
      })
      .join("")}</div>`;
}

export function renderProjects(view, route) {
  const tab = route.param ?? "";
  const known = TABS.some((entry) => entry.id === tab);
  const active = known ? tab : "";
  const content = active === "areas" ? areasTab() : active === "resources" ? resourcesTab() : projectsTab(route);
  view.innerHTML = `${tabBar(active)}${content}`;
}
