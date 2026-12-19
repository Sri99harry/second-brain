// DevTools for a single fresh profile. Do not attach to the user's browser.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function until(test, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    const value = await test();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw Error("Timeout");
}

export async function withChrome(run) {
  const paths = [process.env.CHROME_PATH];
  for (const key of ["ProgramFiles", "ProgramFiles(x86)"]) {
    if (process.env[key]) for (const name of ["Google/Chrome", "Chromium"])
      paths.push(join(process.env[key], name, "Application/chrome.exe"));
  }
  const chrome = paths.find(path => path && existsSync(path));
  if (!chrome) throw Error("Chrome unavailable");
  const profile = mkdtempSync(join(process.cwd(), "m01-"));
  const proc = spawn(chrome, ["--headless", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-quic", "--disable-sync",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore", windowsHide: true });
  let socket, id = 0, failed = false;
  proc.on("error", () => { failed = true; });
  const requests = new Map();
  function call(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const seq = ++id;
      const timer = setTimeout(() => {
        requests.delete(seq);
        reject(Error("DevTools timeout"));
      }, 20000);
      requests.set(seq, message => {
        clearTimeout(timer);
        if (message.error || message.result?.exceptionDetails) reject(Error("Browser check failed"));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({ method, params, sessionId, id: seq }));
    });
  }
  try {
    const endpoint = await until(() => {
      if (failed || proc.exitCode !== null) throw Error("Chrome exited");
      try {
        const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split(/\r?\n/);
        if (/^\d+$/.test(port) && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(path))
          return "ws://127.0.0.1:" + port + path;
      } catch { /* DevTools has not yet published its port */ }
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    socket.onmessage = ({data}) => {
      const message = JSON.parse(data);
      requests.get(message.id)?.(message);
      requests.delete(message.id);
    };
    async function open(url, offline = false) {
      const { targetId } = await call("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
      const send = (method, params) => call(method, params, sessionId);
      await send("Page.enable");
      // Keep a record of the mixed-shell warning even if a slower install
      // replaces the banner with the update offer before the next poll.
      await send("Page.addScriptToEvaluateOnNewDocument", { source: `
        new MutationObserver((_, observer) => {
          if (document.querySelector("body > button:not([id]):not([hidden])")
              ?.textContent.includes("different versions")) {
            window.mixedWarning = true;
            observer.disconnect();
          }
        }).observe(document, { childList: true, subtree: true });
      ` });
      const evaluate = async (fn, ...args) => {
        const expression = "(" + fn + ")(..." + JSON.stringify(args) + ")";
        const result = await send("Runtime.evaluate", { expression, awaitPromise: true,
          returnByValue: true, userGesture: true });
        return result.result.value;
      };
      const wait = (fn, ...args) => until(() => evaluate(fn, ...args).catch(() => false));
      async function navigate(dest) {
        const response = await send("Page.navigate", { url: dest });
        if (response.errorText) throw Error("Navigation failed");
        await wait(expected => location.href === expected && document.readyState === "complete", dest);
      }
      if (offline) {
        await send("Network.enable");
        await send("Network.emulateNetworkConditions", { offline: true, latency: 0,
          downloadThroughput: -1, uploadThroughput: -1 });
      }
      await navigate(url);
      const setOffline = async offline => {
        await send("Network.enable");
        await send("Network.emulateNetworkConditions", { offline, latency: 0,
          downloadThroughput: -1, uploadThroughput: -1 });
      };
      return { evaluate, wait, navigate, setOffline, close: () => call("Target.closeTarget", { targetId }) };
    }
    await run(open);
  } finally {
    if (socket?.readyState === WebSocket.OPEN) {
      await call("Browser.close").catch(() => {});
      socket.close();
    }
    if (proc.exitCode === null) proc.kill();
  }
}
