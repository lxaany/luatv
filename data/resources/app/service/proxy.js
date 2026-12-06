"use strict";
var http = require("http"),
  https = require("https"),
  crypto = require("crypto"),
  urlmod = require("url"),
  tsIndexer = require("./ts-indexer"),
  dnsx = require("./dnsx"),
  upstream = require("./upstream"),
  MAX_TOKENS = 6,
  tokens = {},
  order = [],
  subtitleTokens = {},
  subtitleOrder = [],
  MAX_SUBTITLES = 12,
  server = null,
  port = 0,
  httpAgent = new http.Agent({
    keepAlive: !0,
    maxSockets: 48,
    maxFreeSockets: 16,
    keepAliveMsecs: 20e3,
  }),
  httpsAgent = new https.Agent({
    keepAlive: !0,
    maxSockets: 48,
    maxFreeSockets: 16,
    keepAliveMsecs: 20e3,
    rejectUnauthorized: process.env.XUPER_INSECURE_TLS!=="1",
  }),
  activeTokens = { live: null, vod: null },
  activeUpstreams = [],
  TS_PACKET_BYTES = 188,
  HLS_SEGMENT_SECONDS = 10,
  /* Contadores de diagnóstico: permiten saber desde la app si los cortes son
     de red (errores/timeouts del CDN) o del reproductor (sin errores aquí). */
  stats = {
    reqs: 0,
    errors: 0,
    timeouts: 0,
    badStatus: 0,
    lastError: "",
    lastStatus: 0,
    lastAt: 0,
  };

function destroyConnection(e) {
  if (e) {
    if (e.up) {
      try {
        e.up.unpipe();
      } catch (e) {}
      try {
        "function" == typeof e.up.destroy && e.up.destroy();
      } catch (e) {}
      try {
        e.up.socket && e.up.socket.destroy();
      } catch (e) {}
      e.up = null;
    }
    try {
      e.upstream && e.upstream.abort();
    } catch (e) {}
    try {
      e.upstream && e.upstream.socket && e.upstream.socket.destroy();
    } catch (e) {}
    try {
      e.res && !e.res.finished && e.res.destroy();
    } catch (e) {}
    ((e.upstream = null), (e.res = null), (e.req = null));
  }
}
function killActiveStreams(keep) {
  if ("function" == typeof keep) {
    var rest = [];
    for (var i = 0; i < activeUpstreams.length; i++)
      keep(activeUpstreams[i]) ? rest.push(activeUpstreams[i]) : destroyConnection(activeUpstreams[i]);
    activeUpstreams = rest;
    return;
  }
  for (; activeUpstreams.length > 0;) {
    destroyConnection(activeUpstreams.shift());
  }
}
function remember(e, t) {
  for (tokens[e] = t, order.push(e); order.length > MAX_TOKENS;) {
    var r = order.shift();
    r && delete tokens[r];
  }
}
function isCacheFlyIp(e) {
  return (
    !!e &&
    (/^66\.225\./.test(e) || /^205\.234\./.test(e) || /^167\.99\./.test(e))
  );
}
function resolveHostIp(e, t) {
  if (!e) return t("");
  if (e.resolvedIp && dnsx.isIpv4(e.resolvedIp)) return t(e.resolvedIp);
  var r = urlmod.parse(e.url || "").hostname;
  if (!r || dnsx.isIpv4(r)) return ((e.resolvedIp = r || ""), t(e.resolvedIp));
  var n = dnsx.cached(r);
  if (n && n.ips && n.ips.length)
    return ((e.resolvedIp = dnsx.dial(r, n.ips)), t(e.resolvedIp));
  dnsx.resolve(r, function (n, o) {
    (!n && o && o.ips && o.ips.length
      ? (e.resolvedIp = dnsx.dial(r, o.ips))
      : (e.resolvedIp = r),
      t(e.resolvedIp));
  });
}
function normalizeBackups(e) {
  var t = [];
  if (!Array.isArray(e)) return t;
  for (var r = 0; r < e.length; r++) {
    var n = e[r];
    n &&
      ("string" == typeof n
        ? t.push({ url: n, headers: null })
        : n.url && t.push({ url: n.url, headers: n.headers || null }));
  }
  return t;
}
function add(e, t, r, n, o, live, is247) {
  var s = crypto.randomBytes(12).toString("hex"),
    a = {
      url: e,
      backupUrls: normalizeBackups(o),
      backupIndex: 0,
      headers: t || {},
      duration: Number(r) || 0,
      contentLength: 0,
      lengthWaiters: null,
      resolvedIp: n || "",
      /* TV en vivo: sus segmentos se piden de nuevo cada pocos segundos y el
         CDN a veces cierra el socket justo al reutilizarlo (ECONNRESET). */
      isLive: !!live,
      is247: !!is247,
      manifestCount: 0,
      at: Date.now(),
    };
  remember(s, a);
  var i = urlmod.parse(e || "");
  /* El CDN de VOD (CacheFly) presenta un certificado de *.cachefly.net: con la
     verificación TLS activa el primer pedido fallaba dos veces (~0,6 s perdidos
     en cada reproducción) antes de pasar al SNI camuflado. Se usa desde el inicio. */
  !live && isCacheFlyHost(i.hostname, a.resolvedIp) && (a._maskSni = !0);
  if (i.hostname && !dnsx.isIpv4(i.hostname) && !a.resolvedIp) {
    var l = dnsx.cached(i.hostname);
    (l &&
      l.ips &&
      l.ips.length &&
      (a.resolvedIp = dnsx.dial(i.hostname, l.ips)),
      dnsx.resolve(i.hostname, function (e, t) {
        !e &&
          t &&
          t.ips &&
          t.ips.length &&
          (a.resolvedIp = dnsx.dial(i.hostname, t.ips));
        live || warmSockets(a);
      }));
  }
  live || warmSockets(a);
  live || dropOtherBlocks(a);
  live || -1 !== String(e || "").indexOf(".m3u8") || loadTail(a);
  return s;
}
/* Conexiones de reserva para VOD. El CDN está lejos (~160 ms de ida y vuelta):
   una conexión nueva (TCP + TLS + pedido) tarda ~450 ms y una ya abierta ~160 ms.
   ffmpeg corta la descarga en cada salto (con -ss hace 10-13 pedidos con Range
   antes del primer cuadro) y eso destruye el socket, así que cada pedido pagaba
   la conexión completa. Se mantienen sockets abiertos en el pool del agente con
   pedidos mínimos (bytes=0-0); se rellenan cuando el pool queda vacío. */
