// Origin-wide protocol for cooperating Second Brain contexts.
export const STORAGE_LOCK = "second-brain-storage-v1";
export const GENERATION_KEY = "sb:v1:storage-generation-v1";

export function generation() {
  const raw = localStorage.getItem(GENERATION_KEY);
  if (raw === null) return 0;
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw Error("Uncertain storage generation");
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw Error("Uncertain storage generation");
  return value;
}

// Hold an exclusive lock for the entire writable store session. Never queue
// indefinitely behind a restore, and never fall back to unlocked writes.
let releasing = Promise.resolve();
export function writerReleased() { return releasing; }
export function acquireWriter() {
  return releasing.then(() => new Promise(resolve => {
    const locks = globalThis.navigator?.locks;
    if (!locks?.request) { resolve(null); return; }
    try {
      const request = Promise.resolve(locks.request(STORAGE_LOCK, {mode:"exclusive", ifAvailable:true}, async lock => {
        if (!lock) { resolve(null); return; }
        let epoch;
        try { epoch = generation(); } catch { resolve(null); return; }
        let active = true, release;
        const held = new Promise(done => { release = done; });
        resolve({
          generation: epoch,
          current() {
            if (!active) return false;
            try { return generation() === epoch; } catch { return false; }
          },
          release() { if (active) { active = false; releasing = request.catch(() => {}); release(); } }
        });
        await held;
      }));
      request.catch(() => resolve(null));
    } catch { resolve(null); }
  }));
}

// Reserved for a future reviewed restore coordinator. All writers must first
// close or release their leases. Lock acquisition alone says nothing about
// older clients. The host must independently verify their retirement.
export async function withExclusiveStorageAccess(verifyLegacyRetirement, task) {
  if (typeof verifyLegacyRetirement !== "function" || typeof task !== "function")
    throw Error("Legacy retirement evidence required");
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) throw Error("Storage coordination unavailable");
  return locks.request(STORAGE_LOCK, {mode:"exclusive", ifAvailable:true}, async lock => {
    if (!lock) throw Error("Storage writers still active");
    if (await verifyLegacyRetirement() !== true) throw Error("Legacy retirement unverified");
    const before = generation();
    let active = true, advanced = false;
    try {
      return await task({
        generation: before,
        advanceGeneration() {
          if (!active || advanced || generation() !== before || before === Number.MAX_SAFE_INTEGER)
            throw Error("Storage generation changed");
          const next = String(before + 1);
          localStorage.setItem(GENERATION_KEY, next);
          if (localStorage.getItem(GENERATION_KEY) !== next) throw Error("Unverified generation");
          advanced = true;
          return before + 1;
        }
      });
    } finally { active = false; }
  });
}
