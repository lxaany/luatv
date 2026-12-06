"use strict";
/* LuaTV — Guardado de los servidores propios (Ajustes → Servidores propios).

   - <userData>/sources.json: lista de servidores. Contraseñas y claves van cifradas con
     safeStorage (DPAPI en Windows, llavero del sistema en Linux). Si el sistema no ofrece
     cifrado, se usa AES-256-GCM con una clave local (<userData>/sources.key).
   - Las listas M3U subidas como archivo van aparte, en <userData>/sources/<id>.m3u.
   - Al renderer nunca vuelven las contraseñas ni las claves: solo "hasPass"/"hasToken".
   - Antes de guardar se prueba la conexión (service/sources.js → test); si falla, la UI
     puede pedir guardar igual (force).
   - Después de cada cambio se le pasa la lista completa al servicio (setServers). */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { safeStorage } = require("electron");

const TYPES = ["xtream", "m3u", "json"];
const MAX_SERVERS = 30;
const MAX_M3U = 64 * 1024 * 1024;

let dir = "", file = "", m3uDir = "", keyFile = "", log = function () {};
let list = [];

function localKey() {
  try {
    const k = fs.readFileSync(keyFile);
    if (k.length === 32) return k;
  } catch (_) {}
  const k = crypto.randomBytes(32);
  try { fs.writeFileSync(keyFile, k, { mode: 0o600 }); } catch (err) { log("sources-key", err); }
  return k;
}
function seal(text) {
  text = String(text || "");
  if (!text) return "";
  try {
    if (safeStorage.isEncryptionAvailable()) return "os:" + safeStorage.encryptString(text).toString("base64");
  } catch (_) {}
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", localKey(), iv);
  const enc = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return "lk:" + Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
}
function open(box) {
  box = String(box || "");
  if (!box) return "";
  try {
    if (box.indexOf("os:") === 0) return safeStorage.decryptString(Buffer.from(box.slice(3), "base64"));
    if (box.indexOf("lk:") === 0) {
      const raw = Buffer.from(box.slice(3), "base64");
      const d = crypto.createDecipheriv("aes-256-gcm", localKey(), raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
    }
  } catch (err) { log("sources-decrypt", err); }
  return "";
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    list = Array.isArray(j && j.servers) ? j.servers.filter(s => s && /^s[0-9a-f]{8}$/.test(s.id) && TYPES.indexOf(s.type) >= 0) : [];
  } catch (_) { list = []; }
}
function persist() {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, servers: list }, null, 1));
  fs.renameSync(tmp, file);
}
function m3uPath(id) { return path.join(m3uDir, id + ".m3u"); }
function readM3u(id) { try { return fs.readFileSync(m3uPath(id), "utf8"); } catch (_) { return ""; } }

/** Servidor completo (con secretos) para el servicio. */
function full(s) {
  return {
    id: s.id, type: s.type, name: s.name, url: s.url || "", user: s.user || "", insecure: !!s.insecure,
    pass: open(s.pass), token: open(s.token), content: s.type === "m3u" && s.file ? readM3u(s.id) : ""
  };
}
/** Lo que ve la UI (sin secretos). */
function pub(s) {
  return {
    id: s.id, type: s.type, name: s.name, url: s.url || "", user: s.user || "", insecure: !!s.insecure,
    hasPass: !!s.pass, hasToken: !!s.token, file: s.file || "", summary: s.summary || "", added: s.added || 0
  };
}
function sources() { return require("./service/sources"); }
function push() {
  try { sources().setServers(list.map(full)); } catch (err) { log("sources-push", err); }
}

