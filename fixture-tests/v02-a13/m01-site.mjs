// Build a fixed route table. Never serve the project directory, credentials or run files.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
const read = path => readFileSync(new URL(path, import.meta.url));
const legacy = read("v74-worker.js"); // 543febc:sw.js
const current = read("../../sw.js");
const legacyPage = '<!doctype html><title>Legacy fixture</title><script>navigator.serviceWorker.register("/sw.js")</script>';
const firebase = `
export const configured=true, auth={}, db={}, provider={}, ALLOWED_EMAIL="local@example.invalid";
export const getRedirectResult=async()=>null, doc=()=>({});
export function onAuthStateChanged(_, next) {
  queueMicrotask(()=>next({uid:"local",email:ALLOWED_EMAIL}));
  return ()=>{};
}
export function onSnapshot(ref, options, next) {
  queueMicrotask(()=>next({metadata:{fromCache:true},exists:()=>false}));
  return ()=>{};
}
function blocked(){ throw Error("Offline fixture"); }
export const signInWithPopup=blocked,signInWithRedirect=blocked,signOut=blocked,
  deletionDocument=blocked,deletionsCollection=blocked,getDocsFromServer=blocked,
  nodeDocument=blocked,nodesCollection=blocked,runTransaction=blocked;`;
const routes = new Map([
  ["/js/firebase.js", firebase],
  ["/js/firebase-config.js", "export const hasFirebaseKey=true, saveFirebaseKey=()=>{};"],
  ["/adapter.mjs", read("adapter.mjs")],
  ["/m01-probe.mjs", read("m01-probe.mjs")],
  ["/rules.html", "<!doctype html><title>Rules probe</title>"]
]);
for (const worker of [legacy, current]) {
  for (const [, path] of worker.toString().matchAll(/^\s*"(\.\/[^"]+)",/gm)) {
    const key = path.slice(1);
    if (!routes.has(key)) routes.set(key, read("../.." + key));
  }
}
const types = { ".js":"text/javascript", ".mjs":"text/javascript", ".html":"text/html",
  ".css":"text/css", ".svg":"image/svg+xml", ".png":"image/png", ".webmanifest":"application/manifest+json" };
export const sdkNames = ["app", "auth", "firestore"].map(mod => "firebase-" + mod + ".js");
export const cdn = "https://www.gstatic.com/firebasejs/13.4.0/";
export function site(sdk, liveM02 = false) {
  let upgraded = false;
  const files = new Map(routes);
  if (liveM02) {
    files.set("/sync-policy.mjs",read("../sync-policy.mjs"));
    files.set("/js/firebase.js", 'export * from "/m02-firebase.mjs";');
    files.set("/cinema-probe.mjs",read("cinema-probe.mjs"));
    files.set("/js/cinema/merge-candidate.js",read("../../js/cinema/merge-candidate.js"));
    for (const name of ["m02-firebase.mjs", "m02-probe.mjs", "ownership-probe.mjs", "preview-probe.mjs"])
      files.set("/" + name, read(name));
  }
  for (const name of sdkNames) files.set("/sdk/" + name, sdk(name).replaceAll(cdn, "/sdk/"));
  function serve(path) {
    if (path === "/sw.js") return upgraded ? current : legacy;
    if (!upgraded && path === "/index.html") return legacyPage;
    if (!upgraded && path === "/js/app.js") return 'throw Error("Stale app loaded")';
    return files.get(path);
  }
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.headers.host !== "127.0.0.1:" + server.address()?.port)
      return res.writeHead(403).end();
    const spark = req.url === "/rules.html?spark";
    const path = spark ? "/rules.html" : req.url === "/" ? "/index.html" : req.url;
    const body = serve(path);
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, { "Cache-Control": "no-store",
      "Content-Type": types[extname(path)] || "application/octet-stream",
      "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' " +
        (spark ? "http://127.0.0.1:18081 http://127.0.0.1:19100" : "http://127.0.0.1:8080 http://127.0.0.1:9099")
    }).end(body);
  });
  return { server, serve, upgrade: () => { upgraded = true; } };
}
