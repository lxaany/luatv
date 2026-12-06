"use strict";
/* LuaTV — Servidores propios y TV Mundial.

   Fuentes que agrega cada persona (Ajustes → Servidores propios):
   - Xtream Codes (URL + usuario + contraseña): canales, películas y series.
   - Lista M3U (enlace o archivo): canales; los enlaces a archivos de video pasan a
     Películas y los "Serie S01E02" se agrupan en Series.
   - API / JSON (enlace + clave opcional): catálogo en JSON (películas, series, canales).
   Y TV Mundial: canales abiertos de las listas públicas IPTV-Org y Free-TV por país.

   Integración con la app (sin tocar la lógica de app.js):
   - Películas y series usan ids "luasrc:<servidor>:<tipo>:<ref>". Este módulo atiende
     magis.detail / magis.resolve para esos ids, así el detalle, las temporadas, el
     reproductor, "Seguir viendo" y el siguiente episodio son los de siempre.
   - Los canales llevan streamUrl "luasrc:…": se atiende resolveLive (envolviendo su
     manejador) y la señal pasa por el proxy local con sus cabeceras (User-Agent/Referer).
   - Las contraseñas y claves las guarda cifradas main.js (safeStorage) y las pasa con
     setServers(); acá solo viven en memoria.
   - Verificación TLS activada; cada servidor puede aceptar un certificado no válido
     ("insecure"), solo para ese servidor.
   - Carátulas de respaldo (posterFallback): TVMaze, Jikan (anime) e iTunes, para tarjetas
     sin imagen. */
const http = require("http");
const https = require("https");
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = process.env.XUPER_USERDATA_DIR || require("os").tmpdir();
const CACHE_DIR = path.join(DATA_DIR, "sources-cache");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const ADULT_RE = /(^|[^a-z])(xxx|adult[oa]?s?|porno?|sex|erotic[oa]?|onlyfans|hentai|18\+|\+18)([^a-z]|$)/i;
const VOD_EXT = /\.(mp4|mkv|avi|mov|m4v|webm|wmv|flv|mpg|mpeg)(?:[?#]|$)/i;
const EP_RE = /^(.*?)[\s._\-–|:]*\bS(\d{1,2})\s*[\s._-]?\s*E(\d{1,3})\b/i;

let servers = {};          // id → {id, type, name, url, user, pass, token, insecure, content}
let deps = {};             // magis, proxy
const mem = {};            // caché en memoria: clave → {at, data}
const xtInfo = {};         // id de servidor Xtream → {formats, at}
const vodMeta = {};        // id luasrc de película → {codec, duration}

/* ---------------------------------------------------------------------
   Utilidades
   --------------------------------------------------------------------- */
function hash(s) { return crypto.createHash("sha1").update(String(s)).digest("hex").slice(0, 16); }
function clean(s, max) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, max || 200); }
function httpUrl(u) { u = String(u || "").trim(); return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : ""; }
function tlsStrict(insecure) { return !insecure && process.env.XUPER_INSECURE_TLS !== "1"; }
function isAdult(t) { return ADULT_RE.test(String(t || "")); }

function friendly(err) {
  const code = err && (err.code || "");
  const msg = String(err && err.message || err || "");
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|altnames|certificate/i.test(code + " " + msg))
    return new Error("El servidor usa un certificado no válido. Si confías en él, activa «Aceptar certificado no válido».");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new Error("No se encontró el servidor (revisa la dirección).");
  if (code === "ECONNREFUSED") return new Error("El servidor rechazó la conexión (revisa la dirección y el puerto).");
  if (code === "ECONNRESET" || code === "EPIPE") return new Error("El servidor cortó la conexión.");
  if (/tiempo de espera/i.test(msg) || code === "ETIMEDOUT") return new Error("El servidor tardó demasiado en responder.");
  return err instanceof Error ? err : new Error(msg || "Error de red");
}

/** GET con redirecciones, gzip/deflate/br, tope de tamaño y tiempo. */
function fetchBuf(target, opts, done, hops) {
  opts = opts || {}; hops = hops || 0;
  let u;
  try { u = new URL(target); } catch (_) { return done(new Error("Dirección no válida")); }
  if (!/^https?:$/.test(u.protocol)) return done(new Error("Dirección no válida"));
  const mod = u.protocol === "https:" ? https : http;
  const headers = Object.assign({ "User-Agent": UA, Accept: "*/*", "Accept-Encoding": "gzip, deflate, br" }, opts.headers || {});
  let finished = false;
  function finish(err, buf, res) { if (finished) return; finished = true; done(err, buf, res); }
  let req;
  try {
    req = mod.request(u, { method: "GET", headers, rejectUnauthorized: tlsStrict(opts.insecure) }, function (res) {
      const sc = res.statusCode || 0;
      if (sc >= 300 && sc < 400 && res.headers.location && hops < 5) {
        res.resume(); finished = true;
        let next;
        try { next = new URL(res.headers.location, target).href; } catch (_) { return done(new Error("Redirección no válida")); }
        return fetchBuf(next, opts, done, hops + 1);
      }
      if (sc < 200 || sc >= 300) {
        res.resume();
        const e = new Error(sc === 401 || sc === 403 ? "Acceso denegado (HTTP " + sc + "): revisa usuario, contraseña o clave." :
          sc === 404 ? "No se encontró la dirección (HTTP 404)." : "El servidor respondió HTTP " + sc + ".");
        e.status = sc;
        return finish(e);
      }
      const enc = String(res.headers["content-encoding"] || "").toLowerCase();
      let stream = res;
      if (enc === "gzip" || enc === "x-gzip") stream = res.pipe(zlib.createGunzip());
      else if (enc === "deflate") stream = res.pipe(zlib.createInflate());
      else if (enc === "br") stream = res.pipe(zlib.createBrotliDecompress());
      const parts = []; let size = 0; const max = opts.max || 96 * 1024 * 1024;
      stream.on("data", function (c) {
        size += c.length;
        if (size > max) { try { req.destroy(); } catch (_) {} return finish(new Error("La respuesta es demasiado grande.")); }
        parts.push(c);
      });
      stream.on("end", function () { finish(null, Buffer.concat(parts), res); });
      stream.on("error", function (e) { finish(friendly(e)); });
    });
  } catch (e) { return done(friendly(e)); }
  req.setTimeout(opts.timeout || 25000, function () { req.destroy(new Error("tiempo de espera agotado")); });
  req.on("error", function (e) { finish(friendly(e)); });
  req.end();
}
function fetchText(url, opts, done) {
  fetchBuf(url, opts, function (err, buf) {
    if (err) return done(err);
    let t = buf.toString("utf8");
    if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    done(null, t);
  });
}
function fetchJson(url, opts, done) {
  fetchText(url, opts, function (err, t) {
    if (err) return done(err);
    try { done(null, JSON.parse(t)); }
    catch (_) { done(new Error(/^\s*</.test(t) ? "El servidor devolvió una página web en lugar de datos." : "La respuesta no es JSON válido.")); }
  });
}

