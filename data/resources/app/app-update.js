"use strict";
/* =========================================================================
   LuaTV — actualizaciones (proceso principal).

   - Cada release de GitHub (lxaany/luatv) trae, además de los zips completos,
     un paquete con solo resources/app (luatv-app-<versión>.tar.gz) y
     luatv-update.json: { payload: <JSON en base64>, sig: <firma Ed25519> }.
     La firma se verifica con la clave pública de abajo; sin firma válida no se
     descarga nada (un actualizador sin firma sería una puerta para ejecutar
     código en cada PC si alguien sube algo al repositorio).
   - La descarga se verifica (tamaño y SHA-256 del payload firmado) y se
     descomprime en resources/app.update (al lado de resources/app, misma
     unidad, para poder cambiarlas con un rename). Los binarios de ffmpeg no
     vienen en el paquete: se copian de la versión instalada.
   - El cambio de carpetas lo hace update-helper.js en un proceso aparte
     (Electron como Node) cuando LuaTV ya se cerró: al salir, al reiniciar desde
     la app o, si quedó pendiente, al abrir la app la próxima vez.
   - Si el paquete necesita otra versión de Electron (campo "electron"), no se
     puede actualizar desde la app: se avisa y se manda a GitHub.
   ========================================================================= */
const { app, session } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");

const REPO = "lxaany/luatv";
// LUATV_UPDATE_BASE (solo para pruebas): servidor con luatv-update.json y el paquete. La firma
// se exige igual, así que no permite instalar nada que no esté firmado con la clave de LuaTV.
const TEST_BASE = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.LUATV_UPDATE_BASE || "") ? process.env.LUATV_UPDATE_BASE : "";
const MANIFEST_URL = TEST_BASE ? TEST_BASE + "/luatv-update.json" : "https://github.com/" + REPO + "/releases/latest/download/luatv-update.json";
const RELEASES_URL = "https://github.com/" + REPO + "/releases";
const PUBLIC_KEY = [
  "-----BEGIN PUBLIC KEY-----",
  "MCowBQYDK2VwAyEAf6G0o94nb1Hsr2gBhCoIxCV9VJfjYi5/DThKxf88dBA=",
  "-----END PUBLIC KEY-----"
].join("\n");
const MAX_PACKAGE = 400 * 1024 * 1024;
const MARKER = ".luatv-update.json";
// Archivos que dependen del sistema: no vienen en el paquete y se conservan.
const KEEP = [
  "node_modules/ffmpeg-static/ffmpeg.exe",
  "node_modules/ffmpeg-static/ffmpeg",
  "node_modules/ffmpeg-static/ffmpeg.LICENSE"
];

const APP_DIR = __dirname;
const NEW_DIR = APP_DIR + ".update";
const OLD_DIR = APP_DIR + ".old";
const TMP_DIR = APP_DIR + ".update-tmp";

let log = function () {};
let state = { state: "idle", percent: 0, version: "", error: "" };
let lastInfo = null;
let busy = null;
let applying = false;

function setLogger(fn) { if (typeof fn === "function") log = fn; }

function currentVersion() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8").replace(/^﻿/, ""));
    return String(p.luatvVersion || "0.0.0");
  } catch (_) { return "0.0.0"; }
}
function cmpVer(a, b) {
  const x = String(a || "").split(".").map(n => parseInt(n, 10) || 0);
  const y = String(b || "").split(".").map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  }
  return 0;
}
function validVersion(v) { return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(v || "")); }

function net() { return session.fromPartition("luatv-update", { cache: false }); }
async function fetchLimited(url, max) {
  const res = await net().fetch(url, { cache: "no-store", redirect: "follow", bypassCustomProtocolHandlers: true });
  if (res.status === 404) { const e = new Error("sin datos de actualización"); e.notFound = true; throw e; }
  if (!res.ok) throw new Error("HTTP " + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error("respuesta demasiado grande");
  return buf;
}

/** Verifica la firma y devuelve el payload, o lanza un error. */
function openManifest(buf) {
  let outer;
  try { outer = JSON.parse(buf.toString("utf8")); } catch (_) { throw new Error("datos de actualización ilegibles"); }
  const payload = Buffer.from(String(outer && outer.payload || ""), "base64");
  const sig = Buffer.from(String(outer && outer.sig || ""), "base64");
  if (!payload.length || sig.length !== 64) throw new Error("datos de actualización sin firma");
  let ok = false;
  try { ok = crypto.verify(null, payload, crypto.createPublicKey(PUBLIC_KEY), sig); } catch (_) { ok = false; }
  if (!ok) throw new Error("la firma de la actualización no es válida");
  const m = JSON.parse(payload.toString("utf8"));
  if (!m || m.app !== "luatv" || !validVersion(m.version)) throw new Error("datos de actualización incompletos");
  const pk = m.package || {};
  if (!/^[\w.\-]+\.tar\.gz$/.test(String(pk.name || "")) || !(pk.size > 0) || !/^[a-f0-9]{64}$/.test(String(pk.sha256 || "")))
    throw new Error("datos del paquete incompletos");
  return m;
}

function canWriteResources() {
  const probe = path.join(path.dirname(APP_DIR), ".luatv-write-test-" + process.pid);
  try { fs.mkdirSync(probe); fs.rmdirSync(probe); return true; } catch (_) { return false; }
}

/** Versión ya descargada y lista para aplicarse al reiniciar, o "". */
function pendingVersion() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(NEW_DIR, MARKER), "utf8"));
    if (!validVersion(m.version) || cmpVer(m.version, currentVersion()) <= 0) return "";
    if (!fs.existsSync(path.join(NEW_DIR, "package.json")) || !fs.existsSync(path.join(NEW_DIR, "main.js"))) return "";
    return m.version;
  } catch (_) { return ""; }
}

