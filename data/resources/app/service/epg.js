"use strict";
/* LuaTV — guía de programación (EPG) desde un archivo XMLTV (.xml o .xml.gz).
   El usuario elige la URL en Ajustes; acá se descarga, se interpreta y se cruza
   con los nombres de canales que manda la UI. Método HTTP: epg?q={url,names}. */
var http = require("http"), https = require("https"), zlib = require("zlib"), urlmod = require("url");
var fs = require("fs"), path = require("path"), crypto = require("crypto");

var MAX_BYTES = 160 * 1024 * 1024;  // las guías completas pueden ser grandes
var TTL = 3 * 3600 * 1000;           // se vuelve a bajar cada 3 h
var cache = Object.create(null);     // url -> { at, data, loading: [callbacks] }

function cacheDir() {
  var base = process.env.XUPER_USERDATA_DIR || process.cwd();
  var d = path.join(base, "epg-cache");
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
  return d;
}
function cacheFile(url) { return path.join(cacheDir(), crypto.createHash("sha1").update(url).digest("hex") + ".xml"); }

function download(url, cb, hops) {
  hops = hops || 0;
  if (hops > 5) return cb(new Error("demasiadas redirecciones"));
  var u;
  try { u = new urlmod.URL(url); } catch (e) { return cb(new Error("URL no válida")); }
  if (u.protocol !== "http:" && u.protocol !== "https:") return cb(new Error("solo se aceptan URLs http/https"));
  var mod = u.protocol === "https:" ? https : http;
  var req = mod.get(u, {
    headers: { "User-Agent": "LuaTV", "Accept-Encoding": "gzip" },
    rejectUnauthorized: process.env.XUPER_INSECURE_TLS !== "1",
    timeout: 30000
  }, function (res) {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      return download(new urlmod.URL(res.headers.location, u).toString(), cb, hops + 1);
    }
    if (res.statusCode !== 200) { res.resume(); return cb(new Error("el servidor respondió " + res.statusCode)); }
    var chunks = [], size = 0, done = false;
    res.on("data", function (c) {
      size += c.length;
      if (size > MAX_BYTES) { done = true; req.destroy(); return cb(new Error("la guía es demasiado grande")); }
      chunks.push(c);
    });
    res.on("end", function () {
      if (done) return;
      var buf = Buffer.concat(chunks);
      if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        zlib.gunzip(buf, { maxOutputLength: MAX_BYTES * 4 }, function (err, out) {
          if (err) return cb(new Error("no se pudo descomprimir la guía"));
          cb(null, out.toString("utf8"));
        });
      } else cb(null, buf.toString("utf8"));
    });
    res.on("error", function (e) { if (!done) { done = true; cb(e); } });
  });
  req.on("timeout", function () { req.destroy(new Error("tiempo de espera agotado")); });
  req.on("error", function (e) { cb(e); });
}