// Caché en disco (JSON) para usar la última lista si el servidor no responde.
function diskPath(key) { return path.join(CACHE_DIR, hash(key) + ".json"); }
function readDisk(key, maxAge) {
  try {
    const p = diskPath(key), st = fs.statSync(p);
    if (maxAge && Date.now() - st.mtimeMs > maxAge) return null;
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) { return null; }
}
function writeDisk(key, data) {
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_) {}
  fs.writeFile(diskPath(key), JSON.stringify(data), function () {});
}
function dropDisk(key) { try { fs.unlinkSync(diskPath(key)); } catch (_) {} }

/** Caché con espera compartida: varios pedidos simultáneos hacen una sola descarga. */
const waiting = {};
function cached(key, ttl, diskTtl, loader, force, done) {
  const hit = mem[key];
  if (!force && hit && Date.now() - hit.at < ttl) return done(null, hit.data);
  if (waiting[key]) return void waiting[key].push(done);
  waiting[key] = [done];
  loader(function (err, data) {
    const list = waiting[key] || []; delete waiting[key];
    if (err) {
      const old = (hit && hit.data) || readDisk(key, diskTtl);
      if (old) { mem[key] = { at: Date.now() - ttl + 5 * 60 * 1000, data: old }; list.forEach(function (fn) { fn(null, old); }); return; }
      return list.forEach(function (fn) { fn(err); });
    }
    mem[key] = { at: Date.now(), data };
    writeDisk(key, data);
    list.forEach(function (fn) { fn(null, data); });
  });
}

/* ---------------------------------------------------------------------
   Xtream Codes
   --------------------------------------------------------------------- */
function xtBase(s) {
  return String(s.url || "").trim().replace(/\/+$/, "").replace(/\/(?:player_api\.php|get\.php|panel_api\.php|xmltv\.php)(?:\?.*)?$/i, "").replace(/\/+$/, "");
}
function xtApi(s, action, extra) {
  let q = "username=" + encodeURIComponent(s.user || "") + "&password=" + encodeURIComponent(s.pass || "");
  if (action) q += "&action=" + action;
  if (extra) q += "&" + extra;
  return xtBase(s) + "/player_api.php?" + q;
}
function xtLogin(s, done) {
  const o = { insecure: s.insecure, timeout: 40000 };
  fetchJson(xtApi(s, ""), o, function (err, j) {
    if (!err && j && j.user_info) {
      const ui = j.user_info;
      if (String(ui.auth) === "0") return done(new Error("Usuario o contraseña incorrectos."));
      if (ui.status && !/active/i.test(ui.status)) return done(new Error("La cuenta no está activa (" + clean(ui.status, 40) + ")."));
      const info = { formats: Array.isArray(ui.allowed_output_formats) ? ui.allowed_output_formats : [], expires: Number(ui.exp_date) > 0 ? Number(ui.exp_date) * 1000 : 0, maxConnections: Number(ui.max_connections) || 0 };
      xtInfo[s.id] = Object.assign({ at: Date.now() }, info);
      return done(null, info);
    }
    // Algunos paneles no responden sin acción: se valida con una lista estándar.
    fetchJson(xtApi(s, "get_live_categories"), o, function (e2, c) {
      if (!e2 && Array.isArray(c)) { xtInfo[s.id] = { at: Date.now(), formats: [], expires: 0 }; return done(null, { formats: [], expires: 0 }); }
      done(err || e2 || new Error("El servidor no respondió como un panel Xtream."));
    });
  });
}
const XT_ACTIONS = { live: ["get_live_categories", "get_live_streams"], movie: ["get_vod_categories", "get_vod_streams"], series: ["get_series_categories", "get_series"] };
function xtList(s, kind, force, done) {
  const key = "xt|" + s.id + "|" + xtBase(s) + "|" + (s.user || "") + "|" + kind;
  cached(key, 6 * 3600 * 1000, 7 * 24 * 3600 * 1000, function (cb) {
    const acts = XT_ACTIONS[kind], o = { insecure: s.insecure, timeout: 60000 };
    let cats = null, rows = null, failed = null, left = 2;
    function step() {
      if (--left) return;
      if (failed && !rows) return cb(failed);
      const catMap = {};
      (Array.isArray(cats) ? cats : []).forEach(function (c) { if (c && c.category_id != null) catMap[String(c.category_id)] = clean(c.category_name, 80) || "Sin categoría"; });
      const items = [];
      (Array.isArray(rows) ? rows : []).forEach(function (r) {
        if (!r) return;
        const c = String(r.category_id == null ? "" : r.category_id);
        if (kind === "live") {
          if (r.stream_id == null) return;
          items.push({ i: String(r.stream_id), n: clean(r.name, 120), l: httpUrl(r.stream_icon), c });
        } else if (kind === "movie") {
          if (r.stream_id == null) return;
          items.push({ i: String(r.stream_id), n: clean(r.name, 160), p: httpUrl(r.stream_icon), c, x: clean(r.container_extension, 6).replace(/[^a-z0-9]/gi, "") || "mp4",
            r: clean(r.rating, 6), y: clean(r.year || "", 4), a: Number(r.added) || 0 });
        } else {
          if (r.series_id == null) return;
          items.push({ i: String(r.series_id), n: clean(r.name, 160), p: httpUrl(r.cover), c, r: clean(r.rating, 6),
            y: clean(r.year || String(r.releaseDate || r.release_date || "").slice(0, 4), 4), a: Number(r.last_modified) || 0 });
        }
      });
      cb(null, { cats: catMap, items });
    }
    fetchJson(xtApi(s, acts[0]), o, function (e, j) { if (e) failed = e; else cats = j; step(); });
    fetchJson(xtApi(s, acts[1]), o, function (e, j) { if (e) failed = e; else rows = j; step(); });
  }, force, done);
}
function xtFormat(s) {
  const f = (xtInfo[s.id] && xtInfo[s.id].formats) || [];
  return f.indexOf("m3u8") >= 0 || !f.length ? "m3u8" : "ts";
}

/* ---------------------------------------------------------------------
   M3U y API / JSON → lista común {live, movie, series}
   --------------------------------------------------------------------- */