function publicInfo(m) {
  const cur = currentVersion();
  const sameRuntime = !m.electron || m.electron === process.versions.electron;
  return {
    currentVersion: cur,
    latestVersion: m.version,
    updateAvailable: cmpVer(m.version, cur) > 0,
    notes: String(m.notes || "").slice(0, 8000),
    date: String(m.date || ""),
    pageUrl: RELEASES_URL + "/tag/v" + m.version,
    canAuto: sameRuntime && canWriteResources(),
    autoBlockedReason: !sameRuntime ? "runtime" : (canWriteResources() ? "" : "permisos"),
    pending: pendingVersion()
  };
}

async function check() {
  const cur = currentVersion();
  try {
    const m = openManifest(await fetchLimited(MANIFEST_URL, 256 * 1024));
    lastInfo = m;
    return Object.assign({ ok: true }, publicInfo(m));
  } catch (e) {
    if (!e.notFound) log("actualización: " + (e && e.message || e));
    return { ok: false, notFound: !!e.notFound, error: e && e.message || String(e), currentVersion: cur, pending: pendingVersion(), pageUrl: RELEASES_URL + "/latest" };
  }
}

/* ---------- tar.gz (ustar) ---------- */
function safeRel(name) {
  const n = String(name).replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!n || n.startsWith("/") || /^[a-zA-Z]:/.test(n) || n.split("/").some(p => p === "..")) return null;
  return n;
}
function extractTarGz(buf, dest) {
  const tar = zlib.gunzipSync(buf, { maxOutputLength: 1024 * 1024 * 1024 });
  let off = 0, files = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (a, l) => h.subarray(a, a + l).toString("utf8").replace(/\0[\s\S]*$/, "");
    const size = parseInt(str(124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(345, 155);
    const full = (prefix ? prefix + "/" : "") + str(0, 100);
    const sum = parseInt(str(148, 8).trim(), 8);
    let calc = 0;
    for (let i = 0; i < 512; i++) calc += (i >= 148 && i < 156) ? 32 : h[i];
    if (sum !== calc) throw new Error("paquete dañado (cabecera)");
    off += 512;
    const rel = safeRel(full);
    if (!rel) throw new Error("ruta no permitida en el paquete: " + full);
    const target = path.join(dest, rel);
    if (type === "5") fs.mkdirSync(target, { recursive: true });
    else if (type === "0" || type === "\0" || type === "7") {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, tar.subarray(off, off + size));
      const mode = parseInt(str(100, 8).trim() || "644", 8);
      if (process.platform !== "win32" && (mode & 0o111)) { try { fs.chmodSync(target, 0o755); } catch (_) {} }
      files++;
    } else throw new Error("tipo de entrada no soportado en el paquete");
    off += Math.ceil(size / 512) * 512;
  }
  return files;
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 3 }); } catch (_) {} }

