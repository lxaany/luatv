"use strict";
/* =========================================================================
   Caché local de imágenes (portadas, fondos, logos de canales).

   Las imágenes del catálogo llegan a resolución completa (pósters de ~1000x1500,
   fondos de hasta 4K / 2-3 MB) aunque se muestran mucho más chicas. Decodificar
   decenas de esas imágenes es lo que hacía lenta la interfaz.

   Este módulo:
   - redirige cada imagen remota a luaimg://cache/?u=<url original>;
   - la descarga una sola vez, la achica al tamaño útil (pósters a 520 px de alto,
     fondos a 1600 px de ancho) y la guarda en <userData>/image-cache;
   - las siguientes veces la sirve directo desde el disco.
   Si algo falla, la imagen se carga desde su URL original como antes.
   ========================================================================= */
const { protocol, session, nativeImage } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SCHEME = "luaimg";
const MAX_PORTRAIT_HEIGHT = 520;
const CACHE_VERSION = "3"; // cambiarlo regenera las imágenes guardadas con otros tamaños
const MAX_LANDSCAPE_WIDTH = 1600;
const JPEG_QUALITY = 84;
const MAX_CACHE_BYTES = 600 * 1024 * 1024;
const MAX_PARALLEL = 8;
const FETCH_TIMEOUT_MS = 20000;

const MIME = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", avif: "image/avif", bin: "application/octet-stream" };

let cacheDir = "";
let fetchSession = null;
const inflight = new Map();   // url -> Promise<{file, ext}>
const failed = new Set();     // URLs que no se pudieron cachear: van directo al origen
let active = 0;
const queue = [];

/** Debe llamarse antes de que la app esté lista. */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }]);
}

function keyFor(url) { return crypto.createHash("sha1").update(CACHE_VERSION + "|" + url).digest("hex"); }

function findCached(key) {
  for (const ext of Object.keys(MIME)) {
    const file = path.join(cacheDir, key.slice(0, 2), key + "." + ext);
    if (fs.existsSync(file)) return { file, ext };
  }
  return null;
}

function sniff(buf, contentType) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.length > 6 && buf.toString("ascii", 0, 3) === "GIF") return "gif";
  if (buf.length > 12 && buf.toString("ascii", 4, 12).indexOf("ftypavi") === 0) return "avif";
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("svg")) return "svg";
  return "bin";
}

/** Achica JPEG/PNG grandes. Los demás formatos se guardan tal cual. */
function shrink(buf, ext) {
  if (ext !== "jpg" && ext !== "png") return { buf, ext };
  try {
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return { buf, ext };
    const { width, height } = img.getSize();
    let opts = null;
    if (height >= width && height > MAX_PORTRAIT_HEIGHT) opts = { height: MAX_PORTRAIT_HEIGHT, quality: "best" };
    else if (width > height && width > MAX_LANDSCAPE_WIDTH) opts = { width: MAX_LANDSCAPE_WIDTH, quality: "best" };
    if (!opts) {
      // Tamaño ya razonable: solo se recomprime un JPEG muy pesado para sus píxeles.
      if (ext === "jpg" && buf.length > width * height * 0.6) {
        const out = img.toJPEG(JPEG_QUALITY);
        if (out && out.length && out.length < buf.length) return { buf: out, ext };
      }
      return { buf, ext };
    }
    const small = img.resize(opts);
    // PNG conserva la transparencia (logos de canales); JPEG se recomprime.
    const out = ext === "png" ? small.toPNG() : small.toJPEG(JPEG_QUALITY);
    if (!out || !out.length || out.length >= buf.length) return { buf, ext };
    return { buf: out, ext };
  } catch (_) {
    return { buf, ext };
  }
}

function runLimited(task) {
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    active++;
    job.task().then(job.resolve, job.reject).finally(() => { active--; pump(); });
  }
}

