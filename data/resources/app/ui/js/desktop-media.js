(function () {
  "use strict";
  var engines = typeof WeakMap === "function" ? new WeakMap() : null;
  function remember(video, engine) {
    if (engines) engines.set(video, engine);
    video.__xuperMediaEngine = engine;
    if (engine && engine.kind === "hls") {
      window.__xuperHls = engine.instance;
      window.__xuperMediaActiveVideo = video;
    } else if (window.__xuperMediaActiveVideo === video) {
      window.__xuperHls = null;
      window.__xuperMediaActiveVideo = null;
    }
  }
  function current(video) {
    return (engines && engines.get(video)) || video.__xuperMediaEngine || null;
  }
  function emitLevels(hls) {
    try {
      var levels = (hls && Array.isArray(hls.levels) ? hls.levels : []).map(function (lv, idx) {
        return {
          index: idx,
          width: Number(lv.width || 0),
          height: Number(lv.height || 0),
          bitrate: Number(lv.bitrate || 0),
          isVideo: Number(lv.height || 0) > 0 || Number(lv.width || 0) > 0
        };
      });
      window.dispatchEvent(new CustomEvent("xuper-hls-levels", {
        detail: { levels: levels, current: hls ? hls.currentLevel : -1 }
      }));
    } catch (_) {}
  }
  function pickHighestVideoLevel(hls) {
    if (!hls || !Array.isArray(hls.levels) || !hls.levels.length) return -1;
    var bestIdx1080 = -1, bestScore1080 = -1;
    var bestIdxAny = -1, bestScoreAny = -1;
    for (var i = 0; i < hls.levels.length; i++) {
      var lv = hls.levels[i];
      var h = Number(lv && lv.height || 0);
      var w = Number(lv && lv.width || 0);
      var br = Number(lv && lv.bitrate || 0);
      if (h === 0 && w === 0) continue;
      var score = (h * 1000000) + (w * 1000) + Math.round(br / 1000);
      if (h <= 1088 && score > bestScore1080) {
        bestScore1080 = score;
        bestIdx1080 = i;
      }
      if (score > bestScoreAny) {
        bestScoreAny = score;
        bestIdxAny = i;
      }
    }
    return bestIdx1080 >= 0 ? bestIdx1080 : bestIdxAny;
  }
  function stop(video) {
    if (!video) return;
    var engine = current(video);
    if (engine) {
      try { if (engine.kind === "relay-mse") engine.instance.destroy(); } catch (e) {}
      try { if (engine.kind === "hls") engine.instance.destroy(); } catch (e) {}
      try { if (engine.kind === "mpegts") { engine.instance.pause(); engine.instance.unload(); engine.instance.detachMediaElement(); engine.instance.destroy(); } } catch (e) {}
    }
    remember(video, null);
    emitLevels(null);
  }
  function play(video) {
    try {
      var p = video.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }
  function load(video, url, options) {
    options = options || {};
    if (!video || !url) return;
    stop(video);
    video.preload = "auto";
    video.__xtInternalReset = true;
    try {
      video.removeAttribute("src");
      while (video.firstChild) video.removeChild(video.firstChild);
    } finally {
      video.__xtInternalReset = false;
    }
    var isHls = !!options.isHls || /\.m3u8(?:$|[?#])/i.test(url) || /mpegurl/i.test(options.mime || "");
    if (isHls && (!window.Hls || !window.Hls.isSupported())) {
      if (typeof options.onError === "function") {
        options.onError("No se pudo iniciar HLS.js en este equipo.");
      }
      return;
    }
    if (isHls && window.Hls && window.Hls.isSupported()) {
      var hls = new window.Hls({
        enableWorker: true,
        lowLatencyMode: false,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: 6000000,
        startFragPrefetch: true,
        startLevel: -1,
        liveSyncDurationCount: 4,
        liveMaxLatencyDurationCount: 12,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        backBufferLength: 30,
        frontBufferFlushThreshold: 90,
        maxBufferHole: 1.5,
        nudgeOffset: 0.15,
        nudgeMaxRetry: 12,
        highBufferWatchdogPeriod: 2,
        maxStarvationDelay: 4,
        maxFragLookUpTolerance: 0.25,
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 6,
        levelLoadingTimeOut: 15000,
        levelLoadingMaxRetry: 6,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 8,
        fragLoadingRetryDelay: 500
      });
      var netRetries = 0;
      var mediaRetries = 0;
      remember(video, { kind: "hls", instance: hls });
      hls.on(window.Hls.Events.ERROR, function (event, data) {
        if (!data) return;
        // Auto-unstuck non-fatal bufferStalledError ONLY when there is a real forward PTS gap
        if (!data.fatal && data.details === "bufferStalledError" && !video.paused) {
          try {
            var cur = video.currentTime || 0;
            if (video.buffered && video.buffered.length) {
              for (var bi = 0; bi < video.buffered.length; bi++) {
                var bs = video.buffered.start(bi);
                if (bs > cur + 0.1 && bs - cur < 4.0) {
                  video.currentTime = bs + 0.05;
                  play(video);
                  return;
                }
              }
            }
          } catch (_) {}
          return;
        }
        if (!data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && netRetries < 8) {
          netRetries++;
          try { hls.startLoad(); return; } catch (e) {}
        }
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 5) {
          mediaRetries++;
          try { hls.recoverMediaError(); return; } catch (e) {}
        }
        if (typeof options.onError === "function") {
          options.onError("Error HLS: " + (data.details || data.type || "fatal"));
        }
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
        /* Never force hls.currentLevel during MANIFEST_PARSED (it flushes live buffers
           and can wedge single-track channels like ESPN Premium on "Cargando vídeo...").
           Instead, gently prefer the highest video level via nextLevel only when multiple
           video renditions exist, or avoid selecting an audio-only variant. */
        var videoLevels = (hls.levels || []).filter(function (lv) {
          return Number(lv && lv.height || 0) > 0 || Number(lv && lv.width || 0) > 0;
        });
        var best = pickHighestVideoLevel(hls);
        // LuaTV: Ahorro de datos (Ajustes → Mejora de video): no pasar de la altura elegida
        var cap = 0;
        try { cap = Number(localStorage.getItem("luatv.datasaver")) || 0; } catch (_) {}
        if (cap > 0 && videoLevels.length > 1) {
          var capIdx = -1, capH = 0;
          (hls.levels || []).forEach(function (lv, idx) {
            var h = Number(lv && lv.height || 0);
            if (h > 0 && h <= cap && h > capH) { capH = h; capIdx = idx; }
          });
          if (capIdx >= 0) { try { hls.autoLevelCapping = capIdx; } catch (_) {} best = capIdx; }
        }
        if (best >= 0) {
          if (videoLevels.length > 1) {
            try { hls.nextLevel = best; } catch (_) {}
          } else if (hls.levels && hls.levels.length > 1) {
            // Single video level + audio-only track: cap ABR to start on the video track without flushing
            try { hls.loadLevel = best; } catch (_) {}
          }
        }
        emitLevels(hls);
        play(video);
      });
      hls.on(window.Hls.Events.LEVEL_SWITCHED, function () {
        emitLevels(hls);
      });
      hls.attachMedia(video);
      hls.loadSource(url);
      video.classList.add("is-active");
      return;
    }
    var isTransportStream = /\.(?:ts|m2ts)(?:$|[?#])/i.test(url) || /\/liveTs\?/i.test(url) || /video\/mp2t/i.test(options.mime || "");
    if (isTransportStream && window.mpegts && window.mpegts.isSupported()) {
      var alreadyTranscoded = /\/liveTs\?/i.test(url);
      var fallbackToLiveTranscode = function () {
        if (alreadyTranscoded) return false;
        var svcBase = (window.XUPERTV_API && window.XUPERTV_API.devServiceUrl) || "http://127.0.0.1:8915";
        var tcUrl = svcBase + "/liveTs?src=" + encodeURIComponent(url);
        load(video, tcUrl, { isHls: false, isLive: true, mime: "video/mp2t", onError: options.onError });
        return true;
      };
      var tsIsLive = !!options.isLive || /\/liveTs\?/i.test(url);
      var tsPlayer = window.mpegts.createPlayer({
        type: "mpegts",
        isLive: tsIsLive,
        url: url
      }, {
        enableWorker: true,
        enableStashBuffer: true,
        stashInitialSize: tsIsLive ? 512 : 1024,
        lazyLoad: !tsIsLive,
        liveBufferLatencyChasing: false,
        liveBufferLatencyMaxLatency: 12,
        liveBufferLatencyMinRemain: 3.0
      });
      remember(video, { kind: "mpegts", instance: tsPlayer });
      tsPlayer.on(window.mpegts.Events.ERROR, function (type, detail, info) {
        if (!alreadyTranscoded && /MediaError|Decode|Codec|Format/i.test(String(type) + " " + String(detail))) {
          if (fallbackToLiveTranscode()) return;
        }
        if (typeof options.onError === "function") {
          options.onError("Error MPEG-TS: " + String(detail || type || "reproducción"));
        }
      });
      if (!alreadyTranscoded) {
        var onDecodeErr = function () {
          if (video.error && video.error.code === 3 && current(video) && current(video).instance === tsPlayer) {
            video.removeEventListener("error", onDecodeErr);
            fallbackToLiveTranscode();
          }
        };
        video.addEventListener("error", onDecodeErr);
      }
      tsPlayer.attachMediaElement(video);
      tsPlayer.load();
      video.classList.add("is-active");
      var p = tsPlayer.play();
      if (p && p.catch) p.catch(function () {});
      return;
    }
    video.src = url;
    video.load();
    video.classList.add("is-active");
    play(video);
  }
  /* =======================================================================
     LuaTV — Modo Fluido con MediaSource.
     El relay (127.0.0.1:8795/s/... y /fix?) entrega MP4 fragmentado sin soporte de rangos;
     puesto en video.src, Chromium no deja saltar ni dentro de lo descargado (seekable 0–0) y
     cada adelanto/atraso relanzaba ffmpeg. Acá se lee con fetch y se pasa por MediaSource:
       - saltar dentro de lo descargado es instantáneo (Ql de app.js usa __luaSeekInBuffer);
       - se mantiene un colchón de ~90 s adelante y ~60 s atrás;
       - si la conexión se corta antes del final, se reconecta desde lo último descargado sin
         que el video se reinicie.
     Si algo no encaja (códec no soportado, sin MediaSource), se usa video.src como antes.
     Se puede desactivar con localStorage["luatv.relayMse"] = "0".
     ======================================================================= */
  var AHEAD_MAX = 90, BEHIND_KEEP = 60, MAX_PENDING = 8 * 1024 * 1024;
  // títulos en los que MediaSource ya falló en esta sesión: van directo a la reproducción normal
  var mseBad = {};
  // cada reintento de app.js crea otra sesión del relay (otra URL): se recuerda por título
  function mseKey(url) {
    var tag = /[?&]h264=1/.test(String(url || "")) ? "|h264" : "";
    try {
      var it = window.__xuper && window.__xuper.state && window.__xuper.state.playerItem;
      if (it && (it.id || it.title)) return "item:" + (it.id || it.title) + tag;
    } catch (_) {}
    return String(url || "").split("?")[0];
  }

  function relayMseEnabled(url) {
    try { if (localStorage.getItem("luatv.relayMse") === "0") return false; } catch (_) {}
    if (!(typeof window.MediaSource === "function" && typeof window.fetch === "function" && !!window.ReadableStream)) return false;
    if (url == null) return true;
    if (mseBad[mseKey(url)]) return false;
    // HEVC copiado tal cual: MediaSource lo rechaza y se perdería el arranque del relay
    // (habría que pedirlo de nuevo). Solo pasa por MediaSource si se recodifica a H.264.
    if (!/[?&]h264=1/.test(String(url))) {
      try {
        var it = window.__xuper && window.__xuper.state && window.__xuper.state.playerItem;
        if (it && /265|hevc/i.test(String(it.streamCodec || ""))) return false;
      } catch (_) {}
    }
    return true;
  }
  function isRelayMp4(url) {
    return /^http:\/\/127\.0\.0\.1:\d+\/(?:s\/[0-9a-f]+\.mp4|fix\?)/i.test(String(url || ""));
  }
  function startOf(url) {
    var m = /[?&]start=(\d+)/.exec(String(url || ""));
    return m ? parseInt(m[1], 10) : 0;
  }
  function withStart(url, sec) {
    try {
      var u = new URL(url);
      if (sec > 0) u.searchParams.set("start", String(Math.floor(sec))); else u.searchParams.delete("start");
      u.searchParams.delete("_r");
      return u.toString();
    } catch (_) { return url; }
  }
  // --- lectura mínima de cajas MP4 para armar el codecs="..." que pide addSourceBuffer
  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function fourcc(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }
  function boxes(b, start, end) {
    var out = [], o = start;
    while (o + 8 <= end) {
      var size = u32(b, o), type = fourcc(b, o + 4), hdr = 8;
      if (size === 1) { if (o + 16 > end) break; size = u32(b, o + 8) * 4294967296 + u32(b, o + 12); hdr = 16; }
      else if (size === 0) size = end - o;
      if (size < hdr || o + size > end) break;
      out.push({ type: type, start: o, body: o + hdr, end: o + size });
      o += size;
    }
    return out;
  }
  function child(b, box, type) {
    var list = boxes(b, box.body, box.end);
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function hex2(n) { return ("0" + n.toString(16)).slice(-2); }
  function hevcCodec(prefix, b, o) {
    var p = b[o + 1], space = p >> 6, tier = (p >> 5) & 1, profile = p & 31;
    var compat = u32(b, o + 2), rev = 0;
    for (var i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
    var s = prefix + "." + ["", "A", "B", "C"][space] + profile + "." + (rev >>> 0).toString(16).toUpperCase() +
      "." + (tier ? "H" : "L") + b[o + 12];
    var cons = [];
    for (var k = 0; k < 6; k++) cons.push(b[o + 6 + k]);
    while (cons.length && cons[cons.length - 1] === 0) cons.pop();
    for (k = 0; k < cons.length; k++) s += "." + cons[k].toString(16).toUpperCase();
    return s;
  }
  function aacCodec(b, esds) {
    // esds: versión/flags, luego descriptores 0x03 → 0x04 (objectType) → 0x05 (AudioSpecificConfig)
    var o = esds.body + 4, end = esds.end, oti = 0x40, aot = 2;
    function len() { var n = 0, c, k = 0; do { c = b[o++]; n = (n << 7) | (c & 127); } while ((c & 128) && ++k < 4); return n; }
    try {
      if (b[o++] !== 3) return "mp4a.40.2";
      len(); o += 2; var fl = b[o++];
      if (fl & 128) o += 2; if (fl & 64) o += 1 + b[o]; if (fl & 32) o += 2;
      if (b[o++] !== 4) return "mp4a.40.2";
      len(); oti = b[o]; o += 13;
      if (o < end && b[o++] === 5) { len(); aot = b[o] >> 3; if (aot === 31) aot = 32 + (((b[o] & 7) << 3) | (b[o + 1] >> 5)); }
    } catch (_) {}
    return oti === 0x40 ? "mp4a.40." + aot : "mp4a." + hex2(oti);
  }
  function codecsFromInit(b, moov) {
    var out = [];
    boxes(b, moov.body, moov.end).forEach(function (trak) {
      if (trak.type !== "trak") return;
      var mdia = child(b, trak, "mdia"), minf = mdia && child(b, mdia, "minf"), stbl = minf && child(b, minf, "stbl"),
        stsd = stbl && child(b, stbl, "stsd");
      if (!stsd) return;
      var entry = boxes(b, stsd.body + 8, stsd.end)[0];
      if (!entry) return;
      var t = entry.type;
      if (t === "avc1" || t === "avc3") {
        var avcC = boxes(b, entry.body + 78, entry.end).filter(function (x) { return x.type === "avcC"; })[0];
        if (avcC) out.push(t + "." + hex2(b[avcC.body + 1]) + hex2(b[avcC.body + 2]) + hex2(b[avcC.body + 3]));
      } else if (t === "hvc1" || t === "hev1") {
        var hvcC = boxes(b, entry.body + 78, entry.end).filter(function (x) { return x.type === "hvcC"; })[0];
        if (hvcC) out.push(hevcCodec(t, b, hvcC.body));
      } else if (t === "mp4a") {
        var esds = boxes(b, entry.body + 28, entry.end).filter(function (x) { return x.type === "esds"; })[0];
        out.push(esds ? aacCodec(b, esds) : "mp4a.40.2");
      } else if (t === "ac-3" || t === "ec-3") out.push(t);
      else if (t === "Opus") out.push("opus");
      else if (t === "fLaC") out.push("flac");
      else out.push(t);
    });
    return out;
  }
  function concat(chunks, total) {
    if (chunks.length === 1) return chunks[0];
    var out = new Uint8Array(total), o = 0;
    for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], o); o += chunks[i].length; }
    return out;
  }

  /** onFallback(): MediaSource no sirve para este video; usar video.src como antes. */
  function loadRelayMse(video, url, setRealSrc, onFallback) {
    stop(video);
    if (mseBad[mseKey(url)]) { onFallback(); return null; }
    var ms = new MediaSource(), objUrl = URL.createObjectURL(ms);
    var base = startOf(url), ctrl = null, reader = null, sb = null, destroyed = false;
    var pending = [], pendingBytes = 0, appended = false, reconnects = 0, offset = 0, ending = false, reconnecting = false;
    var eng = {
      kind: "relay-mse",
      url: url,
      instance: {
        destroy: function () {
          destroyed = true;
          try { video.removeEventListener("error", onVideoError, true); video.removeEventListener("timeupdate", onTime); } catch (_) {}
          try { ctrl && ctrl.abort(); } catch (_) {}
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        }
      }
    };
    remember(video, eng);
    // Hasta que el video avance unos segundos, cualquier error de MediaSource vuelve a la
    // reproducción directa (como antes) en vez de avisarle el error a app.js, que reintentaría
    // todo el relay con el mismo resultado.
    var played = false, t0 = -1;
    function onTime() {
      if (played) return;
      var t = video.currentTime || 0;
      if (t0 < 0) t0 = t;
      if (t - t0 > 3 && video.videoWidth > 0) played = true;
    }
    function onVideoError(e) {
      if (destroyed || played || video.currentSrc !== objUrl) return;
      try { e.stopImmediatePropagation(); } catch (_) {}
      failEarly("error del video " + (video.error ? video.error.code : "?"));
    }
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("error", onVideoError, true);
    function failEarly(why) {
      if (destroyed) return;
      mseBad[mseKey(url)] = true;
      try { console.warn("[relay-mse] " + why + "; se usa la reproducción directa"); } catch (_) {}
      giveUp();
    }
    function giveUp() {
      if (destroyed) return;
      eng.instance.destroy();
      remember(video, null);
      onFallback();
    }
    function bufEnd() {
      var b = video.buffered;
      return b && b.length ? b.end(b.length - 1) : 0;
    }
    function ahead() {
      var b = video.buffered, t = video.currentTime || 0;
      for (var i = 0; b && i < b.length; i++) if (t >= b.start(i) - 0.5 && t <= b.end(i)) return b.end(i) - t;
      return 0;
    }
    function trimBehind(force) {
      if (!sb || sb.updating || ms.readyState !== "open") return false;
      var b = video.buffered, t = video.currentTime || 0;
      if (!b || !b.length) return false;
      var keep = force ? 10 : BEHIND_KEEP, cut = t - keep;
      if (cut - b.start(0) > (force ? 1 : 30)) { try { sb.remove(0, cut); return true; } catch (_) {} }
      return false;
    }
    function pump() {
      if (destroyed || reconnecting || !sb || sb.updating || ms.readyState !== "open") return;
      if (!pending.length) { if (ending) finishStream(); else trimBehind(false); return; }
      var data = concat(pending, pendingBytes);
      pending = []; pendingBytes = 0;
      try {
        sb.appendBuffer(data);
        appended = true;
      } catch (e) {
        pending.unshift(data); pendingBytes = data.length;
        if (e && e.name === "QuotaExceededError") { if (!trimBehind(true)) setTimeout(pump, 500); }
        else giveUpOrEnd(e);
      }
    }
    function giveUpOrEnd() {
      if (!played) return failEarly("MediaSource rechazó el video");
      try { if (ms.readyState === "open") ms.endOfStream("decode"); } catch (_) {}
    }
    function finishStream() {
      ending = false;
      if (destroyed || ms.readyState !== "open") return;
      // ¿Terminó la película o se cortó la conexión? Se compara con la duración que conoce app.js.
      var x = window.__xuper, dur = x && x.duration ? Number(x.duration()) || 0 : 0;
      var pos = base + bufEnd(); // los tiempos del video son relativos al start= de la URL
      if (dur > 180 && pos < dur - 30 && reconnects < 4) {
        reconnects++;
        var from = Math.max(0, Math.floor(base + bufEnd()));
        try { console.warn("[relay-mse] la conexión terminó en " + Math.round(pos) + " s de " + Math.round(dur) + "; reconectando desde " + from + " s"); } catch (_) {}
        offset = from - base;
        pending = []; pendingBytes = 0; reconnecting = true;
        // el corte deja un fragmento a medias en el SourceBuffer: abort() reinicia su lector y se
        // borra ese pedazo. ffmpeg arranca en el keyframe anterior a "from", así que se repiten
        // a lo sumo unos segundos (mucho mejor que reiniciar la película).
        try { sb.abort(); } catch (_) {}
        var reopen = function () {
          sb.removeEventListener("updateend", reopen);
          reconnecting = false;
          if (destroyed) return;
          try { sb.timestampOffset = offset; } catch (_) {}
          open(withStart(url, from), true);
        };
        try {
          sb.addEventListener("updateend", reopen);
          sb.remove(Math.max(0, offset), Infinity);
        } catch (_) { reopen(); }
        return;
      }
      try { ms.endOfStream(); } catch (_) {}
    }
    function readLoop(rd) {
      if (destroyed || rd !== reader) return;
      if (ahead() > AHEAD_MAX || pendingBytes > MAX_PENDING) { setTimeout(function () { readLoop(rd); }, 400); return; }
      rd.read().then(function (r) {
        if (destroyed || rd !== reader) return;
        if (r.done) { ending = true; pump(); return; }
        pending.push(r.value); pendingBytes += r.value.length;
        pump();
        readLoop(rd);
      }, function () {
        if (destroyed || rd !== reader) return;
        ending = true; pump();
      });
    }
    function open(u, isReconnect) {
      try { ctrl && ctrl.abort(); } catch (_) {}
      ctrl = new AbortController();
      var myCtrl = ctrl;
      fetch(u, { signal: ctrl.signal, cache: "no-store" }).then(function (res) {
        if (destroyed || myCtrl !== ctrl) return;
        if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
        var rd = res.body.getReader();
        reader = rd;
        if (sb) { readLoop(rd); return; }
        // primero hace falta el moov completo para conocer los códecs
        var head = [], headBytes = 0;
        (function readHead() {
          rd.read().then(function (r) {
            if (destroyed || rd !== reader) return;
            if (r.done) return giveUp();
            head.push(r.value); headBytes += r.value.length;
            var b = concat(head, headBytes);
            head = [b];
            var top = boxes(b, 0, b.length), moov = null;
            for (var i = 0; i < top.length; i++) if (top[i].type === "moov") moov = top[i];
            if (!moov) { if (headBytes > 4 * 1024 * 1024) return giveUp(); return readHead(); }
            var codecs = codecsFromInit(b, moov);
            var mime = 'video/mp4; codecs="' + codecs.join(",") + '"';
            // HEVC copiado sin recodificar: Chromium lo rechaza al armar los fragmentos
            // ("stream parsing failed"); la reproducción directa sí lo muestra.
            if (codecs.some(function (c) { return /^(hvc1|hev1)/.test(c); })) {
              mseBad[mseKey(url)] = true;
              return giveUp();
            }
            if (!codecs.length || !MediaSource.isTypeSupported(mime)) {
              try { console.warn("[relay-mse] códecs no soportados por MediaSource (" + codecs.join(",") + "); se usa la reproducción directa"); } catch (_) {}
              return giveUp();
            }
            try {
              sb = ms.addSourceBuffer(mime);
              sb.mode = "segments";
              sb.addEventListener("updateend", pump);
              sb.addEventListener("error", function () { giveUpOrEnd(); });
            } catch (e) { return giveUp(); }
            pending.push(b); pendingBytes += b.length;
            pump();
            readLoop(rd);
          }, function () { if (!destroyed && rd === reader) giveUp(); });
        })();
      }).catch(function (e) {
        if (destroyed || myCtrl !== ctrl) return;
        if (e && e.name === "AbortError") return;
        if (isReconnect) { try { if (ms.readyState === "open") ms.endOfStream(); } catch (_) {} return; }
        // el relay no pudo abrir el video: mismo aviso que daría la reproducción directa (error de red)
        try { if (ms.readyState === "open") ms.endOfStream("network"); } catch (_) {}
      });
    }
    ms.addEventListener("sourceopen", function () {
      if (destroyed) return;
      try { ms.duration = Infinity; } catch (_) {}
      open(url, false);
    }, { once: true });
    setRealSrc(objUrl);
    return eng;
  }

  window.XuperDesktopMedia = {
    load: load, stop: stop, current: current, pickHighestVideoLevel: pickHighestVideoLevel,
    relayMseEnabled: relayMseEnabled, isRelayMp4: isRelayMp4, loadRelayMse: loadRelayMse
  };
})();
