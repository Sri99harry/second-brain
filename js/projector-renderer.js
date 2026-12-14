// The Cinema portal's projector: one rendered 35mm machine (assets/projector.png,
// blended onto the obsidian stage) with CSS layers on top — reel sheen, lens
// aura, the volumetric beam and its dust motes. Nothing here animates on its
// own: every moving part is CSS driven by `.is-lit`, so there is no canvas, no
// animation loop and nothing to tear down. `projectorSound` lives in js/audio.js.

// Reel and lens anchors, measured against the image box (640 × 840).
// A sheen ring must land exactly on the reel's outer rim or it reads as a halo
// floating off the machine.
export const PROJECTOR_ANCHORS = {
  reelA: { x: 26.5, y: 30, d: 39 },
  reelB: { x: 71.5, y: 24, d: 47 },
  lens: { x: 82, y: 57 },
};

const mote = (i) => {
  // Deterministic scatter: same motes every load, no Math.random in markup.
  const x = 6 + ((i * 37) % 78);
  const y = 18 + ((i * 53) % 64);
  const size = 1.5 + ((i * 7) % 5) * 0.6;
  const delay = ((i * 13) % 60) / 10;
  const drift = 5 + ((i * 11) % 9);
  return `<span class="portal-mote" style="--x:${x}%;--y:${y}%;--s:${size.toFixed(1)}px;--d:${delay.toFixed(1)}s;--drift:${drift}px"></span>`;
};

export function projectorFigure() {
  const { reelA, reelB } = PROJECTOR_ANCHORS;
  const sheen = (reel, name) =>
    `<span class="reel-sheen" data-reel="${name}" aria-hidden="true" style="--x:${reel.x}%;--y:${reel.y}%;--d:${reel.d}%"></span>`;
  return `<span class="portal-figure">
        <img class="projector-img" src="./assets/projector.png" alt="" width="640" height="840" decoding="async" fetchpriority="high">
        ${sheen(reelA, "a")}
        ${sheen(reelB, "b")}
        <span class="portal-aura" aria-hidden="true"></span>
      </span>`;
}

// The beam is a separate CSS cone so it can extend past the machine instead of
// being trapped inside the image box. It originates at the lens anchor.
export function beamFigure() {
  const motes = Array.from({ length: 18 }, (_, i) => mote(i)).join("");
  return `<span class="portal-beam" aria-hidden="true">
          <span class="portal-motes">${motes}</span>
        </span>`;
}
