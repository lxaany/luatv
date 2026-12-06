(function () {
  "use strict";
  /* Transparent HTMLMediaElement bridge so webOS 3.1.97 app.js works natively
     in Chromium/Electron using hls.js (.m3u8) and mpegts.js (.ts), stripping
     LG Starfish ';mediaOption=...' suffixes and disabling TV dropped-frame kills. */
  var origLoad = HTMLMediaElement.prototype.load;
  var origPlay = HTMLMediaElement.prototype.play;
  var origSetAttr = Element.prototype.setAttribute;
  var origRemoveAttr = Element.prototype.removeAttribute;
  var srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");

  try {
    var origQuality = HTMLVideoElement.prototype.getVideoPlaybackQuality;
    HTMLVideoElement.prototype.getVideoPlaybackQuality = function () {
      var q = origQuality ? origQuality.call(this) : { creationTime: performance.now(), totalVideoFrames: 0, droppedVideoFrames: 0 };
      return {
        creationTime: q.creationTime || performance.now(),
        totalVideoFrames: q.totalVideoFrames || 0,
        droppedVideoFrames: 0,
        corruptedVideoFrames: 0
      };
    };
    Object.defineProperty(HTMLVideoElement.prototype, "webkitDroppedFrameCount", {
      configurable: true,
      get: function () { return 0; }
    });
  } catch (_) {}

  function stripWebOsMediaOption(raw) {
    var s = String(raw == null ? "" : raw).trim();
    var idx = s.indexOf(";mediaOption=");
    return idx >= 0 ? s.slice(0, idx) : s;
  }
  function isHlsUrl(url) {
    var u = stripWebOsMediaOption(url);
    return /\.m3u8(?:$|[?#])/i.test(u) || /\/hls\//i.test(u);
  }
  function isTsUrl(url) {
    var u = stripWebOsMediaOption(url);
    return /\.(?:ts|m2ts)(?:$|[?#])/i.test(u);
  }
  function isBlobUrl(url) {
    return /^blob:/i.test(String(url || ""));
  }
  function extractSourceUrl(el) {
    var s = el.getAttribute("src") || "";
    if (s && isBlobUrl(s)) s = "";
    if (!s && el.querySelector) {
      var child = el.querySelector("source[src]");
      if (child) s = child.getAttribute("src") || "";
    }
    return stripWebOsMediaOption(s);
  }
  function dispatchDesktopLoad(el, rawUrl) {
    var url = stripWebOsMediaOption(rawUrl);
    el.__xtPendingUrl = "";
    el.__xtInDesktopLoad = true;
    var hlsFlag = isHlsUrl(url);
    var titleEl = document.getElementById("vod-infobar-title") || document.querySelector(".live-info-name");
    var title = (titleEl && titleEl.textContent && titleEl.textContent.trim()) || "LuaTV";
    var liveBar = document.getElementById("player-infobar");
    var isLiveNow = !!(liveBar && liveBar.classList.contains("is-active"));
    window.__xuperDesktopPlayback = {
      url: url,
      title: title,
      isLive: isLiveNow,
      isHls: hlsFlag,
      updatedAt: Date.now()
    };
    try {
      window.XuperDesktopMedia.load(el, url, {
        isHls: hlsFlag,
        isLive: isLiveNow,
        mime: hlsFlag ? "application/x-mpegurl" : "video/mp2t"
      });
    } finally {
      el.__xtInDesktopLoad = false;
    }
  }

  Element.prototype.setAttribute = function (name, val) {
    if ((this instanceof HTMLMediaElement || this instanceof HTMLSourceElement) && String(name).toLowerCase() === "src") {
      val = stripWebOsMediaOption(val);
      if (window.__xtFixVideoActive && val && /^http:\/\/127\.0\.0\.1:8795\/s\//i.test(val) && !/[?&]h264=1(?:&|$)/i.test(val)) {
        val += (val.indexOf("?") >= 0 ? "&" : "?") + "h264=1";
      }
    }
    return origSetAttr.call(this, name, val);
  };

  if (srcDesc && srcDesc.set) {
    Object.defineProperty(HTMLMediaElement.prototype, "src", {
      configurable: true,
      enumerable: true,
      get: function () {
        return this.__xtRawSrc || srcDesc.get.call(this);
      },
      set: function (val) {
        var raw = String(val == null ? "" : val).trim();
        if (isBlobUrl(raw) || this.__xtInternalReset) {
          return srcDesc.set.call(this, raw);
        }
        var str = stripWebOsMediaOption(raw);
        if (str && /:8795\/(?:[st]\/|fix\?)/.test(str)) {
          try {
            var uSan = new URL(str);
            // LuaTV: al adelantar después de "Reparar video" quedaban dos start=...;
            // el relay usaba el primero y el video volvía atrás. Se deja el último.
            var allStarts = uSan.searchParams.getAll("start");
            if (allStarts.length > 1) {
              uSan.searchParams.set("start", allStarts[allStarts.length - 1]);
              str = uSan.toString();
            }
            var stVal = Number(uSan.searchParams.get("start") || 0);
            var totEl = document.getElementById("vod-time-total");
            var totM = String(totEl && totEl.textContent || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
            var totSec = totM ? (totM[3] != null ? (Number(totM[1]) * 3600 + Number(totM[2]) * 60 + Number(totM[3])) : (Number(totM[1]) * 60 + Number(totM[2]))) : 0;
            if (stVal > 0 && ((totSec > 180 && stVal >= totSec - 15) || stVal > 21600)) {
              uSan.searchParams.delete("start");
              str = uSan.toString();
            }
          } catch (_) {}
        }
        // LuaTV: "Reparar video" (H.264) quedaba activo para la película siguiente; vale solo para su título
        if (window.__xtFixVideoActive && window.__xtFixBase && /:8795\/s\//.test(str) && str.split("?")[0] !== window.__xtFixBase) {
          window.__xtFixVideoActive = false;
          window.__xtFixBase = "";
        }
        // LuaTV: HEVC que se recodifica de todos modos → H.264 desde el primer pedido
        if (!window.__xtFixVideoActive && str && /^http:\/\/127\.0\.0\.1:8795\/s\//i.test(str) &&
            window.__xtFixUserOff !== str.split("?")[0] && typeof window.__luaNeedsH264 === "function" && window.__luaNeedsH264()) {
          window.__xtFixVideoActive = true;
          window.__xtFixBase = str.split("?")[0];
        }
        // LuaTV: Ahorro de datos → el relay recodifica a esa altura como máximo (q=720/480/360)
        if (str && /^http:\/\/127\.0\.0\.1:8795\/s\//i.test(str)) {
          var dsCap = 0;
          try { dsCap = Number(localStorage.getItem("luatv.datasaver")) || 0; } catch (_) {}
          try {
            var uQ = new URL(str);
            if (dsCap === 720 || dsCap === 480 || dsCap === 360) uQ.searchParams.set("q", String(dsCap));
            else uQ.searchParams.delete("q");
            str = uQ.toString();
          } catch (_) {}
        }
        if (window.__xtFixVideoActive && str && /^http:\/\/127\.0\.0\.1:8795\/s\//i.test(str) && !/[?&]h264=1(?:&|$)/i.test(str)) {
          str += (str.indexOf("?") >= 0 ? "&" : "?") + "h264=1";
        }
        this.__xtRawSrc = str;
        if (!str) {
          this.__xtMseUrl = "";
          var sp = document.getElementById("screen-player");
          if (!sp || !sp.classList.contains("is-active")) window.__xtFixVideoActive = false;
          this.__xtPendingUrl = "";
          if (window.XuperDesktopMedia) window.XuperDesktopMedia.stop(this);
          return srcDesc.set.call(this, "");
        }
        if (isHlsUrl(str) || isTsUrl(str)) {
          this.__xtPendingUrl = str;
          return;
        }
        this.__xtPendingUrl = "";
        if (window.XuperDesktopMedia) window.XuperDesktopMedia.stop(this);
        var liveBar = document.getElementById("player-infobar");
        window.__xuperDesktopPlayback = {
          url: str,
          title: "LuaTV",
          isLive: !!(liveBar && liveBar.classList.contains("is-active")),
          isHls: false,
          updatedAt: Date.now()
        };
        // LuaTV: el Modo Fluido (MP4 del relay) va por MediaSource (ver desktop-media.js)
        var XM = window.XuperDesktopMedia;
        if (XM && XM.isRelayMp4 && XM.isRelayMp4(str) && XM.relayMseEnabled(str)) {
          startRelayMse(this, str);
          return;
        }
        this.__xtMseUrl = "";
        applyCors(this, str);
        return srcDesc.set.call(this, str);
      }
    });
  }

  // LuaTV: el escalado por GPU (luatv-upscale.js) lee los cuadros del video con WebGL y el amplificador
  // (luatv-audio.js) procesa su sonido con Web Audio; un video de
  // otro origen sin CORS no se puede leer. El relay y el proxy locales responden con
  // Access-Control-Allow-Origin *, así que solo a ellos se les pide en modo CORS (y solo con la
  // función activa: un servidor remoto sin CORS dejaría de cargar).
  function applyCors(el, url) {
    try {
      if ((window.__luaUpscaleCors || window.__luaAudioCors) && /^http:\/\/127\.0\.0\.1:\d+\//.test(String(url || ""))) {
        if (el.crossOrigin !== "anonymous") el.crossOrigin = "anonymous";
      } else if (el.hasAttribute("crossorigin")) {
        el.removeAttribute("crossorigin");
      }
    } catch (_) {}
  }

  function startRelayMse(el, str) {
    el.__xtMseUrl = str;
    el.__xtMseAt = Date.now();
    window.XuperDesktopMedia.loadRelayMse(el, str, function (blobUrl) {
      srcDesc.set.call(el, blobUrl);
    }, function () {
      // sin MediaSource para este video: reproducción directa, como antes
      if (el.__xtRawSrc !== str) return;
      el.__xtMseUrl = "";
      applyCors(el, str);
      srcDesc.set.call(el, str);
      try { origLoad.call(el); } catch (_) {}
      try { var p = origPlay.call(el); if (p && p.catch) p.catch(function () {}); } catch (_) {}
    });
  }

  Element.prototype.removeAttribute = function (name) {
    if (!this.__xtInternalReset && this instanceof HTMLMediaElement && String(name).toLowerCase() === "src") {
      this.__xtMseUrl = "";
      this.__xtRawSrc = "";
      this.__xtPendingUrl = "";
      if (window.XuperDesktopMedia) window.XuperDesktopMedia.stop(this);
    }
    return origRemoveAttr.apply(this, arguments);
  };

  HTMLMediaElement.prototype.load = function () {
    if (this.__xtInDesktopLoad) return origLoad.apply(this, arguments);
    // Modo Fluido por MediaSource: app.js llama load() justo después de poner src; un load()
    // real soltaría la MediaSource. Si es un reintento posterior, se vuelve a abrir el relay.
    if (this.__xtMseUrl && this.__xtRawSrc === this.__xtMseUrl) {
      if (Date.now() - (this.__xtMseAt || 0) < 1500) return;
      startRelayMse(this, this.__xtMseUrl);
      return;
    }
    var url = this.__xtPendingUrl || extractSourceUrl(this);
    if (url && (isHlsUrl(url) || isTsUrl(url)) && window.XuperDesktopMedia) {
      dispatchDesktopLoad(this, url);
      return;
    }
    return origLoad.apply(this, arguments);
  };

  HTMLMediaElement.prototype.play = function () {
    if (this.__xtPendingUrl && window.XuperDesktopMedia && !this.__xtInDesktopLoad) {
      dispatchDesktopLoad(this, this.__xtPendingUrl);
    }
    return origPlay.apply(this, arguments);
  };
})();
