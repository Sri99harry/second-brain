// The Cinema portal's projector: a static SVG 35mm machine in a bounded
// 320 × 280 stage (never full-screen). Dark-steel body, ice-silver highlights,
// twin perforated reels and a dark film strip threading between them. The
// spinning is CSS (`.reel` rotate on `.is-lit`), so there is no canvas or
// animation loop to tear down; `projectorSound` (js/audio.js) stays here.

const svgA = (hex, a) => {
  const v = hex.replace("#", "");
  const n = parseInt(v.length === 3 ? v.split("").map((c) => c + c).join("") : v, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

// One perforated reel: rim ring, hub and eight circular cutouts. The group
// carries class `reel` (CSS spins it) and rotates around its own centre.
function reelGroup(id, cx, cy, r, rim, steel, steelLight, silver, ivory) {
  const cutouts = Array.from({ length: 8 }, (_, i) => {
    const angle = (i / 8) * Math.PI * 2;
    return `<circle cx="${(cx + Math.cos(angle) * r * 0.55).toFixed(1)}" cy="${(cy + Math.sin(angle) * r * 0.55).toFixed(1)}" r="${(r * 0.17).toFixed(1)}" fill="#05070B" stroke="${svgA(silver, 0.3)}" stroke-width="1"/>`;
  }).join("");
  return `<g class="reel" id="${id}" style="transform-box: fill-box; transform-origin: center;">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${rim})" stroke="${svgA(silver, 0.5)}" stroke-width="1"/>
      <circle cx="${cx}" cy="${cy}" r="${r - 5}" fill="none" stroke="${svgA(ivory, 0.22)}" stroke-width="1"/>
      <circle cx="${cx}" cy="${cy}" r="${r * 0.62}" fill="${steel}"/>
      <circle cx="${cx}" cy="${cy}" r="${r * 0.3}" fill="${steelLight}" stroke="${svgA(silver, 0.55)}" stroke-width="1"/>
      <circle cx="${cx}" cy="${cy}" r="${r * 0.08}" fill="${silver}"/>
      ${cutouts}
    </g>`;
}

export function projectorSvg(palette = {}) {
  const steel = palette.steel || "#141A24";
  const steelLight = palette.steelLight || "#263244";
  const silver = palette.silver || "#8FA4BE";
  const ivory = palette.ivory || "#E8EEF5";
  const cyan = palette.cyan || "#67b7d1";
  const void_ = palette.bg1 || "#05070b";

  return `<svg class="projector-svg" viewBox="0 0 320 280" width="320" height="280" role="img" aria-label="A 35mm film projector. Activate to roll film.">
    <defs>
      <linearGradient id="p-steel" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${steelLight}"/><stop offset="0.45" stop-color="${steel}"/><stop offset="0.55" stop-color="${steel}"/><stop offset="1" stop-color="${steelLight}"/>
      </linearGradient>
      <linearGradient id="p-steel-v" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${steelLight}"/><stop offset="1" stop-color="${steel}"/>
      </linearGradient>
      <linearGradient id="p-rim-a" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${silver}"/><stop offset="0.5" stop-color="${steelLight}"/><stop offset="1" stop-color="${steel}"/>
      </linearGradient>
      <linearGradient id="p-rim-b" x1="1" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${silver}"/><stop offset="0.5" stop-color="${steelLight}"/><stop offset="1" stop-color="${steel}"/>
      </linearGradient>
      <radialGradient id="p-glass" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="${svgA(ivory, 0.35)}"/><stop offset="0.55" stop-color="${svgA(void_, 0.9)}"/><stop offset="1" stop-color="${steel}"/>
      </radialGradient>
      <radialGradient id="p-glass-lit" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="${ivory}"/><stop offset="0.35" stop-color="${cyan}"/><stop offset="1" stop-color="${svgA(cyan, 0)}"/>
      </radialGradient>
      <radialGradient id="p-bloom" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="${svgA(ivory, 0.55)}"/><stop offset="1" stop-color="${svgA(ivory, 0)}"/>
      </radialGradient>
    </defs>

    <!-- dormant halo / lit bloom behind the lens glass -->
    <circle id="projector-bloom" cx="272" cy="140" r="40" fill="url(#p-bloom)" opacity="0"/>

    <!-- film strip threading reel A → body → lens, under the reels and body -->
    <path d="M 82 24 C 60 60, 60 90, 66 120 L 70 150 C 74 170, 90 168, 108 164 L 240 148 L 268 142"
      fill="none" stroke="#0A0F16" stroke-width="8" stroke-linecap="round"/>
    <path d="M 82 24 C 60 60, 60 90, 66 120 L 70 150 C 74 170, 90 168, 108 164 L 240 148 L 268 142"
      fill="none" stroke="${svgA(silver, 0.22)}" stroke-width="8" stroke-dasharray="2 7" stroke-linecap="round"/>

    <!-- body -->
    <rect x="58" y="128" width="180" height="86" rx="12" fill="url(#p-steel)" stroke="${svgA(silver, 0.35)}" stroke-width="1"/>
    <!-- gear housing -->
    <rect x="72" y="142" width="58" height="50" rx="8" fill="url(#p-steel-v)" stroke="${svgA(silver, 0.35)}" stroke-width="1"/>
    <g class="gear">
      <circle cx="101" cy="167" r="7" fill="${silver}"/>
      ${Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2;
        return `<circle cx="${(101 + Math.cos(a) * 19).toFixed(1)}" cy="${(167 + Math.sin(a) * 19).toFixed(1)}" r="3.6" fill="${svgA(silver, 0.5)}"/>`;
      }).join("")}
    </g>
    <!-- vents -->
    ${[0, 1, 2, 3]
      .map((i) => `<line x1="${150 + i * 12}" y1="148" x2="${150 + i * 12}" y2="194" stroke="${svgA(silver, 0.3)}" stroke-width="3"/>`)
      .join("")}
    <!-- feet -->
    <rect x="70" y="214" width="12" height="8" fill="${svgA(silver, 0.55)}"/>
    <rect x="214" y="214" width="12" height="8" fill="${svgA(silver, 0.55)}"/>

    <!-- lens barrel and glass (dark when dormant, lit core when ignited) -->
    <rect x="238" y="122" width="62" height="36" rx="8" fill="url(#p-steel)" stroke="${svgA(silver, 0.5)}" stroke-width="1"/>
    <line x1="252" y1="120" x2="252" y2="160" stroke="${svgA(silver, 0.35)}" stroke-width="2"/>
    <line x1="266" y1="120" x2="266" y2="160" stroke="${svgA(silver, 0.35)}" stroke-width="2"/>
    <circle id="projector-glass" cx="284" cy="140" r="12" fill="url(#p-glass)" stroke="${svgA(silver, 0.5)}" stroke-width="1.5"/>
    <circle id="projector-core" cx="284" cy="140" r="12" fill="url(#p-glass-lit)" opacity="0"/>

    <!-- reels over the strip ends; CSS spins them when lit -->
    ${reelGroup("reel-a", 82, 62, 44, "p-rim-a", steel, steelLight, silver, ivory)}
    ${reelGroup("reel-b", 196, 66, 38, "p-rim-b", steel, steelLight, silver, ivory)}
  </svg>`;
}
