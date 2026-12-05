"use strict";
/* Radio en vivo: emisoras de Radio Browser (radio-browser.info), un directorio
   público y gratuito, sin claves. Basado en service/radio.js de la v2.2.0 del
   proyecto original (Jeremy200045/XuperTV-webOS-Desktop, MIT).

   Normas del servicio: identificarse con el nombre de la app (User-Agent) y
   avisar cuando se escucha una emisora (radioClick), que alimenta su ranking.

   - radioStations {country, name?, uuids?}: emisoras de un país (código ISO de
     2 letras) que pasaron su última comprobación, ordenadas por escuchas; con
     name, búsqueda por nombre en ese país; con uuids, emisoras concretas ("Mis
     radios", de cualquier país).
   - Las direcciones se resuelven con dnsx, como el portal.
   - A diferencia del original, las señales HTTP no pasan por el proxy: la
     página es file:// y su CSP permite audio por http:. */
const https = require("https");
const dnsx = require("./dnsx");

const MIRRORS = ["de1.api.radio-browser.info", "de2.api.radio-browser.info", "all.api.radio-browser.info"];
const CACHE_MS = 30 * 60 * 1000;
const cache = {};
let userAgent = "LuaTV";

function getJson(path, done) {
  let i = 0;
  function next(lastErr) {
    if (i >= MIRRORS.length) return done(lastErr || new Error("Radio Browser no respondió"));
    const host = MIRRORS[i++];
    dnsx.prepare({
      hostname: host, port: 443, path, method: "GET", protocol: "https:",
      headers: { "User-Agent": userAgent, Accept: "application/json" }
    }, function (perr, options) {
      if (perr) return next(perr);
      options.rejectUnauthorized = process.env.XUPER_INSECURE_TLS !== "1";
      let finished = false;
      const req = https.request(options, function (res) {
        const parts = [];
        let size = 0;
        res.on("data", function (c) {
          size += c.length;
          if (size > 8 * 1024 * 1024) { try { req.destroy(); } catch (_) {} return; }
          parts.push(c);
        });
        res.on("end", function () {
          if (finished) return;
          finished = true;
          if (res.statusCode !== 200) return next(new Error(host + ": HTTP " + res.statusCode));
          try { done(null, JSON.parse(Buffer.concat(parts).toString("utf8"))); }
          catch (_) { next(new Error(host + ": respuesta no válida")); }
        });
      });
      req.setTimeout(9000, function () { try { req.destroy(new Error(host + ": tiempo agotado")); } catch (_) {} });
      req.on("error", function (err) { if (!finished) { finished = true; next(err); } });
      req.end();
    });
  }
  next(null);
}

function cleanUrl(u) {
  u = String(u || "").trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : "";
}

function normalize(list) {
  const out = [], seen = {};
  (Array.isArray(list) ? list : []).forEach(function (s) {
    s = s || {};
    if (Number(s.lastcheckok) !== 1) return;
    const url = cleanUrl(s.url_resolved || s.url);
    const name = String(s.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!url || !name) return;
    const key = name.toLowerCase() + "|" + url;
    if (seen[key]) return;
    seen[key] = true;
    out.push({
      id: String(s.stationuuid || "").replace(/[^a-f0-9-]/gi, ""),
      name,
      stream: url,
      hls: Number(s.hls) === 1 || /\.m3u8(\?|$)/i.test(url),
      logo: cleanUrl(s.favicon),
      tags: String(s.tags || "").split(",").map(t => t.trim()).filter(Boolean).slice(0, 4).join(", "),
      city: String(s.state || "").slice(0, 60),
      country: String(s.countrycode || "").slice(0, 2),
      codec: String(s.codec || "").slice(0, 12),
      bitrate: Number(s.bitrate) || 0,
      clicks: Number(s.clickcount) || 0
    });
  });
  return out;
}

function stations(p, done) {
  p = p || {};
  const country = String(p.country || "AR").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2) || "AR";
  const name = String(p.name || "").replace(/[^\p{L}\p{N} .&'-]/gu, "").trim().slice(0, 60);
  const uuids = String(p.uuids || "").split(",").map(u => u.replace(/[^a-f0-9-]/gi, "")).filter(Boolean).slice(0, 100).join(",");
  const key = uuids ? "ids|" + uuids : country + "|" + name.toLowerCase();
  const hit = cache[key];
  if (hit && Date.now() - hit.at < CACHE_MS) return done(null, { country, stations: hit.stations, cached: true });
  const path = uuids
    ? "/json/stations/byuuid?uuids=" + uuids
    : "/json/stations/search?countrycode=" + country + "&hidebroken=true&order=clickcount&reverse=true&limit=" + (name ? 120 : 300) +
      (name ? "&name=" + encodeURIComponent(name) : "");
  getJson(path, function (err, list) {
    if (err) return done(err);
    const result = normalize(list);
    cache[key] = { at: Date.now(), stations: result };
    done(null, { country, stations: result });
  });
}

function init(service, version) {
  userAgent = "LuaTV" + (version ? "/" + version : "");
  service.register("radioStations", function (msg) {
    stations(msg.payload, function (err, res) {
      if (err) return msg.respond({ returnValue: false, errorText: err.message || String(err) });
      res.returnValue = true;
      msg.respond(res);
    });
  });
  service.register("radioClick", function (msg) {
    const id = String(msg.payload && msg.payload.id || "").replace(/[^a-f0-9-]/gi, "");
    if (!id) return msg.respond({ returnValue: true, ok: false });
    getJson("/json/url/" + id, function (err) { msg.respond({ returnValue: true, ok: !err }); });
  });
}

module.exports = { init, _normalize: normalize };
