// Loopback-only preview. Serve the installed app shell, never the repository.
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {extname} from "node:path";
import {pathToFileURL} from "node:url";
import {site} from "../v02-a13/m01-site.mjs";
import {CINEMA_ENTRANCE_CATEGORIES} from "../../js/cinema-entrance.js";

const read = name => readFileSync(new URL(name, import.meta.url));
const types = {".html":"text/html", ".js":"text/javascript", ".mjs":"text/javascript",
  ".css":"text/css", ".png":"image/png", ".svg":"image/svg+xml", ".glb":"model/gltf-binary"};

export async function preview(port = 48752) {
  // Reuse the M01 synthetic identity and cache-only policy. No SDK or emulator.
  const shell = site(() => "");
  shell.upgrade();
  const files = new Map();
  for (const [,path] of shell.serve("/sw.js").toString().matchAll(/^\s*"\.([^"]+)",/gm)) {
    if (path === "/manifest.webmanifest" || path === "/js/upgrade-coordinator.js") continue;
    files.set(path, shell.serve(path));
  }
  for (const {image} of CINEMA_ENTRANCE_CATEGORIES) files.set("/"+image,read("../../"+image));
  files.set("/js/seed.js",read("synthetic.mjs"));
  files.set("/preview.mjs",read("preview.mjs"));
  files.set("/provider.mjs",read("provider.mjs").toString().replace("./synthetic.mjs","/js/seed.js"));
  const media = files.get("/js/media.js").toString();
  const start = media.indexOf("export function hasTmdbKey()");
  const end = media.indexOf("export function youtubeKey()");
  if (start < 0 || end <= start) throw Error("TMDB fixture boundary changed");
  files.set("/js/media.js",media.slice(0,start) +
    'import {sampleTmdb as tmdbGet} from "/provider.mjs";\nexport function hasTmdbKey(){return true;}\n' +
    media.slice(end));
  const html = files.get("/index.html").toString()
    .replace(/<link\b[^>]*(?:https:\/\/|rel="manifest")[^>]*>/g,"")
    // The production SDK load timeout does not apply to the synthetic gate.
    .replace(/<script>\s*\/\/ If the Firebase modules[^]*?<\/script>/,"")
    .replace("js/upgrade-coordinator.js","preview.mjs")
    .replace("Second Brain</span>","Second Brain · Local demo</span>");
  if (!html.includes('src="preview.mjs"') || html.includes("https://") || html.includes("<script>"))
    throw Error("Preview shell changed");
  files.set("/",html);
  files.set("/index.html",html);
  const server = createServer((req,res)=>{
    if (req.method !== "GET" || req.headers.host !== "127.0.0.1:"+server.address()?.port ||
        req.headers["sec-fetch-site"] === "cross-site") return res.writeHead(403).end();
    const body = files.get(req.url);
    if (!body) return res.writeHead(404).end();
    res.writeHead(200,{"Cache-Control":"no-store","Content-Type":(types[extname(req.url)] || "text/html")+"; charset=utf-8",
      "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}).end(body);
  });
  await new Promise((resolve,reject)=>server.once("error",reject).listen(port,"127.0.0.1",resolve));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] ?? 48752);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid preview port");
  await preview(port);
  console.log("Second Brain · synthetic local preview   http://127.0.0.1:" + port + "/#/home");
}
