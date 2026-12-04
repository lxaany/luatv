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
  window.XuperDesktopMedia = { load: load, stop: stop, current: current, pickHighestVideoLevel: pickHighestVideoLevel };
})();