function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
    .replace(/&amp;/g, "&").trim();
}
function attr(tag, name) {
  var m = new RegExp("\\s" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')").exec(tag);
  return m ? decode(m[2] != null ? m[2] : m[3]) : "";
}
/** "20261204183000 +0100" -> ms */
function xmltvTime(s) {
  var m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2})?:?(\d{2})?/.exec(String(s || "").trim());
  if (!m) return 0;
  var t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (m[7]) { var sign = m[7][0] === "-" ? -1 : 1; t -= sign * (Math.abs(+m[7]) * 60 + +(m[8] || 0)) * 60000; }
  return t;
}
function norm(s) {
  s = String(s || "").toLowerCase();
  if (s.normalize) s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return s.replace(/\.(?:[a-z]{2}|com)$/, "")              // ids estilo "canal13.cl"
    .replace(/\b(?:fhd|uhd|hd|sd|4k|hevc|h265|720p|1080p|480p|\d{3,4}p)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

function parse(xml) {
  var now = Date.now(), from = now - 2 * 3600 * 1000, to = now + 30 * 3600 * 1000;
  var names = Object.create(null);   // nombre normalizado -> id
  var progs = Object.create(null);   // id -> [{t,s,e,d}]
  var re = /<channel\b([^>]*)>([\s\S]*?)<\/channel>/g, m;
  while ((m = re.exec(xml))) {
    var id = attr(m[1], "id");
    if (!id) continue;
    var key = norm(id); if (key && !names[key]) names[key] = id;
    var dn = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g, d;
    while ((d = dn.exec(m[2]))) { var k = norm(decode(d[1])); if (k && !names[k]) names[k] = id; }
  }
  var pr = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  while ((m = pr.exec(xml))) {
    var s = xmltvTime(attr(m[1], "start")), e = xmltvTime(attr(m[1], "stop"));
    if (!s || (e && e < from) || s > to) continue;
    var ch = attr(m[1], "channel");
    if (!ch) continue;
    var tm = /<title\b[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    var ds = /<desc\b[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
    var cat = /<category\b[^>]*>([\s\S]*?)<\/category>/.exec(m[2]);
    (progs[ch] || (progs[ch] = [])).push({
      t: tm ? decode(tm[1]) : "", s: s, e: e || 0,
      d: ds ? decode(ds[1]).slice(0, 400) : "", c: cat ? decode(cat[1]) : ""
    });
  }
  var count = 0;
  for (var id2 in progs) {
    var list = progs[id2];
    list.sort(function (a, b) { return a.s - b.s; });
    for (var i = 0; i < list.length; i++) if (!list[i].e && list[i + 1]) list[i].e = list[i + 1].s;
    count += list.length;
  }
  return { names: names, progs: progs, count: count };
}

function load(url, cb) {
  var c = cache[url];
  if (c && c.data && Date.now() - c.at < TTL) return cb(null, c.data);
  if (c && c.loading) { c.loading.push(cb); return; }
  c = cache[url] = { at: 0, data: c && c.data, loading: [cb] };
  var finish = function (err, data) {
    var cbs = c.loading; c.loading = null;
    if (data) { c.data = data; c.at = Date.now(); }
    cbs.forEach(function (f) { try { f(data ? null : err, data || c.data); } catch (e) {} });
  };
  // Copia en disco para no bajar la guía en cada arranque
  var file = cacheFile(url);
  fs.stat(file, function (err, st) {
    if (!err && Date.now() - st.mtimeMs < TTL) {
      return fs.readFile(file, "utf8", function (e2, xml) {
        if (e2) return fetchIt();
        finish(null, parse(xml));
      });
    }
    fetchIt();
  });
  function fetchIt() {
    download(url, function (err, xml) {
      if (err) return finish(err);
      if (!/<tv\b/i.test(xml.slice(0, 4096))) return finish(new Error("el archivo no parece una guía XMLTV"));
      fs.writeFile(file, xml, function () {});
      finish(null, parse(xml));
    });
  }
}

function lookup(data, name, tvgId) {
  if (tvgId && data.progs[tvgId]) return tvgId;
  var k = norm(name);
  if (!k) return "";
  if (data.names[k]) return data.names[k];
  // "Canal 13 Chile" vs "Canal 13": probar sin el último término
  var parts = String(name).split(/\s+/);
  while (parts.length > 1) {
    parts.pop();
    var k2 = norm(parts.join(" "));
    if (k2.length >= 4 && data.names[k2]) return data.names[k2];
  }
  return "";
}

function init(service) {
  service.register("epg", function (msg) {
    var p = msg.payload || {};
    var url = String(p.url || "").trim();
    if (!url) return msg.respond({ returnValue: false, errorText: "Sin guía configurada" });
    load(url, function (err, data) {
      if (!data) return msg.respond({ returnValue: false, errorText: err && err.message || "no se pudo leer la guía" });
      var now = Date.now(), out = {}, matched = 0;
      var names = Array.isArray(p.names) ? p.names.slice(0, 3000) : [];
      var ids = p.ids || {};
      var limit = Math.max(1, Math.min(24, p.limit | 0 || 6));
      names.forEach(function (n) {
        var id = lookup(data, n, ids[n]);
        if (!id) return;
        var list = data.progs[id] || [], res = [];
        for (var i = 0; i < list.length && res.length < limit; i++) {
          if (list[i].e && list[i].e <= now) continue;
          res.push(list[i]);
        }
        if (res.length) { out[n] = res; matched++; }
      });
      msg.respond({ returnValue: true, channels: out, matched: matched, total: data.count, stale: !!err });
    });
  });
}

module.exports = { init: init, _parse: parse, _norm: norm, _time: xmltvTime };