function attr(line, name) {
  const m = new RegExp("\\b" + name + "=\"([^\"]*)\"", "i").exec(line);
  return m ? m[1].trim() : "";
}
function parseM3u(text) {
  const out = [];
  let cur = null;
  const lines = String(text || "").split(/\r?\n/);
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].trim();
    if (!line) continue;
    if (/^#EXTINF/i.test(line)) {
      const q = line.replace(/"[^"]*"/g, function (m) { return m.replace(/,/g, "\u0001"); });
      const ci = q.indexOf(",");
      cur = {
        name: clean(ci >= 0 ? line.slice(ci + 1) : "", 160) || attr(line, "tvg-name"),
        logo: httpUrl(attr(line, "tvg-logo")), group: clean(attr(line, "group-title"), 80),
        tvgId: attr(line, "tvg-id"), country: attr(line, "tvg-country"), headers: {}
      };
      const ua = attr(line, "user-agent") || attr(line, "http-user-agent");
      if (ua) cur.headers["User-Agent"] = ua;
      const ref = attr(line, "http-referrer") || attr(line, "referrer");
      if (ref) cur.headers.Referer = ref;
      continue;
    }
    if (/^#EXTVLCOPT:/i.test(line)) {
      const kv = line.slice(11), eq = kv.indexOf("=");
      const key = kv.slice(0, eq).trim().toLowerCase(), val = kv.slice(eq + 1).trim();
      cur = cur || { name: "", headers: {} };
      if (key === "http-user-agent") cur.headers["User-Agent"] = val;
      else if (key === "http-referrer" || key === "http-referer") cur.headers.Referer = val;
      else if (key === "http-origin") cur.headers.Origin = val;
      continue;
    }
    if (/^#EXTGRP:/i.test(line)) { if (cur && !cur.group) cur.group = clean(line.slice(8), 80); continue; }
    if (line.charAt(0) === "#") continue;
    let url = line;
    const hdr = {};
    const pi = url.indexOf("|");
    if (pi > 0) {
      url.slice(pi + 1).split("&").forEach(function (kv) {
        const eq = kv.indexOf("="); if (eq < 0) return;
        const key = kv.slice(0, eq).trim().toLowerCase();
        let val = kv.slice(eq + 1);
        try { val = decodeURIComponent(val); } catch (_) {}
        if (key === "user-agent") hdr["User-Agent"] = val;
        else if (key === "referer" || key === "referrer") hdr.Referer = val;
        else if (key === "origin") hdr.Origin = val;
      });
      url = url.slice(0, pi);
    }
    url = httpUrl(url);
    if (!url) { cur = null; continue; }
    const e = cur || { name: "", headers: {} };
    e.url = url;
    e.headers = Object.assign({}, e.headers || {}, hdr);
    if (!e.name) e.name = clean(decodeURIComponent(url.split("?")[0].split("/").pop() || "Canal"), 120);
    out.push(e);
    cur = null;
  }
  return out;
}
function safeHeaders(h) {
  const out = {};
  if (h && typeof h === "object") ["User-Agent", "Referer", "Origin"].forEach(function (k) { if (h[k]) out[k] = clean(h[k], 400); });
  return out;
}
/** Arma {live, movie, series} desde entradas sueltas (M3U o JSON normalizado). */
function buildList(entries) {
  const live = [], movie = [], showMap = {}, series = [];
  entries.forEach(function (e) {
    if (!e || !e.url) return;
    const hdr = safeHeaders(e.headers);
    if (e.kind === "live" || (e.kind !== "movie" && e.kind !== "episode" && !VOD_EXT.test(e.url))) {
      live.push({ i: hash(e.url), n: e.name || "Canal", l: e.logo || "", c: e.group || "", u: e.url, h: hdr });
      return;
    }
    const m = e.kind === "movie" ? null : EP_RE.exec(e.name || "");
    if (m || e.kind === "episode") {
      const show = clean(e.show || (m && m[1]) || e.name, 140).replace(/[\s._\-–|:]+$/, "") || "Serie";
      const sk = show.toLowerCase();
      let sh = showMap[sk];
      if (!sh) { sh = showMap[sk] = { i: hash("show|" + sk), n: show, p: e.poster || e.logo || "", c: e.group || "", d: e.desc || "", eps: [] }; series.push(sh); }
      if (!sh.p && (e.poster || e.logo)) sh.p = e.poster || e.logo;
      sh.eps.push({ i: hash(e.url), t: e.epTitle || e.name, s: Number(e.season || (m && m[2])) || 1, e: Number(e.episode || (m && m[3])) || sh.eps.length + 1, u: e.url, h: hdr, p: e.still || "" });
      return;
    }
    movie.push({ i: hash(e.url), n: e.name || "Película", p: e.poster || e.logo || "", b: e.backdrop || "", c: e.group || "", u: e.url, h: hdr,
      d: e.desc || "", y: e.year || "", r: e.rating || "", du: e.duration || "" });
  });
  series.forEach(function (sh) { sh.eps.sort(function (a, b) { return a.s - b.s || a.e - b.e; }); });
  return { live, movie, series };
}
function tmdbImg(p, size) { p = String(p || ""); return /^\/[\w.-]+\.(jpg|png|webp)$/i.test(p) ? "https://image.tmdb.org/t/p/" + size + p : httpUrl(p); }
function jsonEntries(data) {
  let arr = Array.isArray(data) ? data : null;
  if (!arr && data && typeof data === "object") {
    const keys = ["items", "results", "data", "movies", "peliculas", "channels", "canales", "series", "list", "content", "catalog", "streams"];
    for (let k = 0; k < keys.length && !arr; k++) {
      const v = data[keys[k]];
      if (Array.isArray(v)) arr = v;
      else if (v && typeof v === "object" && Array.isArray(v.items)) arr = v.items;
    }
    // {movies:[...], series:[...], channels:[...]} a la vez
    if (data.movies || data.series || data.channels) {
      arr = [];
      (Array.isArray(data.movies) ? data.movies : []).forEach(function (x) { arr.push(Object.assign({ type: "movie" }, x)); });
      (Array.isArray(data.series) ? data.series : []).forEach(function (x) { arr.push(Object.assign({ type: "series" }, x)); });
      (Array.isArray(data.channels) ? data.channels : []).forEach(function (x) { arr.push(Object.assign({ type: "live" }, x)); });
    }
  }
  const out = [];
  (arr || []).slice(0, 60000).forEach(function (it) {
    if (!it || typeof it !== "object") return;
    const title = clean(it.title || it.name || it.titulo || it.nombre, 160);
    const type = String(it.type || it.kind || it.tipo || it.media_type || "").toLowerCase();
    const group = clean(it.category || it.categoria || it.genre || it.group || it.group_title || (Array.isArray(it.genres) ? (it.genres[0] && (it.genres[0].name || it.genres[0])) : ""), 80);
    const base = {
      name: title, group, poster: tmdbImg(it.poster || it.poster_path || it.image || it.cover || it.thumbnail || it.portada || it.img, "w342"),
      backdrop: tmdbImg(it.backdrop || it.backdrop_path || it.fanart || it.banner, "w1280"), logo: httpUrl(it.logo || it.icon),
      desc: clean(it.description || it.overview || it.plot || it.synopsis || it.sinopsis, 1200),
      year: clean(it.year || it.anio || String(it.release_date || it.releaseDate || it.first_air_date || "").slice(0, 4), 4),
      rating: clean(it.rating || it.vote_average || it.score || it.puntaje, 6), duration: clean(it.duration || it.runtime || it.duracion, 20),
      headers: { "User-Agent": it.userAgent || it.user_agent, Referer: it.referer || it.referrer }
    };
    const eps = Array.isArray(it.episodes) ? it.episodes : null;
    const seasons = Array.isArray(it.seasons) ? it.seasons : null;
    if (eps || seasons || /serie|series|show|tv_show|tvshow/.test(type)) {
      const list = [];
      (eps || []).forEach(function (ep) { list.push(ep); });
      (seasons || []).forEach(function (s, si) {
        (Array.isArray(s && s.episodes) ? s.episodes : []).forEach(function (ep, ei) { list.push(Object.assign({ season: s.season || s.number || si + 1, episode: ei + 1 }, ep)); });
      });
      list.forEach(function (ep, k) {
        const u = httpUrl(ep && (ep.url || ep.stream_url || ep.streamUrl || ep.link || ep.file || ep.src));
        if (!u) return;
        out.push(Object.assign({}, base, { kind: "episode", show: title, url: u, season: Number(ep.season || ep.temporada) || 1,
          episode: Number(ep.episode || ep.number || ep.capitulo) || k + 1, epTitle: clean(ep.title || ep.name, 160), still: httpUrl(ep.image || ep.thumbnail) }));
      });
      return;
    }
    const url = httpUrl(it.url || it.stream_url || it.streamUrl || it.link || it.file || it.src || it.video || it.stream);
    if (!url) return;
    const isLive = /live|canal|channel|^tv$|vivo/.test(type) || (!type && !VOD_EXT.test(url) && !base.poster && !!base.logo);
    out.push(Object.assign(base, { kind: isLive ? "live" : "movie", url }));
  });
  return out;
}
function genericList(s, force, done) {
  const key = "gen|" + s.id + "|" + s.type + "|" + (s.url || hash(s.content || ""));
  cached(key, 30 * 60 * 1000, 7 * 24 * 3600 * 1000, function (cb) {
    if (s.type === "m3u") {
      if (s.content) return cb(null, buildList(parseM3u(s.content)));
      return fetchText(s.url, { insecure: s.insecure, timeout: 60000 }, function (err, t) {
        if (err) return cb(err);
        if (!/#EXTM3U|#EXTINF/i.test(t.slice(0, 4096))) return cb(new Error("El enlace no es una lista M3U."));
        cb(null, buildList(parseM3u(t)));
      });
    }
    const headers = { Accept: "application/json, text/plain, */*" };
    const tok = String(s.token || "").trim();
    if (tok) { headers.Authorization = /^Bearer\s+/i.test(tok) ? tok : "Bearer " + tok; headers["X-API-Key"] = tok.replace(/^Bearer\s+/i, ""); }
    fetchJson(s.url, { insecure: s.insecure, timeout: 60000, headers }, function (err, j) {
      if (err) return cb(err);
      const list = buildList(jsonEntries(j));
      if (!list.live.length && !list.movie.length && !list.series.length) return cb(new Error("La respuesta no tiene títulos con enlace de video."));
      cb(null, list);
    });
  }, force, done);
}

/* ---------------------------------------------------------------------
   TV Mundial (IPTV-Org + Free-TV)
   --------------------------------------------------------------------- */
const WORLD = {
  AR: "Argentina", MX: "Mexico", CO: "Colombia", CL: "Chile", PE: "Peru", ES: "Spain", UY: "Uruguay", PY: "Paraguay",
  BO: "Bolivia", EC: "Ecuador", VE: "Venezuela", CR: "Costa Rica", GT: "Guatemala", DO: "Dominican Republic",
  US: "United States", BR: "Brazil", SPA: ""
};
const CAT_ES = { animation: "Animación", auto: "Motor", business: "Negocios", classic: "Clásicos", comedy: "Comedia", cooking: "Cocina",
  culture: "Cultura", documentary: "Documentales", education: "Educación", entertainment: "Entretenimiento", family: "Familia",
  general: "General", kids: "Infantil", legislative: "Política", lifestyle: "Estilo de vida", movies: "Películas", music: "Música",
  news: "Noticias", outdoor: "Aire libre", relax: "Relax", religious: "Religión", science: "Ciencia", series: "Series", shop: "Compras",
  sports: "Deportes", travel: "Viajes", weather: "Clima", undefined: "General", xxx: "XXX" };
const IPTV_ORG = "https://iptv-org.github.io/iptv/";
const FREE_TV = "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8";
function freeTv(done) {
  cached("world|freetv", 6 * 3600 * 1000, 7 * 24 * 3600 * 1000, function (cb) {
    fetchText(FREE_TV, { timeout: 45000 }, function (err, t) { if (err) return cb(err); cb(null, parseM3u(t)); });
  }, false, done);
}
function worldList(cc, force, done) {
  cc = WORLD[cc] != null ? cc : "AR";
  cached("world|" + cc, 3600 * 1000, 7 * 24 * 3600 * 1000, function (cb) {
    const src = cc === "SPA" ? IPTV_ORG + "languages/spa.m3u" : IPTV_ORG + "countries/" + cc.toLowerCase() + ".m3u";
    let a = null, b = [], errA = null, left = 2;
    function step() {
      if (--left) return;
      if (!a && !b.length) return cb(errA || new Error("No se pudieron descargar las listas de canales."));
      const seen = {}, live = [];
      // Free-TV primero (lista curada), después IPTV-Org; sin duplicados por enlace.
      b.concat(a || []).forEach(function (e) {
        if (!e || !e.url || seen[e.url] || /youtube\.com|youtu\.be|twitch\.tv/i.test(e.url)) return;
        seen[e.url] = true;
        let group = String(e.group || "").split(";")[0].trim();
        if (WORLD[cc] && group.toLowerCase().indexOf(WORLD[cc].toLowerCase()) === 0) group = group.slice(WORLD[cc].length).replace(/^[\s:|/-]+/, "");
        group = CAT_ES[group.toLowerCase()] || group || "General";
        live.push({ i: hash(e.url), n: e.name || "Canal", l: e.logo || "", c: group, u: e.url, h: safeHeaders(e.headers) });
      });
      cb(null, { live, movie: [], series: [] });
    }
    fetchText(src, { timeout: 45000 }, function (err, t) { if (err) errA = err; else a = parseM3u(t); step(); });
    const name = WORLD[cc];
    if (!name) { b = []; step(); return; }
    freeTv(function (err, all) {
      if (!err && all) b = all.filter(function (e) { return String(e.group || "").toLowerCase().indexOf(name.toLowerCase()) === 0; });
      step();
    });
  }, force, done);
}

/* ---------------------------------------------------------------------
   Navegación (lo que muestra la capa de la UI)
   --------------------------------------------------------------------- */
function liveItem(sid, it, cat) {
  const id = "luasrc:" + sid + ":l:" + it.i;
  return { name: it.n, logo: it.l || "", group: cat || "", streamUrl: id, channelCode: id, now: "En vivo" };
}
function vodItem(sid, kind, it, cat) {
  const isSeries = kind === "series";
  const ref = sid.indexOf("world") === 0 ? it.i : (kind === "movie" && it.x ? it.i + "." + it.x : it.i);
  return {
    id: "luasrc:" + sid + ":" + (isSeries ? "s" : "m") + ":" + ref, title: it.n, name: it.n, poster: it.p || "",
    landscape: it.b || it.p || "", backdrop: it.b || it.p || "", year: it.y || "", score: it.r || "", category: isSeries ? "serie" : "pelicula",
    kind: isSeries ? "serie" : "película", type: isSeries ? "teleplay" : "movie", group: cat || "", synopsis: it.d || "", _portal: true, portal: true, _luasrc: sid
  };
}
/** Filtra, ordena y pagina una lista {cats?, items}. */
function browseList(sid, kind, data, p) {
  const adult = !!p.adult;
  const catOf = function (it) { return data.cats ? (data.cats[it.c] || "Sin categoría") : (it.c || "Sin categoría"); };
  const counts = {};
  let items = (data.items || []).filter(function (it) {
    const cat = catOf(it);
    if (!adult && (isAdult(cat) || isAdult(it.n))) return false;
    counts[cat] = (counts[cat] || 0) + 1;
    return true;
  });
  const categories = Object.keys(counts).sort(function (a, b) { return a.localeCompare(b, "es"); }).map(function (n) { return { id: n, name: n, count: counts[n] }; });
  if (p.category && p.category !== "*") items = items.filter(function (it) { return catOf(it) === p.category; });
  const q = clean(p.q, 80).toLowerCase();
  if (q) {
    const words = q.normalize("NFD").replace(/[̀-ͯ]/g, "").split(" ").filter(Boolean);
    items = items.filter(function (it) {
      const n = String(it.n || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
      return words.every(function (w) { return n.indexOf(w) >= 0; });
    });
  }
  if (kind !== "live" && !q && (!p.category || p.category === "*")) items = items.slice().sort(function (a, b) { return (b.a || 0) - (a.a || 0); });
  const total = items.length, off = Math.max(0, Number(p.offset) || 0), lim = Math.min(kind === "live" ? 3000 : 400, Math.max(1, Number(p.limit) || 120));
  const page = items.slice(off, off + lim).map(function (it) { return kind === "live" ? liveItem(sid, it, catOf(it)) : vodItem(sid, kind, it, catOf(it)); });
  return { categories, items: page, total, all: (data.items || []).length };
}
function kindData(s, kind, force, done) {
  if (s.type === "xtream") {
    const go = function () { xtList(s, kind, force, done); };
    return xtInfo[s.id] ? go() : xtLogin(s, function () { go(); });   // el login solo trae los formatos
  }
  genericList(s, force, function (err, list) {
    if (err) return done(err);
    done(null, { items: kind === "series" ? list.series : kind === "movie" ? list.movie : list.live });
  });
}
function browse(p, done) {
  p = p || {};
  const s = servers[p.server];
  if (!s) return done(new Error("Ese servidor ya no está en la lista."));
  const kind = p.kind === "movie" || p.kind === "series" ? p.kind : "live";
  kindData(s, kind, !!p.refresh, function (err, data) {
    if (err) return done(err);
    done(null, browseList(s.id, kind, data, p));
  });
}
function worldBrowse(p, done) {
  p = p || {};
  const cc = String(p.country || "AR").toUpperCase();
  worldList(cc, !!p.refresh, function (err, list) {
    if (err) return done(err);
    done(null, browseList("world" + cc, "live", { items: list.live }, p));
  });
}
/** Qué secciones tiene un servidor (para las pestañas Canales / Películas / Series). */
function kinds(p, done) {
  const s = servers[p && p.server];
  if (!s) return done(new Error("Ese servidor ya no está en la lista."));
  if (s.type === "xtream") return done(null, { kinds: ["live", "movie", "series"] });
  genericList(s, false, function (err, list) {
    if (err) return done(err);
    done(null, { kinds: ["live", "movie", "series"].filter(function (k) { return list[k].length; }), counts: { live: list.live.length, movie: list.movie.length, series: list.series.length } });
  });
}

/* ---------------------------------------------------------------------
   Detalle y reproducción (ids luasrc:)
   --------------------------------------------------------------------- */
function parseId(id) {
  const m = /^luasrc:([A-Za-z0-9_-]+):([lmse]):(.+)$/.exec(String(id || ""));
  return m ? { sid: m[1], t: m[2], ref: m[3] } : null;
}
function isSrcId(id) { return /^luasrc:/.test(String(id || "")); }
function serverFor(sid) { return servers[sid] || null; }
function fmtMin(sec) { sec = Number(sec) || 0; return sec > 60 ? Math.round(sec / 60) + " min" : ""; }
function codecName(c) { c = String(c || "").toLowerCase(); return /hevc|h265/.test(c) ? "H265" : /h264|avc/.test(c) ? "H264" : ""; }

function detail(id, cb) {
  const p = parseId(id), s = p && serverFor(p.sid);
  if (!s) return cb(new Error("El servidor de este título ya no está en Ajustes → Servidores propios."));
  if (s.type === "xtream") {
    if (p.t === "m") {
      const vid = p.ref.split(".")[0];
      return fetchJson(xtApi(s, "get_vod_info", "vod_id=" + encodeURIComponent(vid)), { insecure: s.insecure, timeout: 30000 }, function (err, j) {
        const info = (j && j.info) || {}, md = (j && j.movie_data) || {};
        if (err && !info.name) return xtListItem(s, "movie", vid, function (it) { cb(null, { item: movieItem(id, it || {}, {}), episodes: [], seasons: [] }); });
        vodMeta[id] = { codec: codecName(info.video && info.video.codec_name), duration: Number(info.duration_secs) || 0 };
        xtListItem(s, "movie", vid, function (it) { cb(null, { item: movieItem(id, it || {}, info, md), episodes: [], seasons: [] }); });
      });
    }
    if (p.t === "s") {
      const parts = p.ref.split(":"), seriesId = parts[0], wantSeason = Number(parts[1]) || 0;
      return fetchJson(xtApi(s, "get_series_info", "series_id=" + encodeURIComponent(seriesId)), { insecure: s.insecure, timeout: 30000 }, function (err, j) {
        if (err) return cb(err);
        const info = (j && j.info) || {}, epsBy = (j && j.episodes) || {};
        const nums = Object.keys(epsBy).map(Number).filter(function (n) { return !isNaN(n); }).sort(function (a, b) { return a - b; });
        const season = wantSeason && nums.indexOf(wantSeason) >= 0 ? wantSeason : nums[0] || 1;
        const base = "luasrc:" + s.id + ":s:" + seriesId;
        const seasons = nums.map(function (n, k) { return { id: k === 0 ? base : base + ":" + n, number: n }; });
        const episodes = (Array.isArray(epsBy[season]) ? epsBy[season] : epsBy[String(season)] || []).map(function (ep, k) {
          const ei = ep.info || {};
          return { id: "luasrc:" + s.id + ":e:" + ep.id + "." + (clean(ep.container_extension, 6).replace(/[^a-z0-9]/gi, "") || "mp4"),
            title: clean(ep.title, 160) || "Capítulo " + (ep.episode_num || k + 1), name: clean(ep.title, 160) || "Capítulo " + (ep.episode_num || k + 1),
            number: Number(ep.episode_num) || k + 1, season, duration: ei.duration || fmtMin(ei.duration_secs), picture: httpUrl(ei.movie_image),
            description: clean(ei.plot, 1000), seriesId: base };
        });
        const sid0 = seasons.length && season !== nums[0] ? base + ":" + season : base;
        const item = {
          id: sid0, title: clean(info.name, 160), name: clean(info.name, 160), synopsis: clean(info.plot, 2000), poster: httpUrl(info.cover),
          landscape: httpUrl((Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path) || info.cover),
          backdrop: httpUrl((Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path) || info.cover),
          year: clean(String(info.releaseDate || info.release_date || "").slice(0, 4), 4), score: clean(info.rating, 6),
          genres: clean(info.genre, 200).split(/\s*[,/]\s*/).filter(Boolean), director: clean(info.director, 200), actors: clean(info.cast, 400),
          kind: "serie", type: "teleplay", category: "serie", episodes, seasons, portal: true, _luasrc: s.id
        };
        cb(null, { item, episodes, seasons });
      });
    }
    return cb(new Error("Título no válido"));
  }
  // M3U / JSON / TV Mundial
  genericList(s, false, function (err, list) {
    if (err) return cb(err);
    if (p.t === "m") {
      const it = list.movie.filter(function (x) { return x.i === p.ref; })[0];
      if (!it) return cb(new Error("Este título ya no está en la lista."));
      return cb(null, { item: movieItem(id, it, {}), episodes: [], seasons: [] });
    }
    if (p.t === "s") {
      const parts = p.ref.split(":"), sh = list.series.filter(function (x) { return x.i === parts[0]; })[0];
      if (!sh) return cb(new Error("Esta serie ya no está en la lista."));
      const nums = [];
      sh.eps.forEach(function (e) { if (nums.indexOf(e.s) < 0) nums.push(e.s); });
      nums.sort(function (a, b) { return a - b; });
      const season = Number(parts[1]) && nums.indexOf(Number(parts[1])) >= 0 ? Number(parts[1]) : nums[0];
      const base = "luasrc:" + s.id + ":s:" + sh.i;
      const seasons = nums.map(function (n, k) { return { id: k === 0 ? base : base + ":" + n, number: n }; });
      const episodes = sh.eps.filter(function (e) { return e.s === season; }).map(function (e) {
        return { id: "luasrc:" + s.id + ":e:" + e.i, title: e.t, name: e.t, number: e.e, season: e.s, duration: "", picture: e.p || "", description: "", seriesId: base };
      });
      const item = { id: season === nums[0] ? base : base + ":" + season, title: sh.n, name: sh.n, synopsis: sh.d || "", poster: sh.p, landscape: sh.p, backdrop: sh.p,
        kind: "serie", type: "teleplay", category: "serie", episodes, seasons, portal: true, _luasrc: s.id };
      return cb(null, { item, episodes, seasons });
    }
    cb(new Error("Título no válido"));
  });
}
function xtListItem(s, kind, rid, cb) {
  const hit = mem["xt|" + s.id + "|" + xtBase(s) + "|" + (s.user || "") + "|" + kind];
  const it = hit && hit.data && hit.data.items.filter(function (x) { return x.i === rid; })[0];
  cb(it || null);
}
function movieItem(id, it, info, md) {
  info = info || {}; md = md || {};
  const back = Array.isArray(info.backdrop_path) ? info.backdrop_path[0] : info.backdrop_path;
  const poster = httpUrl(info.movie_image || info.cover_big) || it.p || "";
  return {
    id, title: clean(info.name || md.name || it.n, 160), name: clean(info.name || md.name || it.n, 160),
    synopsis: clean(info.plot || info.description || it.d, 2000), poster, landscape: httpUrl(back) || it.b || poster, backdrop: httpUrl(back) || it.b || poster,
    year: clean(String(info.releasedate || info.release_date || it.y || "").slice(0, 4), 4), score: clean(info.rating || it.r, 6),
    duration: info.duration || fmtMin(info.duration_secs) || it.du || "", genres: clean(info.genre, 200).split(/\s*[,/]\s*/).filter(Boolean),
    director: clean(info.director, 200), actors: clean(info.cast || info.actors, 400),
    kind: "película", type: "movie", category: "pelicula", episodes: [], seasons: [], portal: true
  };
}
function mimeFor(url) {
  if (/\.m3u8(?:[?#]|$)/i.test(url)) return { mime: "application/x-mpegurl", isHls: true };
  if (/\.(mp4|m4v|mov)(?:[?#]|$)/i.test(url)) return { mime: "video/mp4", isHls: false };
  // .ts, .mkv, .avi y el resto: por el relay de ffmpeg (que acepta cualquier contenedor)
  return { mime: "video/mp2t", isHls: false };
}
function resolve(id, cb) {
  const p = parseId(id), s = p && serverFor(p.sid);
  if (!s) return cb(new Error("El servidor de este título ya no está en Ajustes → Servidores propios."));
  function out(url, headers, extra) {
    const m = mimeFor(url), meta = vodMeta[id] || {};
    cb(null, Object.assign({ url, mime: m.mime, isHls: m.isHls, codec: meta.codec || "", duration: meta.duration || 0, headers: safeHeaders(headers),
      audio: "", backupUrls: [], subtitles: [], quality: "", selectedTrack: {}, availableTracks: [], source: "luasrc" }, extra || {}));
  }
  if (s.type === "xtream") {
    const seg = p.t === "e" ? "series" : "movie";
    const ref = p.ref.split(":")[0];
    if (!/^[0-9a-zA-Z_-]+\.[a-z0-9]{1,6}$/i.test(ref)) return cb(new Error("Título no válido"));
    return out(xtBase(s) + "/" + seg + "/" + encodeURIComponent(s.user) + "/" + encodeURIComponent(s.pass) + "/" + ref, {});
  }
  genericList(s, false, function (err, list) {
    if (err) return cb(err);
    let hit = null;
    if (p.t === "m") hit = list.movie.filter(function (x) { return x.i === p.ref; })[0];
    else if (p.t === "e") list.series.some(function (sh) { hit = sh.eps.filter(function (e) { return e.i === p.ref; })[0]; return !!hit; });
    if (!hit) return cb(new Error("Este título ya no está en la lista."));
    out(hit.u, hit.h);
  });
}
/** Canal: dirección real y cabeceras. */
function liveTarget(streamUrl, cb) {
  const p = parseId(streamUrl);
  if (!p || p.t !== "l") return cb(new Error("Canal no válido"));
  const w = /^world([A-Z]{2,3})$/.exec(p.sid);
  if (w) {
    return worldList(w[1], false, function (err, list) {
      if (err) return cb(err);
      const it = list.live.filter(function (x) { return x.i === p.ref; })[0];
      it ? cb(null, { url: it.u, headers: it.h || {} }) : cb(new Error("Este canal ya no está en la lista."));
    });
  }
  const s = serverFor(p.sid);
  if (!s) return cb(new Error("El servidor de este canal ya no está en Ajustes → Servidores propios."));
  if (s.type === "xtream") {
    if (!/^[0-9a-zA-Z_-]+$/.test(p.ref)) return cb(new Error("Canal no válido"));
    const go = function () { cb(null, { url: xtBase(s) + "/live/" + encodeURIComponent(s.user) + "/" + encodeURIComponent(s.pass) + "/" + p.ref + "." + xtFormat(s), headers: {} }); };
    return xtInfo[s.id] ? go() : xtLogin(s, go);
  }
  genericList(s, false, function (err, list) {
    if (err) return cb(err);
    const it = list.live.filter(function (x) { return x.i === p.ref; })[0];
    it ? cb(null, { url: it.u, headers: it.h || {} }) : cb(new Error("Este canal ya no está en la lista."));
  });
}

/* ---------------------------------------------------------------------
   Prueba al guardar (la llama main.js antes de guardar un servidor)
   --------------------------------------------------------------------- */
function n(x) { return Number(x || 0).toLocaleString("es"); }
function test(s, cb) {
  if (!s || !s.id) return cb(new Error("Servidor no válido"));
  if (s.type !== "m3u" || !s.content) {
    if (!httpUrl(s.url)) return cb(new Error("La dirección debe empezar por http:// o https://"));
  }
  if (s.type === "xtream") {
    return xtLogin(s, function (err, info) {
      if (err) return cb(err);
      let left = 3; const counts = {};
      ["live", "movie", "series"].forEach(function (k) {
        fetchJson(xtApi(s, XT_ACTIONS[k][0]), { insecure: s.insecure, timeout: 40000 }, function (e, j) {
          counts[k] = Array.isArray(j) ? j.length : 0;
          if (--left) return;
          cb(null, { summary: "Conectado. Categorías: " + n(counts.live) + " de canales, " + n(counts.movie) + " de películas y " + n(counts.series) + " de series.",
            expires: info.expires || 0 });
        });
      });
    });
  }
  const key = "gen|" + s.id + "|" + s.type + "|" + (s.url || hash(s.content || ""));
  delete mem[key];
  genericList(s, true, function (err, list) {
    if (err) return cb(err);
    const parts = [];
    if (list.live.length) parts.push(n(list.live.length) + (list.live.length === 1 ? " canal" : " canales"));
    if (list.movie.length) parts.push(n(list.movie.length) + (list.movie.length === 1 ? " película" : " películas"));
    if (list.series.length) parts.push(n(list.series.length) + (list.series.length === 1 ? " serie" : " series"));
    if (!parts.length) return cb(new Error("La lista no tiene canales ni títulos."));
    cb(null, { summary: "Listo: " + parts.join(", ") + "." });
  });
}
function setServers(list) {
  const next = {};
  (Array.isArray(list) ? list : []).forEach(function (s) {
    if (!s || !/^[A-Za-z0-9_-]{1,40}$/.test(String(s.id || "")) || /^world/.test(s.id)) return;
    next[s.id] = { id: s.id, type: s.type === "xtream" || s.type === "json" ? s.type : "m3u", name: clean(s.name, 60), url: String(s.url || "").trim(),
      user: String(s.user || ""), pass: String(s.pass || ""), token: String(s.token || ""), insecure: !!s.insecure, content: s.content ? String(s.content) : "" };
  });
  // Cachés de servidores que cambiaron o se quitaron
  Object.keys(servers).forEach(function (id) {
    const a = servers[id], b = next[id];
    if (!b || a.url !== b.url || a.user !== b.user || a.pass !== b.pass || a.token !== b.token || a.content !== b.content || a.type !== b.type) {
      Object.keys(mem).forEach(function (k) { if (k.indexOf("|" + id + "|") > 0) { delete mem[k]; dropDisk(k); } });
      delete xtInfo[id];
    }
  });
  servers = next;
}
function forget(id) {
  Object.keys(mem).forEach(function (k) { if (k.indexOf("|" + id + "|") > 0) { delete mem[k]; dropDisk(k); } });
}

/* ---------------------------------------------------------------------
   Carátulas de respaldo (sin clave): TVMaze, Jikan (anime) e iTunes
   --------------------------------------------------------------------- */
const POSTERS_FILE = path.join(DATA_DIR, "poster-fallback.json");
let posters = null, postersDirty = false;
function loadPosters() {
  if (posters) return;
  try { posters = JSON.parse(fs.readFileSync(POSTERS_FILE, "utf8")) || {}; } catch (_) { posters = {}; }
}
function savePosters() {
  if (postersDirty) return;
  postersDirty = true;
  setTimeout(function () {
    postersDirty = false;
    const keys = Object.keys(posters);
    if (keys.length > 6000) keys.sort(function (a, b) { return posters[a].t - posters[b].t; }).slice(0, keys.length - 5000).forEach(function (k) { delete posters[k]; });
    fs.writeFile(POSTERS_FILE, JSON.stringify(posters), function () {});
  }, 3000);
}
function normTitle(t) {
  return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\((19|20)\d{2}\)|\[[^\]]*\]|\b(hd|fhd|uhd|4k|1080p|720p|latino|castellano|subtitulad[oa]|dual|audio)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim();
}
const pq = []; let pActive = 0;
function pump() {
  while (pActive < 3 && pq.length) {
    const job = pq.shift(); pActive++;
    job(function () { pActive--; setTimeout(pump, 120); });
  }
}
function posterFallback(p, done) {
  p = p || {};
  // "Pluribus T1", "Dark Temporada 2", "Merlí S03": la temporada no es parte del título.
  const title = clean(p.title, 120).replace(/\s*[-–:]?\s*(?:\b[TS]\d{1,2}|temporada\s+\d{1,2}|season\s+\d{1,2})\s*$/i, ""), kind = /anime/i.test(p.kind) ? "anime" : /serie|teleplay|novela/i.test(p.kind) ? "series" : "movie";
  const year = /^(19|20)\d{2}$/.test(String(p.year || "")) ? String(p.year) : "";
  const nt = normTitle(title);
  if (nt.length < 2) return done(null, { url: "" });
  loadPosters();
  const key = kind + "|" + nt + "|" + year, hit = posters[key];
  if (hit && Date.now() - hit.t < (hit.u ? 60 : 4) * 24 * 3600 * 1000) return done(null, { url: hit.u });
  pq.push(function (release) {
    const order = kind === "anime" ? [jikan, tvmaze] : kind === "series" ? [tvmaze, itunes] : [itunes, tvmaze];
    (function next(k) {
      if (k >= order.length) { posters[key] = { u: "", t: Date.now() }; savePosters(); release(); return done(null, { url: "" }); }
      order[k](title, nt, year, function (url) {
        if (!url) return next(k + 1);
        posters[key] = { u: url, t: Date.now() }; savePosters(); release(); done(null, { url });
      });
    })(0);
  });
  pump();
}
function sameTitle(a, nt) { const x = normTitle(a); return x === nt || (x.indexOf(nt) === 0 && nt.length > 4) || (nt.indexOf(x) === 0 && x.length > 4); }
function tvmaze(title, nt, year, cb) {
  fetchJson("https://api.tvmaze.com/search/shows?q=" + encodeURIComponent(title), { timeout: 12000, max: 4 * 1024 * 1024 }, function (err, j) {
    if (err || !Array.isArray(j)) return cb("");
    const best = j.map(function (r) { return r && r.show; }).filter(function (sh) { return sh && sh.image && sameTitle(sh.name, nt); })
      .sort(function (a, b) { return (year && String(b.premiered || "").indexOf(year) === 0 ? 1 : 0) - (year && String(a.premiered || "").indexOf(year) === 0 ? 1 : 0); })[0];
    cb(best ? httpUrl(best.image.medium || best.image.original) : "");
  });
}
function jikan(title, nt, year, cb) {
  fetchJson("https://api.jikan.moe/v4/anime?limit=5&sfw=true&q=" + encodeURIComponent(title), { timeout: 12000, max: 4 * 1024 * 1024 }, function (err, j) {
    const list = (j && Array.isArray(j.data)) ? j.data : [];
    const best = list.filter(function (a) {
      return a && a.images && [a.title, a.title_english, a.title_spanish].concat((a.titles || []).map(function (t) { return t && t.title; })).some(function (t) { return t && sameTitle(t, nt); });
    })[0];
    const img = best && (best.images.webp || best.images.jpg);
    cb(img ? httpUrl(img.large_image_url || img.image_url) : "");
  });
}
function itunes(title, nt, year, cb) {
  // media=movie / entity=movie devuelven vacío (dic 2026): se busca en general y se filtran las películas.
  fetchJson("https://itunes.apple.com/search?limit=50&term=" + encodeURIComponent(title), { timeout: 12000, max: 4 * 1024 * 1024 }, function (err, j) {
    const list = (j && Array.isArray(j.results)) ? j.results : [];
    const ok = list.filter(function (r) {
      if (!r || r.kind !== "feature-movie" || !r.artworkUrl100 || !sameTitle(r.trackName, nt)) return false;
      return !year || !r.releaseDate || Math.abs(Number(String(r.releaseDate).slice(0, 4)) - Number(year)) <= 1;
    });
    cb(ok[0] ? httpUrl(String(ok[0].artworkUrl100).replace(/\/\d+x\d+bb\./, "/600x900bb.")) : "");
  });
}

/* ---------------------------------------------------------------------
   Registro en el servicio
   --------------------------------------------------------------------- */
function init(service, d) {
  deps = d || {};
  const magis = deps.magis, proxy = deps.proxy;
  function reply(msg) { return function (err, res) { msg.respond(err ? { returnValue: false, errorText: err.message || String(err) } : Object.assign({ returnValue: true }, res)); }; }
  service.register("srcKinds", function (msg) { kinds(msg.payload || {}, reply(msg)); });
  service.register("srcBrowse", function (msg) { browse(msg.payload || {}, reply(msg)); });
  service.register("worldBrowse", function (msg) { worldBrowse(msg.payload || {}, reply(msg)); });
  service.register("posterFallback", function (msg) { posterFallback(msg.payload || {}, reply(msg)); });

  if (magis) {
    const oDetail = magis.detail, oResolve = magis.resolve, oInfo = magis.mediaInfo;
    magis.detail = function (id, cb) { return isSrcId(id) ? detail(String(id), cb) : oDetail.apply(magis, arguments); };
    magis.resolve = function (id, seriesId, opt, cb) {
      if (isSrcId(id)) return resolve(String(id), cb);
      return oResolve.apply(magis, arguments);
    };
    if (typeof oInfo === "function") {
      magis.mediaInfo = function (id) {
        const cb = arguments[arguments.length - 1];
        if (isSrcId(id) && typeof cb === "function") return cb(new Error("sin información de pistas"));
        return oInfo.apply(magis, arguments);
      };
    }
  }
  // Canales luasrc:: se pasan al proxy local con sus cabeceras. Se vuelve a registrar
  // resolveLive (así lo toma también la API HTTP) y el resto va al manejador original.
  const oLive = service.handlers && service.handlers.resolveLive;
  if (oLive && proxy) {
    service.register("resolveLive", function (msg) {
      const r = msg.payload || {};
      const su = String(r.streamUrl || r.channelCode || "");
      if (!isSrcId(su)) return oLive.apply(this, arguments);
      liveTarget(su, function (err, t) {
        if (err) return msg.respond({ returnValue: false, errorText: err.message });
        proxy.start(function (e2) {
          if (e2) return msg.respond({ returnValue: false, errorText: e2.message || String(e2) });
          const isHls = /\.m3u8(?:[?#]|$)|\/hls\//i.test(t.url);
          const tok = proxy.add(t.url, safeHeaders(t.headers), 0, "", null, !0, /24[\s/-]?7/i.test(String(r.name || "")));
          msg.respond({ returnValue: true, url: t.url, proxyPath: proxy.baseUrl() + "/media/" + tok + (isHls ? "/stream.m3u8" : "/stream.ts"), isHls });
        });
      });
    });
  }
}

module.exports = { init, setServers, test, forget, _parseM3u: parseM3u, _jsonEntries: jsonEntries, _buildList: buildList };
