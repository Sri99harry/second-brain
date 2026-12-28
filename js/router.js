export function parseRoute() {
  const raw = location.hash.replace(/^#/, "") || "/home";
  const [pathPart, queryPart = ""] = raw.split("?");
  const segments = pathPart
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  return {
    name: segments[0] || "home",
    param: segments[1] ?? null,
    param2: segments[2] ?? null,
    segments,
    query: new URLSearchParams(queryPart),
  };
}

export function go(path) {
  const target = `#${path}`;
  if (location.hash === target) {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  location.hash = target;
}

export function setActive(name) {
  document.querySelectorAll("[data-nav]").forEach((link) => {
    if (link.dataset.nav === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}
