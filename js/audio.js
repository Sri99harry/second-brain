// Synthesised interface sound: no audio files, so nothing to download or miss.
// The context is created on the first gesture the browser accepts.

const MUTE_KEY = "sb:sound";

let ctx = null;
let master = null;

export function isMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === "off";
  } catch {
    return false;
  }
}

export function setMuted(muted) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? "off" : "on");
  } catch {
    /* private mode: the toggle still works for this page */
  }
}

export function toggleMute() {
  const next = !isMuted();
  setMuted(next);
  return next;
}

function ensure() {
  if (typeof window === "undefined") return null;
  if (isMuted()) return null;
  if (!ctx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
    } catch {
      ctx = null;
      return null;
    }
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function tone({ type = "sine", freq = 440, to = null, at = 0, dur = 0.2, peak = 0.08, filter = 0 }) {
  const audio = ensure();
  if (!audio) return;
  const start = audio.currentTime + at;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, start + dur);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.02, dur * 0.2));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  let tail = gain;
  if (filter) {
    const lp = audio.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(filter, start);
    lp.Q.value = 6;
    gain.connect(lp);
    tail = lp;
  }
  osc.connect(gain);
  tail.connect(master);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

// Soft glass chime: a triangle partial through a resonant low-pass, ~0.15 s.
export function hoverSound() {
  if (isMuted()) return;
  tone({ type: "triangle", freq: 1180, to: 1560, dur: 0.15, peak: 0.07, filter: 2600 });
  tone({ type: "sine", freq: 2360, dur: 0.1, peak: 0.018 });
}

// Warm tactile click: a low sine with an exponential drop, ~0.25 s.
export function clickSound() {
  if (isMuted()) return;
  tone({ type: "sine", freq: 132, to: 62, dur: 0.25, peak: 0.11 });
  tone({ type: "triangle", freq: 520, to: 240, dur: 0.08, peak: 0.03, filter: 1200 });
}

// Bloom: a low hum under a two-note chime, when the branches grow out.
export function bloomSound() {
  if (isMuted()) return;
  tone({ type: "sine", freq: 58, dur: 0.9, peak: 0.05 });
  tone({ type: "sine", freq: 440, to: 660, dur: 0.7, peak: 0.035, filter: 1600 });
  tone({ type: "triangle", freq: 880, to: 1320, dur: 0.6, peak: 0.02, at: 0.12 });
}

// Projector ignition: a two-part switch clack — the lever down, then the
// contact snap — over the gated whir of the motor coming up to speed in the
// same ~0.8 s the lens takes to bloom.
export function projectorSound() {
  if (isMuted()) return;
  tone({ type: "square", freq: 240, to: 120, dur: 0.035, peak: 0.1, filter: 1800 });
  tone({ type: "triangle", freq: 1500, to: 700, dur: 0.04, peak: 0.06, at: 0.045, filter: 4200 });
  tone({ type: "square", freq: 96, to: 88, dur: 0.05, peak: 0.05, at: 0.045, filter: 700 });
  tone({ type: "sawtooth", freq: 42, to: 68, dur: 0.8, peak: 0.05, filter: 320, at: 0.08 });
  tone({ type: "sine", freq: 96, to: 120, dur: 0.7, peak: 0.03, at: 0.08 });
}