function clean(v, max) { return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, "").trim().slice(0, max); }
function save(p) {
  p = p || {};
  const type = TYPES.indexOf(p.type) >= 0 ? p.type : "";
  if (!type) return Promise.resolve({ ok: false, error: "Elige el tipo de servidor." });
  const old = p.id ? list.find(s => s.id === p.id) : null;
  if (p.id && !old) return Promise.resolve({ ok: false, error: "Ese servidor ya no existe." });
  if (!old && list.length >= MAX_SERVERS) return Promise.resolve({ ok: false, error: "Llegaste al máximo de " + MAX_SERVERS + " servidores." });
  const id = old ? old.id : "s" + crypto.randomBytes(4).toString("hex");
  const url = clean(p.url, 2000);
  const content = type === "m3u" && typeof p.content === "string" ? p.content : "";
  if (content && content.length > MAX_M3U) return Promise.resolve({ ok: false, error: "El archivo es demasiado grande (máximo 64 MB)." });
  if (content && !/#EXTM3U|#EXTINF/i.test(content.slice(0, 4096))) return Promise.resolve({ ok: false, error: "El archivo no es una lista M3U." });
  const keepFile = type === "m3u" && !content && !url && old && old.file;
  if (!content && !keepFile && !/^https?:\/\/[^\s]+$/i.test(url)) return Promise.resolve({ ok: false, error: "La dirección debe empezar por http:// o https://" });
  const user = clean(p.user, 200);
  if (type === "xtream" && !user) return Promise.resolve({ ok: false, error: "Escribe el usuario." });
  // Contraseña / clave: vacío al editar = se conserva la anterior.
  const pass = type === "xtream" ? (p.pass ? String(p.pass).slice(0, 400) : (old && old.type === "xtream" ? open(old.pass) : "")) : "";
  if (type === "xtream" && !pass) return Promise.resolve({ ok: false, error: "Escribe la contraseña." });
  const token = type === "json" ? (p.clearToken ? "" : p.token ? String(p.token).slice(0, 2000) : (old && old.type === "json" ? open(old.token) : "")) : "";
  const fileName = content ? clean(p.fileName, 120) || "lista.m3u" : keepFile ? old.file : "";
  const draft = {
    id, type, name: clean(p.name, 60) || defaultName(type, url, fileName), url: content || keepFile ? "" : url,
    user: type === "xtream" ? user : "", insecure: !!p.insecure, pass, token,
    content: content || (keepFile ? readM3u(id) : "")
  };
  return new Promise(resolve => {
    let done = false;
    const finish = (err, res) => {
      if (done) return; done = true;
      if (err && !p.force) return resolve({ ok: false, error: err.message || String(err), canForce: true });
      try {
        if (content) { fs.mkdirSync(m3uDir, { recursive: true }); fs.writeFileSync(m3uPath(id), content); }
        else if (!keepFile && old && old.file) { try { fs.unlinkSync(m3uPath(id)); } catch (_) {} }
        const rec = {
          id, type, name: draft.name, url: draft.url, user: draft.user, insecure: draft.insecure,
          pass: pass ? seal(pass) : "", token: token ? seal(token) : "", file: fileName,
          summary: res && res.summary ? String(res.summary).slice(0, 200) : (old && old.summary) || "", added: old ? old.added : Date.now()
        };
        if (old) list[list.indexOf(old)] = rec; else list.push(rec);
        persist();
        push();
        resolve({ ok: true, server: pub(rec), summary: rec.summary, warning: err ? (err.message || String(err)) : "", list: list.map(pub) });
      } catch (e2) {
        log("sources-save", e2);
        resolve({ ok: false, error: "No se pudo guardar: " + (e2.message || e2) });
      }
    };
    const timer = setTimeout(() => finish(new Error("El servidor tardó demasiado en responder.")), 75000);
    try {
      sources().test(draft, (err, res) => { clearTimeout(timer); finish(err, res); });
    } catch (e) { clearTimeout(timer); finish(e); }
  });
}
function defaultName(type, url, fileName) {
  if (fileName) return fileName.replace(/\.(m3u8?|txt)$/i, "").slice(0, 60);
  try { return new URL(url).hostname.replace(/^www\./, "").slice(0, 60); } catch (_) {}
  return type === "xtream" ? "Xtream" : type === "json" ? "API" : "Lista M3U";
}
function remove(id) {
  const old = list.find(s => s.id === id);
  if (!old) return { ok: true, list: list.map(pub) };
  list.splice(list.indexOf(old), 1);
  try { fs.unlinkSync(m3uPath(id)); } catch (_) {}
  try { persist(); } catch (err) { log("sources-remove", err); }
  try { sources().forget(id); } catch (_) {}
  push();
  return { ok: true, list: list.map(pub) };
}
function move(id, delta) {
  const i = list.findIndex(s => s.id === id), j = i + (delta < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) return { ok: true, list: list.map(pub) };
  const t = list[i]; list[i] = list[j]; list[j] = t;
  try { persist(); } catch (err) { log("sources-move", err); }
  return { ok: true, list: list.map(pub) };
}

function install(opts) {
  dir = opts.userDataDir;
  log = opts.log || log;
  file = path.join(dir, "sources.json");
  m3uDir = path.join(dir, "sources");
  keyFile = path.join(dir, "sources.key");
  load();
  push();
  const ipc = opts.ipcMain, ok = opts.isMainSender;
  const guard = fn => (event, payload) => { if (!ok(event)) throw new Error("No autorizado"); return fn(payload); };
  ipc.handle("luatv:sources:list", guard(() => ({ ok: true, list: list.map(pub) })));
  ipc.handle("luatv:sources:save", guard(p => save(p)));
  ipc.handle("luatv:sources:remove", guard(p => remove(String(p && p.id || ""))));
  ipc.handle("luatv:sources:move", guard(p => move(String(p && p.id || ""), Number(p && p.delta) || 0)));
}

module.exports = { install };