/** Descarga, verifica y deja lista la versión nueva. Una sola a la vez. */
function download() {
  if (busy) return busy;
  busy = (async () => {
    try {
      if (!lastInfo) { const c = await check(); if (!c.ok) throw new Error(c.error || "no se pudo consultar"); }
      const m = lastInfo, info = publicInfo(m);
      if (!info.updateAvailable) { state = { state: "idle", percent: 0, version: "", error: "" }; return state; }
      if (info.pending === m.version) { state = { state: "ready", percent: 100, version: m.version, error: "" }; return state; }
      if (!info.canAuto) throw new Error(info.autoBlockedReason === "runtime"
        ? "esta versión cambia el motor de la app: descárgala desde GitHub"
        : "no hay permiso para escribir en la carpeta de LuaTV");
      state = { state: "downloading", percent: 0, version: m.version, error: "" };
      const url = TEST_BASE ? TEST_BASE + "/" + m.package.name : m.package.url && /^https:\/\/github\.com\/lxaany\/luatv\/releases\/download\//.test(m.package.url)
        ? m.package.url
        : "https://github.com/" + REPO + "/releases/download/v" + m.version + "/" + m.package.name;
      const res = await net().fetch(url, { cache: "no-store", redirect: "follow", bypassCustomProtocolHandlers: true });
      if (!res.ok) throw new Error("descarga: HTTP " + res.status);
      const total = m.package.size;
      if (total > MAX_PACKAGE) throw new Error("paquete demasiado grande");
      const reader = res.body.getReader(), parts = [], hash = crypto.createHash("sha256");
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (got > total) throw new Error("el paquete no coincide (tamaño)");
        const b = Buffer.from(value);
        parts.push(b); hash.update(b);
        state.percent = Math.min(90, Math.round((got / total) * 90));
      }
      if (got !== total || hash.digest("hex") !== m.package.sha256) throw new Error("el paquete no coincide con la firma");
      state = { state: "installing", percent: 92, version: m.version, error: "" };
      rmrf(TMP_DIR);
      fs.mkdirSync(TMP_DIR, { recursive: true });
      const n = extractTarGz(Buffer.concat(parts), TMP_DIR);
      if (!n || !fs.existsSync(path.join(TMP_DIR, "main.js")) || !fs.existsSync(path.join(TMP_DIR, "package.json")))
        throw new Error("paquete incompleto");
      for (const rel of KEEP) {
        const from = path.join(APP_DIR, rel), to = path.join(TMP_DIR, rel);
        if (fs.existsSync(from) && !fs.existsSync(to)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(from, to);
          if (process.platform !== "win32") { try { fs.chmodSync(to, fs.statSync(from).mode); } catch (_) {} }
        }
      }
      fs.writeFileSync(path.join(TMP_DIR, MARKER), JSON.stringify({ version: m.version, from: currentVersion(), at: Date.now() }));
      rmrf(NEW_DIR);
      fs.renameSync(TMP_DIR, NEW_DIR);
      log("actualización " + m.version + " lista (" + n + " archivos); se aplica al reiniciar");
      state = { state: "ready", percent: 100, version: m.version, error: "" };
      return state;
    } catch (e) {
      rmrf(TMP_DIR);
      log("actualización: " + (e && e.message || e));
      state = { state: "error", percent: 0, version: state.version, error: e && e.message || String(e) };
      return state;
    } finally { busy = null; }
  })();
  return busy;
}

function status() {
  const p = pendingVersion();
  if (p && state.state !== "downloading" && state.state !== "installing") return { state: "ready", percent: 100, version: p, error: "" };
  return Object.assign({}, state);
}

/**
 * Lanza update-helper.js (copiado a la carpeta de datos, fuera de la carpeta que se
 * reemplaza) para cambiar app.update → app cuando este proceso termine.
 * relaunch: abrir LuaTV de nuevo al terminar.
 */
function applyPending(relaunch, atStartup) {
  if (applying) return true;
  const ver = pendingVersion();
  if (!ver) return false;
  try {
    const dir = path.join(app.getPath("userData"), "updates");
    fs.mkdirSync(dir, { recursive: true });
    // Al abrir la app se intenta como mucho 2 veces por versión: si el cambio de carpetas
    // falla siempre, la app no puede quedar cerrándose y abriéndose sin fin.
    if (atStartup) {
      const tries = path.join(dir, "attempts.json");
      let t = {};
      try { t = JSON.parse(fs.readFileSync(tries, "utf8")); } catch (_) {}
      const n = t.version === ver ? (t.count || 0) : 0;
      if (n >= 2) { log("la actualización " + ver + " no se pudo aplicar al iniciar; se reintenta al cerrar"); return false; }
      fs.writeFileSync(tries, JSON.stringify({ version: ver, count: n + 1, at: Date.now() }));
    }
    const helper = path.join(dir, "update-helper.js");
    fs.copyFileSync(path.join(APP_DIR, "update-helper.js"), helper);
    const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: "1" });
    const job = {
      pid: process.pid,
      appDir: APP_DIR, newDir: NEW_DIR, oldDir: OLD_DIR,
      version: ver,
      log: path.join(dir, "update.log"),
      relaunch: relaunch ? { exe: process.execPath, args: process.argv.slice(1).filter(a => !/^--luatv-/.test(a)), cwd: process.cwd() } : null
    };
    const child = spawn(process.execPath, [helper, Buffer.from(JSON.stringify(job)).toString("base64")], {
      cwd: dir, env, detached: true, stdio: "ignore", windowsHide: true
    });
    child.unref();
    applying = true;
    log("aplicando la actualización " + ver + (relaunch ? " y reiniciando" : " al cerrar"));
    return true;
  } catch (e) {
    log("no se pudo aplicar la actualización: " + (e && e.message || e));
    return false;
  }
}

/** Borra la copia de la versión anterior que deja el cambio (después de arrancar bien). */
function cleanupOld() {
  if (!fs.existsSync(OLD_DIR)) return;
  fs.rm(OLD_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }, err => {
    if (err) log("no se pudo borrar la versión anterior: " + err.message);
  });
}

module.exports = {
  setLogger, currentVersion, check, download, status, pendingVersion, applyPending, cleanupOld,
  isApplying: () => applying, releasesUrl: RELEASES_URL,
  // para las pruebas
  _openManifest: openManifest, _extractTarGz: extractTarGz, _cmpVer: cmpVer
};
