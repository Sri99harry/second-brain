// Synthetic Web Locks implementation for Node fixtures only.
export function testLocks() {
  const states = new Map();
  function drain(state) {
    if (state.exclusive) return;
    while (state.queue.length) {
      const next = state.queue[0];
      if (next.mode === "exclusive" && state.shared) return;
      state.queue.shift();
      if (next.mode === "exclusive") state.exclusive = true;
      else state.shared++;
      Promise.resolve().then(() => next.callback({name:next.name, mode:next.mode}))
        .then(next.resolve, next.reject).finally(() => {
          if (next.mode === "exclusive") state.exclusive = false;
          else state.shared--;
          drain(state);
        });
      if (next.mode === "exclusive") return;
    }
  }
  return {request(name, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    const mode = options.mode ?? "exclusive";
    if (!states.has(name)) states.set(name, {shared:0, exclusive:false, queue:[]});
    const state = states.get(name);
    const busy = state.exclusive || state.queue.length || (mode === "exclusive" && state.shared);
    if (options.ifAvailable && busy) return Promise.resolve().then(() => callback(null));
    return new Promise((resolve, reject) => {
      state.queue.push({name, mode, callback, resolve, reject});
      drain(state);
    });
  }};
}
export function installTestLocks() {
  if (!globalThis.navigator) Object.defineProperty(globalThis, "navigator", {configurable:true, value:{}});
  Object.defineProperty(globalThis.navigator, "locks", {configurable:true, value:testLocks()});
}