async function download(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchSession.fetch(url, { signal: ctrl.signal, headers: { Accept: "image/avif,image/webp,image/*,*/*;q=0.8" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error("imagen vacía");
    return { buf, contentType: res.headers.get("content-type") };
  } finally {
    clearTimeout(timer);
  }
}

function getCached(url) {
  const key = keyFor(url);
  const hit = findCached(key);
  if (hit) {
    try { const now = new Date(); fs.utimesSync(hit.file, now, now); } catch (_) {}
    return Promise.resolve(hit);
  }
  if (inflight.has(url)) return inflight.get(url);
  const p = runLimited(async () => {
    const { buf, contentType } = await download(url);
    const first = sniff(buf, contentType);
    const result = shrink(buf, first);
    const dir = path.join(cacheDir, key.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, key + "." + result.ext);
    const tmp = file + ".tmp" + process.pid;
    fs.writeFileSync(tmp, result.buf);
    fs.renameSync(tmp, file);
    return { file, ext: result.ext };
  }).finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

/** Borra las imágenes menos usadas si la caché supera el límite. */
function pruneCache() {
  try {
    const files = [];
    let total = 0;
    for (const sub of fs.readdirSync(cacheDir)) {
      const dir = path.join(cacheDir, sub);
      let st;
      try { st = fs.statSync(dir); } catch (_) { continue; }
      if (!st.isDirectory()) continue;
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        try {
          const s = fs.statSync(file);
          if (name.includes(".tmp")) { fs.unlinkSync(file); continue; }
          files.push({ file, size: s.size, t: s.mtimeMs });
          total += s.size;
        } catch (_) {}
      }
    }
    if (total <= MAX_CACHE_BYTES) return;
    files.sort((a, b) => a.t - b.t);
    for (const f of files) {
      if (total <= MAX_CACHE_BYTES * 0.8) break;
      try { fs.unlinkSync(f.file); total -= f.size; } catch (_) {}
    }
  } catch (_) {}
}

function isRemoteImage(details) {
  if (details.resourceType !== "image") return false;
  const url = details.url;
  if (!/^https?:\/\//i.test(url)) return false;
  if (failed.has(url)) return false;
  try {
    const host = new URL(url).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return false;
  } catch (_) { return false; }
  return true;
}

/** Instala el protocolo y la redirección. Llamar con la app lista. */
function install(userDataDir) {
  cacheDir = path.join(userDataDir, "image-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  // Sesión aparte para descargar: así sus pedidos no pasan por la redirección de abajo.
  fetchSession = session.fromPartition("luatv-image-fetch", { cache: false });
  setTimeout(pruneCache, 15000);

  protocol.handle(SCHEME, async request => {
    let original = "";
    try { original = new URL(request.url).searchParams.get("u") || ""; } catch (_) {}
    if (!/^https?:\/\//i.test(original)) return new Response("", { status: 400 });
    try {
      const { file, ext } = await getCached(original);
      const data = await fs.promises.readFile(file);
      return new Response(data, {
        status: 200,
        headers: {
          "Content-Type": MIME[ext] || MIME.bin,
          "Cache-Control": "public, max-age=31536000, immutable",
          "Access-Control-Allow-Origin": "*"
        }
      });
    } catch (_) {
      // No se pudo cachear: la próxima vez va directo al origen.
      failed.add(original);
      return Response.redirect(original, 302);
    }
  });

  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    if (!isRemoteImage(details)) return callback({});
    callback({ redirectURL: SCHEME + "://cache/?u=" + encodeURIComponent(details.url) });
  });
}

/** Cantidad de archivos y bytes que ocupa la caché. */
function cacheStats() {
  let files = 0, bytes = 0;
  try {
    for (const sub of fs.readdirSync(cacheDir)) {
      const dir = path.join(cacheDir, sub);
      let names;
      try { names = fs.readdirSync(dir); } catch (_) { continue; }
      for (const name of names) {
        try { bytes += fs.statSync(path.join(dir, name)).size; files++; } catch (_) {}
      }
    }
  } catch (_) {}
  return { files, bytes, limit: MAX_CACHE_BYTES };
}

/** Vacía la caché de imágenes. */
function clearCache() {
  try { fs.rmSync(cacheDir, { recursive: true, force: true }); fs.mkdirSync(cacheDir, { recursive: true }); return true; } catch (_) { return false; }
}

module.exports = { registerScheme, install, clearCache, cacheStats, SCHEME };