var WARM_SOCKETS = 4;
function warmSockets(e) {
  if (!e || e.isLive || e._warming || !/^https?:\/\//i.test(e.url || "")) return;
  if (Date.now() - (e.lastUse || e.at || 0) > 120e3) return;
  var m = mediaRequest(e, "GET", { Range: "bytes=0-0" }),
    ag = m.options.agent;
  if (ag !== httpsAgent && ag !== httpAgent) return;
  if (!dnsx.isIpv4(m.options.hostname)) return;
  var free = (ag.freeSockets && ag.freeSockets[ag.getName(m.options)]) || [];
  if (free.length > 0) return;
  e._warming = WARM_SOCKETS;
  for (var k = 0; k < WARM_SOCKETS; k++)
    (function () {
      var done = !1,
        fin = function () {
          done || ((done = !0), e._warming--);
        },
        q;
      try {
        q = (m.secure ? https : http).request(m.options, function (res) {
          (res.on("end", fin), res.on("error", fin), res.on("close", fin), res.resume());
        });
      } catch (x) {
        return fin();
      }
      (q.setTimeout(8e3, function () {
        try {
          q.destroy();
        } catch (x) {}
      }),
        q.on("error", fin),
        q.on("close", fin),
        q.end());
    })();
}
function addSubtitle(e) {
  var t = crypto.randomBytes(12).toString("hex");
  for (
    subtitleTokens[t] = { url: e, at: Date.now() }, subtitleOrder.push(t);
    subtitleOrder.length > MAX_SUBTITLES;
  ) {
    var r = subtitleOrder.shift();
    r && delete subtitleTokens[r];
  }
  return baseUrl() + "/sub/" + t + ".srt";
}
function sendSubtitle(e, t, r) {
  resolveHostIp(r, function (e) {
    var n = urlmod.parse(r.url || ""),
      o = "https:" === n.protocol,
      s = n.hostname,
      a = e || s,
      i = o ? 443 : 80,
      l = n.port || i,
      u = {
        hostname: a,
        host: a,
        servername: s,
        rejectUnauthorized: process.env.XUPER_INSECURE_TLS!=="1",
        port: l,
        path: n.path,
        method: "GET",
        headers: {
          "User-Agent": "Ranger/4.9.4-17294ac0",
          Accept: "*/*",
          Host: n.host || s + (l !== i ? ":" + l : ""),
        },
        agent: upstream.agentFor(o, a, l) || (o ? httpsAgent : httpAgent),
      },
      c = !1,
      p = (o ? https : http).request(u, function (e) {
        var r = [];
        (e.on("data", function (e) {
          r.push(e);
        }),
          e.on("end", function () {
            if (!c) {
              var n = Buffer.concat(r),
                o = e.statusCode >= 200 && e.statusCode < 300;
              (t.writeHead(o ? 200 : 502, {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Length": n.length,
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "private, max-age=300",
              }),
                t.end(n));
            }
          }));
      });
    (p.setTimeout(2e4, function () {
      try {
        p.abort();
      } catch (e) {}
    }),
      p.on("error", function () {
        if (!c) {
          c = !0;
          try {
            (t.writeHead(502, {
              "Content-Type": "text/plain",
              "Access-Control-Allow-Origin": "*",
            }),
              t.end("subtitle upstream error"));
          } catch (e) {}
        }
      }),
      p.end());
  });
}
function isCacheFlyHost(e, t) {
  return (
    !!isCacheFlyIp(t) ||
    /swzablvpm|kyalbhxgw|m3x8o50te|qnrgmzpcw|faolmbghu/i.test(String(e || ""))
  );
}
function mediaRequest(e, t, r, n) {
  var o = urlmod.parse(e.url || ""),
    s = o.hostname,
    a = n || e.resolvedIp;
  if (!a && s) {
    var i = dnsx.cached(s);
    i &&
      i.ips &&
      i.ips.length &&
      ((a = dnsx.dial(s, i.ips)), (e.resolvedIp = a));
  }
  a || (a = s);
  var l = "https:" === o.protocol,
    u = !(!e._maskSni || !isCacheFlyHost(s, a));
  u && (l = !0);
  var c,
    p = {};
  for (c in e.headers)
    Object.prototype.hasOwnProperty.call(e.headers, c) && (p[c] = e.headers[c]);
  for (c in r || {})
    Object.prototype.hasOwnProperty.call(r, c) && (p[c] = r[c]);
  var d = l ? 443 : 80,
    h = u && "80" === o.port ? 443 : o.port || d;
  p.Host = o.host || s + (h !== d ? ":" + h : "");
  if (!p["Accept-Encoding"] && !p["accept-encoding"]) p["Accept-Encoding"] = "identity";
  if (!p["User-Agent"] && !p["user-agent"]) p["User-Agent"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
  var ag = upstream.agentFor(l, a, h);
  /* Mantener el pool moderado de la ruta directa de 2.2.45: evita crear un
     socket por cada segmento HLS sin almacenar segmentos ni alterar sus
     timestamps. Los reintentos de red siguen bajo control de forward(). */
  ag || (ag = l ? httpsAgent : httpAgent);
  return {
    secure: l,
    options: {
      hostname: a,
      host: a,
      servername: u ? "cachefly.net" : s,
      rejectUnauthorized: process.env.XUPER_INSECURE_TLS!=="1",
      port: h,
      path: o.path,
      method: t,
      headers: p,
      agent: ag,
    },
  };
}
function sourceLength(e, t) {
  if (e.contentLength > 0) return t(null, e.contentLength);
  e.lengthWaiters
    ? e.lengthWaiters.push(t)
    : ((e.lengthWaiters = [t]),
      resolveHostIp(e, function (t) {
        var r = mediaRequest(e, "GET", { Range: "bytes=0-0" }, t),
          n = (r.secure ? https : http).request(r.options, function (t) {
            var r = /\/(\d+)$/.exec(String(t.headers["content-range"] || "")),
              n = r
                ? parseInt(r[1], 10)
                : parseInt(t.headers["content-length"], 10);
            t.resume();
            var o = e.lengthWaiters || [];
            ((e.lengthWaiters = null), n > 0 && (e.contentLength = n));
            for (var s = 0; s < o.length; s++)
              o[s](n > 0 ? null : new Error("el CDN no informó el tamaño"), n);
          });
        (n.setTimeout(15e3, function () {
          try {
            n.abort();
          } catch (e) {}
        }),
          n.on("error", function (t) {
            var r = e.lengthWaiters || [];
            e.lengthWaiters = null;
            for (var n = 0; n < r.length; n++) r[n](t);
          }),
          n.end());
      }));
}
function readRange(e, t, r, n) {
  resolveHostIp(e, function (o) {
    var s = mediaRequest(e, "GET", { Range: "bytes=" + t + "-" + r }, o),
      a = (s.secure ? https : http).request(s.options, function (e) {
        var t = [];
        (e.on("data", function (e) {
          t.push(e);
        }),
          e.on("end", function () {
            n(
              e.statusCode >= 200 && e.statusCode < 300
                ? null
                : new Error("rango rechazado"),
              Buffer.concat(t)
            );
          }));
      });
    (a.setTimeout(25e3, function () {
      try {
        a.abort();
      } catch (e) {}
    }),
      a.on("error", function (e) {
        n(e);
      }),
      a.end());
  });
}
/* Cola del archivo en memoria. Con -ss sobre MPEG-TS por HTTP, ffmpeg busca el
   último timestamp en cada salto: retrocede desde el final duplicando el paso y
   después avanza paquete por paquete, con un pedido nuevo cada pocos KB. Son
   ~20 pedidos (~4 s con el CDN a 160 ms) dentro del último MB, idénticos en cada
   salto. Se baja una vez el último tramo y esos pedidos se responden de acá. */
var TAIL_BYTES = 2 * 1024 * 1024;
function loadTail(e) {
  if (e.tail || e.tailWaiting || (e.tailFailedAt && Date.now() - e.tailFailedAt < 60e3)) return;
  e.tailWaiting = !0;
  var fin = function (err, val) {
    ((e.tailWaiting = !1), err ? (e.tailFailedAt = Date.now()) : (e.tail = val));
    // con la cola lista se prepara el localizador de saltos (PTS inicial y duración)
    err || ensureLocInfo(e, function () {});
  };
  /* Rango de sufijo: trae la cola y el tamaño del archivo en un solo pedido. */
  resolveHostIp(e, function (ip) {
    var m = mediaRequest(e, "GET", { Range: "bytes=-" + TAIL_BYTES }, ip),
      q = (m.secure ? https : http).request(m.options, function (o) {
        var cr = /^bytes (\d+)-(\d+)\/(\d+)\s*$/.exec(String(o.headers["content-range"] || "").trim());
        if (206 !== o.statusCode || !cr) return (o.resume(), fin(new Error("sin rango de sufijo")));
        var from = parseInt(cr[1], 10),
          size = parseInt(cr[3], 10),
          chunks = [];
        size > 0 && !(e.contentLength > 0) && (e.contentLength = size);
        o.on("data", function (d) {
          chunks.push(d);
        });
        o.on("end", function () {
          var buf = Buffer.concat(chunks);
          if (!(size > 8 * TAIL_BYTES) || buf.length !== size - from) return fin(new Error("cola incompleta"));
          fin(null, { start: from, size: size, buf: buf });
        });
        o.on("error", fin);
      });
    q.setTimeout(2e4, function () {
      try {
        q.destroy(new Error("timeout"));
      } catch (x) {}
    });
    q.on("error", fin);
    q.end();
  });
}
function serveFromTail(e, t, r) {
  var c = r.tail;
  if (!c || "GET" !== e.method) return !1;
  var m = /^bytes=(\d+)-(\d*)$/.exec(String(e.headers.range || "").trim());
  if (!m) return !1;
  var from = parseInt(m[1], 10),
    to = m[2] ? Math.min(parseInt(m[2], 10), c.size - 1) : c.size - 1;
  if (from < c.start || from >= c.size || to < from) return !1;
  var part = c.buf.subarray(from - c.start, to - c.start + 1);
  try {
    (t.writeHead(206, {
      "Content-Type": "video/mp2t",
      "Content-Length": part.length,
      "Content-Range": "bytes " + from + "-" + to + "/" + c.size,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    }),
      t.end(part));
  } catch (x) {}
  return !0;
}
/* Caché de bloques para los saltos. Al buscar con -ss, ffmpeg hace una búsqueda
   binaria con pedidos con Range y a veces degenera: ~40 pedidos que retroceden de a
   188 bytes alrededor del mismo punto (~0,2 s cada uno, saltos de ~10 s). Cada
   pedido nuevo se baja desde el múltiplo de 64 KB anterior y se guardan hasta 1 MB
   por tramo; los pedidos que caen dentro de un tramo ya bajado se responden de
   memoria y, si ffmpeg sigue leyendo, se continúa desde el CDN. Ante cualquier
   error antes de mandar cabeceras se usa forward() con todos sus reintentos. */
var BLOCK_ALIGN = 64 * 1024,
  BLOCK_SEG_MAX = 1024 * 1024,
  BLOCK_ENTRY_MAX = 24 * 1024 * 1024;
function sendStatus(t, code) {
  try {
    (t.writeHead(code, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" }), t.end(String(code)));
  } catch (x) {}
}
function blockBytes(e) {
  for (var n = 0, i = 0; i < (e.blocks || []).length; i++) n += e.blocks[i].len;
  return n;
}
function trimBlocks(e) {
  if (!e.blocks) return;
  for (var total = blockBytes(e); total > BLOCK_ENTRY_MAX && e.blocks.length > 1; ) {
    for (var old = 0, i = 1; i < e.blocks.length; i++)
      e.blocks[i].at < e.blocks[old].at && !e.blocks[old].filling && (old = i);
    if (e.blocks[old].filling) break;
    total -= e.blocks[old].len;
    e.blocks.splice(old, 1);
  }
}
function dropOtherBlocks(keep) {
  for (var k in tokens)
    if (Object.prototype.hasOwnProperty.call(tokens, k) && tokens[k] !== keep && tokens[k])
      ((tokens[k].blocks = null), (tokens[k].tail = null));
}
function findBlock(e, pos) {
  for (var i = 0; i < (e.blocks || []).length; i++) {
    var b = e.blocks[i];
    if (pos >= b.start && pos < b.start + b.len) return b;
  }
  return null;
}
function blockSize(e) {
  return e.contentLength > 0 ? e.contentLength : e.tail ? e.tail.size : 0;
}
/* Pide al CDN desde "from" hasta "to" y entrega al cliente desde "sendFrom".
   seg: tramo al que se agregan los datos (o null para crear uno en "from"). */
function blockUpstream(e, t, r, n, from, to, sendFrom, seg, headersSent, u) {
  var m = mediaRequest(r, "GET", { Range: "bytes=" + from + "-" + (to >= 0 ? to : "") }),
    done = !1,
    q;
  function bail(err) {
    if (done) return;
    done = !0;
    seg && (seg.filling = !1);
    if (t.destroyed || t.writableEnded || e.aborted) return;
    if (!headersSent && !t.headersSent) {
      // un archivo virtual (?o=) no puede ir por forward(): el relay prueba otro plan
      if (null != e._vo) return sendStatus(t, 502);
      return ((e._noBlocks = !0), forward(e, t, r, n));
    }
    try {
      t.destroy();
    } catch (x) {}
  }
  try {
    q = (m.secure ? https : http).request(m.options, function (o) {
      u.up = o;
      // con respuesta, sin límite de inactividad: ffmpeg frena cuando el búfer está lleno
      try {
        (q.setTimeout(0), q.socket && q.socket.setTimeout(0));
      } catch (x) {}
      if (206 !== o.statusCode) {
        // CDN que redirige o ignora Range: se deja el camino de siempre para esta película
        r._blocksOff = !0;
        o.resume();
        return bail(new Error("estado " + o.statusCode));
      }
      var cr = /\/(\d+)\s*$/.exec(String(o.headers["content-range"] || "")),
        size = cr ? parseInt(cr[1], 10) : 0;
      size > 0 && !(r.contentLength > 0) && (r.contentLength = size);
      size = size || blockSize(r);
      var end = to >= 0 ? to : size - 1;
      if (!headersSent) {
        if (!(size > 0)) {
          o.resume();
          return bail(new Error("sin tamaño"));
        }
        try {
          t.writeHead(206, {
            "Content-Type": "video/mp2t",
            "Content-Length": end - sendFrom + 1,
            "Content-Range": "bytes " + (sendFrom - (e._vo || 0)) + "-" + (end - (e._vo || 0)) + "/" + (size - (e._vo || 0)),
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-cache",
            "Access-Control-Allow-Origin": "*",
          });
        } catch (x) {
          o.resume();
          return bail(x);
        }
        headersSent = !0;
      }
      seg ||
        ((seg = { start: from, len: 0, chunks: [], buf: null, at: Date.now(), filling: !0 }),
        (r.blocks = r.blocks || []).push(seg),
        trimBlocks(r));
      seg.filling = !0;
      var pos = from;
      o.on("data", function (d) {
        if (done || t.destroyed) return;
        var room = BLOCK_SEG_MAX - seg.len;
        if (seg.filling && room > 0 && pos === seg.start + seg.len) {
          var piece = d.length > room ? d.subarray(0, room) : d;
          seg.chunks.push(Buffer.from(piece));
          seg.len += piece.length;
          seg.buf = null;
          seg.len >= BLOCK_SEG_MAX && (seg.filling = !1);
        }
        var out = d;
        if (pos + d.length <= sendFrom) out = null;
        else if (pos < sendFrom) out = d.subarray(sendFrom - pos);
        pos += d.length;
        if (out && out.length && !t.write(out)) {
          o.pause();
          t.once("drain", function () {
            try {
              o.resume();
            } catch (x) {}
          });
        }
      });
      o.on("end", function () {
        if (done) return;
        done = !0;
        seg.filling = !1;
        try {
          t.end();
        } catch (x) {}
      });
      o.on("error", function (err) {
        bail(err);
      });
    });
  } catch (x) {
    return bail(x);
  }
  u.upstream = q;
  q.setTimeout(15e3, function () {
    try {
      q.destroy(new Error("timeout"));
    } catch (x) {}
  });
  q.on("error", function (err) {
    bail(err);
  });
  q.end();
  warmSockets(r);
}
function serveFromBlocks(e, t, r, n) {
  if ("GET" !== e.method || e._noBlocks || r._blocksOff) return !1;
  var vo = e._vo || 0,
    m = /^bytes=(\d+)-(\d*)$/.exec(String(e.headers.range || (null != e._vo ? "bytes=0-" : "")).trim());
  if (!m) return !1;
  var pos = vo + parseInt(m[1], 10),
    to = m[2] ? vo + parseInt(m[2], 10) : -1,
    size = blockSize(r);
  if (size > 0 && (pos >= size || (to >= 0 && to < pos))) return !1;
  size > 0 && to >= size && (to = size - 1);
  var u = { upstream: null, res: t, req: e, up: null, token: n, live: !1 };
  activeUpstreams.push(u);
  var cleanup = function () {
    var i = activeUpstreams.indexOf(u);
    -1 !== i && activeUpstreams.splice(i, 1);
    // terminado bien: el socket vuelve al pool; cortado a mitad: se destruye
    t.writableFinished ? ((u.up = null), (u.upstream = null)) : destroyConnection(u);
  };
  t.on("close", cleanup);
  e.on("aborted", cleanup);
  var b = size > 0 ? findBlock(r, pos) : null;
  if (!b) {
    var from = Math.max(0, pos - (pos % BLOCK_ALIGN));
    blockUpstream(e, t, r, n, from, to, pos, null, !1, u);
    return !0;
  }
  b.at = Date.now();
  b.buf || ((b.buf = Buffer.concat(b.chunks, b.len)), (b.chunks = [b.buf]));
  var end = to >= 0 ? to : size - 1,
    have = b.start + b.len - 1,
    part = b.buf.subarray(pos - b.start, Math.min(have, end) - b.start + 1);
  try {
    t.writeHead(206, {
      "Content-Type": "video/mp2t",
      "Content-Length": end - pos + 1,
      "Content-Range": "bytes " + (pos - (e._vo || 0)) + "-" + (end - (e._vo || 0)) + "/" + (size - (e._vo || 0)),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache",
      "Access-Control-Allow-Origin": "*",
    });
  } catch (x) {
    cleanup();
    return !0;
  }
  if (have >= end) {
    t.end(part);
    return !0;
  }
  var cont = function () {
    if (t.destroyed || t.finished) return;
    // si el tramo todavía se está llenando con otro pedido, se crea uno nuevo
    blockUpstream(e, t, r, n, have + 1, to, have + 1, b.filling ? null : b, !0, u);
  };
  t.write(part) ? cont() : t.once("drain", cont);
  return !0;
}
/* Localizador de saltos. En vez de dejar que ffmpeg busque con -ss (búsqueda
   binaria con un pedido en serie por paso, hasta ~20 pasos a ~0,2 s), el proxy
   lee los timestamps del TS y encuentra el byte del segundo pedido por
   interpolación (2-4 lecturas de 192 KB, que quedan en el caché de bloques).
   El relay le da a ffmpeg el archivo desde ese byte (/stream.ts?o=<byte>, un
   archivo virtual que empieza ahí) con -seekable 0 y un -ss corto. */
var PTS_WRAP = 8589934592,
  LOCATE_READ = 348 * 188;
function tsPts(b, q) {
  return 536870912 * (14 & b[q]) + 4194304 * b[q + 1] + 16384 * (254 & b[q + 2]) + 128 * b[q + 3] + (254 & b[q + 4]) / 2;
}
/* Primer (o último) PTS de video del búfer: { pts, off } con off = inicio del paquete. */
function videoPts(b, last) {
  var s = -1;
  for (var i = 0; i + 376 < b.length && i < 188 * 4; i++)
    if (71 === b[i] && 71 === b[i + 188] && 71 === b[i + 376]) {
      s = i;
      break;
    }
  if (s < 0) return null;
  var found = null;
  for (var p = s; p + 188 <= b.length; p += 188) {
    if (71 !== b[p]) continue;
    if (!(64 & b[p + 1])) continue;
    var afc = (b[p + 3] >> 4) & 3;
    if (0 === afc || 2 === afc) continue;
    var q = p + 4 + (3 === afc ? 1 + b[p + 4] : 0);
    if (q + 14 > p + 188) continue;
    if (0 !== b[q] || 0 !== b[q + 1] || 1 !== b[q + 2] || 224 !== (240 & b[q + 3]) || !(128 & b[q + 7])) continue;
    found = { pts: tsPts(b, q + 9), off: p };
    if (!last) return found;
  }
  return found;
}
function ptsDelta(a, b) {
  var d = a - b;
  return d < -PTS_WRAP / 2 ? d + PTS_WRAP : d > PTS_WRAP / 2 ? d - PTS_WRAP : d;
}
function readCached(e, from, len, cb) {
  var size = blockSize(e);
  size > 0 && from + len > size && (len = size - from);
  var b = findBlock(e, from);
  if (b && b.start + b.len >= from + len) {
    b.buf || ((b.buf = Buffer.concat(b.chunks, b.len)), (b.chunks = [b.buf]));
    return cb(null, b.buf.subarray(from - b.start, from - b.start + len));
  }
  readRange(e, from, from + len - 1, function (err, buf) {
    if (err || !buf || !buf.length) return cb(err || new Error("lectura vacía"));
    var seg = { start: from, len: buf.length, chunks: [buf], buf: buf, at: Date.now(), filling: !1 };
    (e.blocks = e.blocks || []).push(seg);
    trimBlocks(e);
    cb(null, buf);
  });
}
function locate(token, seconds, maxMs, cb) {
  var e = tokens[token],
    done = !1,
    t0 = Date.now();
  function fin(v) {
    done || ((done = !0), clearTimeout(timer), cb(v || null));
  }
  var timer = setTimeout(function () {
    fin(null);
  }, maxMs || 3e3);
  if (!e || e.isLive || e._blocksOff || -1 !== String(e.url || "").indexOf(".m3u8") || !(seconds > 0)) return fin(null);
  warmSockets(e);
  ensureLocInfo(e, function (info) {
    if (done) return;
    info ? search(info) : fin(null);
  });
  /* Cuadro clave (paquete de video con random_access_indicator) anterior al segundo
     pedido: ffmpeg necesita empezar en uno para leer los parámetros del video. Se
     retrocede de a 1,5 MB hasta 3 veces. */
  function findKey(near, tries) {
    if (done) return;
    var from = Math.max(0, near - KEY_BACK * (tries + 1)),
      len = near - from + 512 * 1024;
    readCached(e, from, len, function (er, buf) {
      if (done) return;
      var keys = !er && buf ? videoKeys(buf) : [],
        best = null;
      for (var i = 0; i < keys.length; i++) {
        var kt = ptsDelta(keys[i].pts, e._locInfo.first) / 9e4;
        kt >= 0 && kt <= seconds + 0.05 && (best = { offset: from + keys[i].off, at: kt });
      }
      if (best) {
        console.log("[proxy] salto a " + Math.round(seconds) + " s: cuadro clave en byte " + best.offset + " (" + best.at.toFixed(1) + " s), " + (Date.now() - t0) + " ms");
        return fin(best);
      }
      if (tries >= 2 || 0 === from) return fin(null);
      findKey(near, tries + 1);
    });
  }
  function search(info) {
    var dur = info.dur;
    if (!(dur > 60) || seconds >= dur - 5) return fin(null);
    // cada lectura cubre ~6 s de video (de 256 KB a 4 MB): la que aterriza suele traer el cuadro clave
    var span = Math.max(256 * 1024, Math.min(4 * 1024 * 1024, Math.round((info.hiOff / dur) * 6))),
      want = Math.max(0, seconds - 4),
      lo = { off: 0, t: 0 },
      hi = { off: info.hiOff, t: dur },
      steps = 0;
    (function step() {
      if (done) return;
      if (++steps > 6) return fin(null);
      var guess = lo.off + ((want - lo.t) / (hi.t - lo.t)) * (hi.off - lo.off);
      guess = Math.max(lo.off + 188, Math.min(hi.off - span, Math.floor(guess / 188) * 188));
      if (!(guess > lo.off) || guess >= hi.off) return fin(null);
      readCached(e, guess, span, function (er, buf) {
        if (done) return;
        var v = !er && buf && videoPts(buf, !1);
        if (!v) return fin(null);
        var t = ptsDelta(v.pts, info.first) / 9e4,
          off = guess + v.off;
        if (!(t >= 0) || t > dur + 5) return fin(null);
        // cuadro clave dentro de lo leído, entre 8 s antes y el segundo pedido
        var keys = videoKeys(buf),
          best = null;
        for (var i = 0; i < keys.length; i++) {
          var kt = ptsDelta(keys[i].pts, info.first) / 9e4;
          kt >= seconds - 8 && kt <= seconds + 0.05 && (best = { offset: guess + keys[i].off, at: kt });
        }
        if (best) {
          console.log("[proxy] salto a " + Math.round(seconds) + " s: cuadro clave en byte " + best.offset + " (" + best.at.toFixed(1) + " s), " + steps + " lecturas, " + (Date.now() - t0) + " ms");
          return fin(best);
        }
        // cerca pero sin cuadro clave en la ventana: se busca hacia atrás
        if (t <= seconds && seconds - t < 10) return findKey(off, 0);
        t > want ? (hi = { off: off, t: t }) : (lo = { off: off, t: t });
        step();
      });
    })();
  }
}
var KEY_BACK = 1536 * 1024;
/* Paquetes de video que empiezan un PES con PTS y tienen random_access_indicator. */
function videoKeys(b) {
  var s = -1,
    out = [];
  for (var i = 0; i + 376 < b.length && i < 188 * 4; i++)
    if (71 === b[i] && 71 === b[i + 188] && 71 === b[i + 376]) {
      s = i;
      break;
    }
  if (s < 0) return out;
  for (var p = s; p + 188 <= b.length; p += 188) {
    if (71 !== b[p] || !(64 & b[p + 1])) continue;
    var afc = (b[p + 3] >> 4) & 3;
    if (3 !== afc || !(b[p + 4] > 0) || !(64 & b[p + 5])) continue;
    var q = p + 5 + b[p + 4];
    if (q + 14 > p + 188) continue;
    if (0 !== b[q] || 0 !== b[q + 1] || 1 !== b[q + 2] || 224 !== (240 & b[q + 3]) || !(128 & b[q + 7])) continue;
    out.push({ pts: tsPts(b, q + 9), off: p });
  }
  return out;
}

/* PTS inicial, final y duración de la película (una vez por entrada). Se prepara apenas
   se baja la cola, para que el primer salto no espere. */
function ensureLocInfo(e, cb) {
  if (e._locInfo) return cb(e._locInfo);
  if (e._locWaiters) return void e._locWaiters.push(cb);
  e._locWaiters = [cb];
  var t0 = Date.now();
  function fin(info) {
    var w = e._locWaiters || [];
    e._locWaiters = null;
    info && (e._locInfo = info);
    for (var i = 0; i < w.length; i++) w[i](info || null);
  }
  sourceLength(e, function (err, size) {
    if (err || !(size > 16 * 1024 * 1024)) return fin(null);
    loadTail(e);
    readCached(e, 0, LOCATE_READ, function (err0, head) {
      var first = !err0 && head && videoPts(head, !1);
      if (!first) return fin(null);
      var tries = 0;
      (function waitTail() {
        if (e.tail) {
          var lastPts = videoPts(e.tail.buf, !0);
          return fin(lastPts ? { first: first.pts, hiOff: e.tail.start + lastPts.off, dur: ptsDelta(lastPts.pts, first.pts) / 9e4 } : null);
        }
        if (++tries > 60 || (!e.tailWaiting && e.tailFailedAt) || Date.now() - t0 > 8e3) return fin(null);
        setTimeout(waitTail, 80);
      })();
    });
  });
}
/* LuaTV: duración real (PTS final - PTS inicial) de una película por token; 0 si no se sabe. */
function durationOf(token, maxMs, cb) {
  var e = tokens[token], done = !1;
  function fin(v) { if (!done) { done = !0; clearTimeout(timer); cb(v || 0); } }
  var timer = setTimeout(function () { fin(0); }, maxMs || 6e3);
  if (!e || e.isLive || -1 !== String(e.url || "").indexOf(".m3u8")) return fin(0);
  ensureLocInfo(e, function (info) {
    fin(info && info.dur > 60 && info.dur < 86400 ? Math.round(info.dur) : 0);
  });
}
function sendVirtualHls(e, t, r, n) {
  sourceLength(n, function (o, s) {
    if (o)
      return (
        t.writeHead(502, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("no se pudo crear el manifiesto HLS")
      );
    n.indexer ||
      ((n.indexer = tsIndexer.create(s, function (e, t, r) {
        readRange(n, e, t, r);
      })),
      n.indexer.start());
    var a = n.indexer;
    if (a.segments.length || a.complete) {
      for (
        var i = [
            "#EXTM3U",
            "#EXT-X-VERSION:4",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            "#EXT-X-TARGETDURATION:" + HLS_SEGMENT_SECONDS,
            "#EXT-X-MEDIA-SEQUENCE:0",
          ],
          l = 0;
        l < a.segments.length;
        l++
      ) {
        var u = a.segments[l];
        (i.push("#EXTINF:" + u.duration.toFixed(3) + ","),
          i.push("#EXT-X-BYTERANGE:" + (u.end - u.start + 1) + "@" + u.start),
          i.push("stream.ts"));
      }
      a.complete && i.push("#EXT-X-ENDLIST");
      var c = i.join("\n") + "\n";
      (t.writeHead(200, {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Content-Length": Buffer.byteLength(c),
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      }),
        t.end(c));
    } else
      a.when(function () {
        sendVirtualHls(e, t, r, n);
      });
  });
}
function base64Url(e) {
  return new Buffer(String(e), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
function fromBase64Url(e) {
  for (var t = String(e).replace(/-/g, "+").replace(/_/g, "/"); t.length % 4;)
    t += "=";
  return new Buffer(t, "base64").toString("utf8");
}
function hlsChildUrl(e, t, r) {
  return r && 0 !== r.indexOf("data:")
    ? baseUrl() + "/hls/" + e + "/" + base64Url(urlmod.resolve(t, r))
    : r;
}
function rewriteHlsManifest(e, t, r, is247, isFirst) {
  var n = String(e || "")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/),
    segIdxs = [];
  for (var o = 0; o < n.length; o++) {
    var s = n[o].trim();
    if (s) {
      if ("#" !== s.charAt(0)) {
        segIdxs.push(o);
        n[o] = hlsChildUrl(t, r, s);
      } else if (0 === s.indexOf("#EXT-X-STREAM-INF")) {
        s = s.replace(/,?FRAME-RATE=(?:[2-9]\d\d|\d{4,})(?:\.\d+)?/gi, "");
        s = s.replace(/avc1\.64003[34c]/gi, "avc1.64002a");
        n[o] = s;
      } else if (-1 !== s.indexOf("URI=")) {
        n[o] = s.replace(/URI=("|')([^"']+)\1/g, function (e, n, o) {
          return "URI=" + n + hlsChildUrl(t, r, o.trim()) + n;
        });
      }
    }
  }
  if (is247 && isFirst && segIdxs.length >= 5) {
    var keep = Math.max(2, segIdxs.length - 3);
    var cutAt = segIdxs[keep - 1];
    n = n.slice(0, cutAt + 1);
  }
  return n.join("\n");
}
function forward(e, t, r, n) {
  /* Un token nuevo corta solo las descargas del mismo tipo (VOD con VOD, en vivo
     con en vivo). Antes cortaba todas: el canal en vivo que sigue cargando en
     segundo plano y el ffmpeg de una película se cortaban mutuamente en cada
     pedido ("End of file" al abrir, "Stream ends prematurely"), el relay perdía
     el plan por proxy y la película tardaba 11-12 s en arrancar. */
  var isLiveReq = !!r.isLive,
    kindKey = isLiveReq ? "live" : "vod";
  activeTokens[kindKey] !== n &&
    (killActiveStreams(function (u) {
      return u.live !== isLiveReq || u.token === n;
    }),
    (activeTokens[kindKey] = n));
  if (!isLiveReq && tokens[n] === r && -1 === String(r.url || "").indexOf(".m3u8")) {
    /* /stream.ts?o=<byte>: el archivo visto desde ese byte (lo usa el relay al saltar) */
    var voM = /[?&]o=(\d+)/.exec(e.url || "");
    if (voM) {
      e._vo = parseInt(voM[1], 10);
      if (serveFromBlocks(e, t, r, n)) return;
      return sendStatus(t, 502);
    }
    if (serveFromTail(e, t, r)) return;
    e.headers.range && loadTail(r);
    if (e.headers.range && serveFromBlocks(e, t, r, n)) return;
  }
  var o = {};
  (e.headers.range && (o.Range = e.headers.range),
    e.headers["if-range"] && (o["If-Range"] = e.headers["if-range"]),
    resolveHostIp(r, function (s) {
      if (!t.finished) {
        var a = mediaRequest(r, "HEAD" === e.method ? "HEAD" : "GET", o, s),
          i = a.secure,
          l = a.options;
        if (e._freshSocketRetry) l.agent = !1;
        if (t.socket)
          try {
            t.socket.setNoDelay(!0);
          } catch (e) {}
        var u = { upstream: null, res: t, req: e, up: null, token: n, live: isLiveReq };
        var pDone = function () {
          var idx = activeUpstreams.indexOf(u);
          if (-1 !== idx) activeUpstreams.splice(idx, 1);
          u.up = null; u.upstream = null;
        };
        var pClose = function () { if (t.writableEnded || t.finished) return pDone(); p(); };
        (activeUpstreams.push(u),
          e.on("aborted", p),
          t.on("close", pClose),
          t.on("finish", pDone),
          t.on("error", p));
        var retryUpstream = null,
          c = (i ? https : http).request(l, function (o) {
          if (((u.up = o), o.socket))
            try {
              o.socket.setNoDelay(!0);
            } catch (e) {}
          (stats.reqs++,
            (stats.lastStatus = o.statusCode || 0),
            (stats.lastAt = Date.now()),
            o.statusCode >= 400 && stats.badStatus++);
          if ((c.setTimeout(0), c.socket))
            try {
              c.socket.setTimeout(0);
            } catch (e) {}
          /* Follow HTTP redirects (301/302/303/307/308) transparently so HLS manifests & segments resolve properly */
          var stCode = o.statusCode || 0;
          if (
            (301 === stCode || 302 === stCode || 303 === stCode || 307 === stCode || 308 === stCode) &&
            o.headers.location &&
            (r._redirects || 0) < 6
          ) {
            var nextUrl = urlmod.resolve(r.url || "", String(o.headers.location));
            o.resume();
            p();
            var redirTarget = Object.assign({}, r, {
              _redirects: (r._redirects || 0) + 1,
              url: nextUrl,
              resolvedIp: ""
            });
            return forward(e, t, redirTarget, n);
          }
          if (
            !r._maskSni &&
            isCacheFlyHost(urlmod.parse(r.url || "").hostname, s) &&
            (403 === o.statusCode || 451 === o.statusCode)
          )
            return (
              o.resume(),
              console.log(
                "[proxy] CDN CacheFly respondió " +
                  o.statusCode +
                  ", reintentando con SNI camuflado..."
              ),
              (r._maskSni = !0),
              (r.resolvedIp = ""),
              p(),
              forward(e, t, r, n)
            );
          var isOkStatus = stCode >= 200 && stCode < 300,
            a = (o.headers["content-type"] || "").toLowerCase(),
            i = "video/mp2t";
          -1 !== a.indexOf("mp4")
            ? (i = "video/mp4")
            : isOkStatus &&
              (-1 !== a.indexOf("mpegurl") ||
                (r.url && /\.m3u8(?:$|[?#])/i.test(r.url))) &&
              (i = "application/vnd.apple.mpegurl");
          var l = isOkStatus && "application/vnd.apple.mpegurl" === i,
            d = {
              "Content-Type": i,
              "Accept-Ranges": o.headers["accept-ranges"] || "bytes",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": l
                ? "no-cache, no-store"
                : "private, max-age=120",
              Connection: "keep-alive",
            };
          if (
            (o.headers["content-length"] &&
              (d["Content-Length"] = o.headers["content-length"]),
            o.headers["content-range"] &&
              (d["Content-Range"] = o.headers["content-range"]),
            "HEAD" === e.method)
          )
            return (
              t.writeHead(o.statusCode || 200, d),
              t.end(),
              void o.resume()
            );
          if (l) {
            var h = [];
            return (
              o.on("data", function (e) {
                h.push(e);
              }),
              o.on("error", function () {
                p();
              }),
              void o.on("end", function () {
                var isFirst = !r.manifestCount;
                r.manifestCount = (r.manifestCount || 0) + 1;
                var e = rewriteHlsManifest(
                  Buffer.concat(h).toString("utf8"),
                  n,
                  r.url,
                  r.isLive && r.is247,
                  isFirst
                );
                (delete d["Content-Length"],
                  delete d["Content-Range"],
                  (d["Content-Length"] = Buffer.byteLength(e)));
                try {
                  (t.writeHead(o.statusCode || 200, d), t.end(e));
                } catch (e) {
                  p();
                }
              })
            );
          }
          (t.writeHead(o.statusCode || 200, d),
            o.on("error", function () {
              p();
            }),
            o.pipe(t));
        });
        if (((u.upstream = c), c.socket))
          try {
            c.socket.setNoDelay(!0);
          } catch (e) {}
        (c.setTimeout(15e3, function () {
          /* Antes, un CDN con la IP filtrada se quedaba 25 s colgado y luego
             devolvía 504 sin probar nada más. Ahora el tiempo agotado entra
             en la misma cadena de rescate que un error de conexión. */
          (stats.timeouts++, (stats.lastError = "tiempo agotado"));
          if (retryUpstream) return retryUpstream(new Error("tiempo agotado"));
          try {
            c.abort();
          } catch (e) {}
          p();
        }),
          (retryUpstream = function (o) {
            (stats.errors++,
              (stats.lastError = String((o && (o.code || o.message)) || "error")),
              (stats.lastAt = Date.now()));
            if (r && r.url) {
              var s = urlmod.parse(r.url).hostname,
                a = dnsx.cached(s);
              a &&
                a.ips &&
                a.ips.length > 1 &&
                (r.resolvedIp = dnsx.dial(s, a.ips));
            }
            if (
              !t.headersSent &&
              !e._freshSocketRetry &&
              r &&
              /^https?:\/\//i.test(r.url || "")
            )
              return (
                (e._freshSocketRetry = !0),
                p(),
                forward(e, t, r, n)
              );
            if (
              !t.headersSent &&
              r &&
              !r._maskSni &&
              isCacheFlyHost(urlmod.parse(r.url || "").hostname, r.resolvedIp)
            )
              return (
                console.log(
                  "[proxy] upstream CacheFly falló (" +
                    (o && (o.code || o.message)) +
                    "), reintentando con SNI camuflado cachefly.net..."
                ),
                (r._maskSni = !0),
                (r.resolvedIp = ""),
                p(),
                forward(e, t, r, n)
              );
            if (
              !t.headersSent &&
              r &&
              !r._retriedProtocol &&
              /^https?:\/\//i.test(r.url || "")
            )
              return (
                (r._retriedProtocol = !0),
                (r._dnsRetry = !1),
                /^https:\/\//i.test(r.url)
                  ? (console.log(
                      "[proxy] upstream HTTPS falló (" +
                        (o && (o.code || o.message)) +
                        "), reintentando con HTTP compatible..."
                    ),
                    (r.url = r.url.replace(/^https:\/\//i, "http://")),
                    (r.resolvedIp = ""),
                    p(),
                    forward(e, t, r, n))
                  : (console.log(
                      "[proxy] upstream HTTP falló (" +
                        (o && (o.code || o.message)) +
                        "), reintentando con HTTPS por posible bloqueo DPI..."
                    ),
                    (r.url = r.url.replace(/^http:\/\//i, "https://")),
                    (r.resolvedIp = ""),
                    p(),
                    forward(e, t, r, n))
              );
            /* El DNS del operador puede devolver una IP envenenada que no
               conecta (bloqueo de anoche). Se descarta la caché y se vuelve a
               resolver, forzando DoH, una sola vez por petición. */
            if (
              !t.headersSent &&
              r &&
              !r._dnsRetry &&
              r.url &&
              /^https?:\/\//i.test(r.url)
            ) {
              var dh = urlmod.parse(r.url).hostname;
              if (dh && !dnsx.isIpv4(dh)) {
                return (
                  (r._dnsRetry = !0),
                  dnsx.clearCache(dh),
                  (r.resolvedIp = ""),
                  console.log(
                    "[proxy] upstream falló en " +
                      dh +
                      " (" +
                      (o && (o.code || o.message)) +
                      "), renovando DNS por DoH..."
                  ),
                  p(),
                  forward(e, t, r, n)
                );
              }
            }
            if (
              !t.headersSent &&
              r &&
              r.backupUrls &&
              r.backupIndex < r.backupUrls.length
            ) {
              var i = r.backupUrls[r.backupIndex++],
                l = i && "string" == typeof i ? i : i && i.url;
              if (l)
                return (
                  console.log(
                    "[proxy] upstream falló (" +
                      (o && (o.code || o.message)) +
                      "), reintentando con CDN alternativa: " +
                      l
                  ),
                  (r.url = l),
                  i && i.headers && (r.headers = i.headers),
                  (r.resolvedIp = ""),
                  (r._retriedProtocol = !1),
                  (r._maskSni = !1),
                  (r._dnsRetry = !1),
                  p(),
                  forward(e, t, r, n)
                );
            }
            if (t.headersSent)
              try {
                t.destroy();
              } catch (e) {}
            else
              try {
                (t.writeHead(502, {
                  "Content-Type": "text/plain",
                  "Access-Control-Allow-Origin": "*",
                }),
                  t.end("upstream error"));
              } catch (e) {}
            p();
          }),
          c.on("error", retryUpstream),
          c.end(),
          r.isLive || ((r.lastUse = Date.now()), warmSockets(r)));
      }
      function p() {
        var e;
        if (
          (-1 !== (e = activeUpstreams.indexOf(u)) &&
            activeUpstreams.splice(e, 1),
          u.up)
        ) {
          try {
            u.up.unpipe();
          } catch (e) {}
          try {
            "function" == typeof u.up.destroy && u.up.destroy();
          } catch (e) {}
          try {
            u.up.socket && u.up.socket.destroy();
          } catch (e) {}
          u.up = null;
        }
        try {
          u.upstream && u.upstream.abort();
        } catch (e) {}
        try {
          u.upstream && u.upstream.socket && u.upstream.socket.destroy();
        } catch (e) {}
        ((u.upstream = null), (u.res = null), (u.req = null));
      }
    }));
}
function handler(e, t) {
  try {
    e.setTimeout(0);
  } catch (e) {}
  try {
    t.setTimeout(0);
  } catch (e) {}
  if ("OPTIONS" === e.method)
    return (
      t.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Range",
      }),
      void t.end()
    );
  if ("/media/abort" === e.url)
    return (
      killActiveStreams(),
      (activeTokens = { live: null, vod: null }),
      t.writeHead(200, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("aborted")
    );
  var r = /^\/sub\/([a-f0-9]{24})\.srt$/.exec(e.url || "");
  if (r) {
    var n = subtitleTokens[r[1]];
    return n
      ? void sendSubtitle(e, t, n)
      : (t.writeHead(410, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("expired"));
  }
  var o = /^\/hls\/([a-f0-9]{24})\/([A-Za-z0-9_-]+)$/.exec(
    (e.url || "").split("?")[0]
  );
  if (o) {
    var s = tokens[o[1]];
    if (!s)
      return (
        t.writeHead(410, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("expired")
      );
    var a = fromBase64Url(o[2]);
    if (!/^https?:\/\//i.test(a))
      return (
        t.writeHead(400, {
          "Content-Type": "text/plain",
          "Access-Control-Allow-Origin": "*",
        }),
        void t.end("invalid hls child")
      );
    var childHost = urlmod.parse(a).hostname,
      pinnedIp = "";
    s.childIps || (s.childIps = {});
    if (s.childIps[childHost]) {
      pinnedIp = s.childIps[childHost];
    } else {
      var cd = dnsx.cached(childHost);
      if (cd && cd.ips && cd.ips.length) {
        pinnedIp = cd.ips[0];
        s.childIps[childHost] = pinnedIp;
      }
    }
    return void forward(
      e,
      t,
      {
        url: a,
        headers: s.headers,
        duration: 0,
        resolvedIp: pinnedIp,
        backupUrls: s.backupUrls,
        backupIndex: s.backupIndex,
        isLive: s.isLive,
      },
      o[1]
    );
  }
  var i = /^\/media\/([a-f0-9]{24})(?:\/([^\?#]*))?(?:[?#].*)?$/.exec(
    e.url || ""
  );
  if (!i)
    return (
      t.writeHead(404, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("not found")
    );
  var l = i[1],
    u = i[2] || "",
    c = tokens[l];
  if (!c)
    return (
      t.writeHead(410, {
        "Content-Type": "text/plain",
        "Access-Control-Allow-Origin": "*",
      }),
      void t.end("expired")
    );
  c.isLive || -1 !== c.url.indexOf(".m3u8") || -1 === u.indexOf(".m3u8")
    ? forward(e, t, c, l)
    : sendVirtualHls(e, t, l, c);
}
function start(e) {
  if (server && port) return e(null, port);
  (((server = http.createServer(handler)).timeout = 0),
    "function" == typeof server.setTimeout && server.setTimeout(0),
    server.on("error", function (t) {
      e(t);
    }),
    server.listen(0, "127.0.0.1", function () {
      ((port = server.address().port), e(null, port));
    }));
}
function baseUrl() {
  return port ? "http://127.0.0.1:" + port : "";
}
module.exports = {
  start: start,
  add: add,
  addSubtitle: addSubtitle,
  baseUrl: baseUrl,
  port: function () {
    return port;
  },
  killActiveStreams: killActiveStreams,
  locate: locate,
  duration: durationOf,
  close: function (callback) {
    killActiveStreams();
    if (!server) { if (callback) callback(); return; }
    var currentServer = server;
    server = null;
    port = 0;
    try { currentServer.close(callback || function () {}); }
    catch (e) { if (callback) callback(); }
  },
  stats: function () {
    return {
      reqs: stats.reqs,
      errors: stats.errors,
      timeouts: stats.timeouts,
      badStatus: stats.badStatus,
      lastError: stats.lastError,
      lastStatus: stats.lastStatus,
      lastAt: stats.lastAt,
    };
  },
};
