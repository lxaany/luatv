/* =========================================================================
   LuaTV — volumen, controles de la TV en vivo y buscador de canales.

   - window.LuaVolume: un solo volumen para todos los videos de la app, que se
     recuerda entre sesiones (localStorage "luatv.volume.v1"). app.js pone el
     volumen al 100 % en cada cambio de canal; acá se vuelve a aplicar el elegido.
     LuaVolume.control(cls) arma un control (silenciar + barra) reutilizable.
   - Barra de controles debajo del video de la TV en vivo (volumen, canal
     anterior/siguiente, imagen en imagen y pantalla completa).
   - Buscador de canales en la TV en vivo: busca en todos los canales y muestra los
     resultados encima de la lista (reemplaza al panel de búsqueda del reproductor
     de TV, que en PC quedaba descuadrado).
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  var STORE = "luatv.volume.v1";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function clamp(v) { v = Number(v); return isFinite(v) ? Math.max(0, Math.min(1, v)) : 1; }

  var ICON = {
    volHigh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18.5 6.5a8 8 0 0 1 0 11"/></svg>',
    volLow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/></svg>',
    volMute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    pip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  /* ---------------------------------------------------------------------
     Volumen global
     --------------------------------------------------------------------- */
  var state = (function () {
    try { var s = JSON.parse(localStorage.getItem(STORE) || "null"); if (s) return { v: clamp(s.v), m: !!s.m }; } catch (_) {}
    return { v: 1, m: false };
  })();
  var listeners = [];
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (_) {} }
  function apply(video) {
    if (!video || video.tagName !== "VIDEO" || video.hasAttribute("data-lua-own-volume")) return;
    if (Math.abs(video.volume - state.v) > 0.001) { try { video.volume = state.v; } catch (_) {} }
    if (video.muted !== state.m) video.muted = state.m;
  }
  function applyAll() {
    Array.prototype.forEach.call(document.querySelectorAll("video"), apply);
  }
  function changed(silent) {
    save(); applyAll();
    listeners.forEach(function (fn) { try { fn(state); } catch (_) {} });
    if (!silent) feedback();
  }
  function iconFor() { return state.m || state.v === 0 ? ICON.volMute : state.v < 0.5 ? ICON.volLow : ICON.volHigh; }
  function percent() { return Math.round(state.v * 100); }

  // app.js (y hls.js al recrear el video) pueden cambiar el volumen: se vuelve al elegido.
  // Excepción: el botón de sonido de la ventana PiP nativa cambia `muted` del video que está
  // en PiP; ese cambio se adopta como volumen global (si no, se revertía al instante).
  // app.js solo toca el sonido al cargar un canal, por eso se ignora justo después de `loadstart`.
  var lastLoad = 0;
  function fromPip(video) {
    return video === document.pictureInPictureElement && video.muted !== state.m &&
      Date.now() - lastLoad > 1500 && video.readyState >= 2;
  }
  function hookDoc(doc) {
    ["volumechange", "loadstart", "loadedmetadata", "playing"].forEach(function (type) {
      doc.addEventListener(type, function (ev) {
        var v = ev.target;
        if (type === "loadstart") lastLoad = Date.now();
        if (type === "volumechange" && v && v.tagName === "VIDEO" && fromPip(v)) {
          state.m = v.muted;
          if (!state.m && state.v === 0) state.v = 0.5;
          changed(true);
          return;
        }
        apply(v);
      }, true);
    });
  }
  hookDoc(document);

  var toast = null, toastTimer = 0;
  function playerActive() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  function feedback() {
    var text = state.m || state.v === 0 ? "Sin sonido" : "Volumen " + percent() + " %";
    var extra = window.LuaAudio && window.LuaAudio.label ? window.LuaAudio.label() : "";
    if (extra && !(state.m || state.v === 0)) text += " · " + extra;
    if (playerActive() && window.pcPlayerOsd) { window.pcPlayerOsd(iconFor(), text); return; }
    if (!toast) {
      toast = el("div", "lua-vol-toast");
      toast.setAttribute("role", "status");
      (document.getElementById("app") || document.body).appendChild(toast);
    }
    toast.innerHTML = iconFor() + "<span></span>";
    toast.lastChild.textContent = text;
    toast.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("is-on"); }, 1300);
  }

  var LuaVolume = {
    get: function () { return { volume: state.v, muted: state.m }; },
    set: function (v, opts) { state.v = clamp(v); state.m = state.v === 0; changed(opts && opts.silent); },
    step: function (d) { state.v = clamp(Math.round((state.v + d) * 100) / 100); state.m = state.v === 0; changed(); return true; },
    toggleMute: function (opts) {
      if (state.m || state.v === 0) { state.m = false; if (state.v === 0) state.v = 0.5; } else state.m = true;
      changed(opts && opts.silent);
      return state.m;
    },
    onChange: function (fn) { listeners.push(fn); },
    icon: iconFor,
    apply: apply,
    control: control
  };
  window.LuaVolume = LuaVolume;

  /* ---------------------------------------------------------------------
     Imagen en imagen (window.LuaPip)
     La ventana PiP nativa de Chromium solo trae un botón de silencio. Se abre una
     ventana flotante propia (siempre encima, ver main.js) que muestra la imagen
     del video con captureStream(), con barra de volumen, reproducir/pausa y, en la
     TV en vivo, canal anterior/siguiente. El sonido sale del video original, así
     que el volumen global sigue valiendo.
     Si no se puede abrir, se usa el PiP nativo.
     --------------------------------------------------------------------- */
  var pip = null; // { win, video, mirror, opts }
  var PIP_CSS =
    "html,body{margin:0;height:100%;background:#000;overflow:hidden;font:14px 'Segoe UI',system-ui,sans-serif;color:#fff;user-select:none}" +
    ".lp-stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000}" +
    ".lp-stage video{width:100%!important;height:100%!important;object-fit:contain;position:static!important;transform:none!important;inset:auto!important;opacity:1!important;visibility:visible!important;display:block!important}" +
    ".lp-bar{position:fixed;left:0;right:0;bottom:0;display:flex;align-items:center;gap:6px;padding:28px 10px 8px;" +
    "background:linear-gradient(transparent,rgba(0,0,0,.85));transition:opacity .2s}" +
    // sin barra de título: la franja de arriba sirve para arrastrar la ventana
    ".lp-top{position:fixed;left:0;right:0;top:0;display:flex;align-items:center;gap:4px;padding:6px 6px 24px 10px;-webkit-app-region:drag;" +
    "background:linear-gradient(rgba(0,0,0,.75),transparent);transition:opacity .2s}" +
    ".lp-title{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;font-size:13px}" +
    "body.lp-idle .lp-bar,body.lp-idle .lp-top{opacity:0}body.lp-idle{cursor:none}" +
    "button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;" +
    "border-radius:50%;cursor:pointer;color:#fff;flex:none;-webkit-app-region:no-drag}button:hover,button:focus-visible{background:rgba(255,255,255,.18)}" +
    "button svg{width:20px;height:20px}.lp-sp{flex:1}" +
    ".lua-vol{display:flex;align-items:center;gap:4px}" +
    ".lua-vol-range{-webkit-appearance:none;appearance:none;width:96px;height:4px;border-radius:2px;margin:0 4px;cursor:pointer;outline:none;" +
    "background:linear-gradient(90deg,#fff var(--lua-vol,100%),rgba(255,255,255,.3) var(--lua-vol,100%))}" +
    ".lua-vol-range::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;border-radius:50%;background:#fff;border:0}" +
    ".lp-msg{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);background:rgba(0,0,0,.7);padding:8px 14px;border-radius:8px;" +
    "display:flex;align-items:center;gap:8px;opacity:0;transition:opacity .2s;pointer-events:none}.lp-msg.is-on{opacity:1}.lp-msg svg{width:22px;height:22px}";
  var PICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l-4 3 4 3M6 12h9"/></svg>',
    rew: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 7l-5 5 5 5M18 7l-5 5 5 5"/></svg>',
    fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 7l5 5-5 5M6 7l5 5-5 5"/></svg>'
  };
  function pipDoc() { return pip && pip.win && pip.win.document; }
  function pipButton(icon, label, fn) {
    var d = pipDoc(), b = d.createElement("button");
    b.type = "button"; b.innerHTML = icon; b.title = label; b.setAttribute("aria-label", label);
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(b); });
    return b;
  }
  function pipMsg(icon, text) {
    var d = pipDoc(); if (!d) return;
    var m = d.querySelector(".lp-msg");
    m.innerHTML = icon + "<span></span>"; m.lastChild.textContent = text;
    m.classList.add("is-on");
    clearTimeout(pip.msgTimer);
    pip.msgTimer = setTimeout(function () { m.classList.remove("is-on"); }, 1000);
  }
  function buildPipUi() {
    var d = pipDoc(), o = pip.opts, v = pip.video;
    var st = d.createElement("style"); st.textContent = PIP_CSS; d.head.appendChild(st);
    d.title = "LuaTV";
    var stage = d.createElement("div"); stage.className = "lp-stage";
    // Espejo: el <video> real sigue en la ventana principal (moverlo a otra ventana reinicia
    // su MediaSource y el canal se corta); acá se muestra su imagen, sin sonido propio.
    var mirror = d.createElement("video");
    mirror.muted = true; mirror.autoplay = true; mirror.playsInline = true;
    mirror.setAttribute("data-lua-own-volume", "");
    function capture() {
      try { mirror.srcObject = v.captureStream(); var pr = mirror.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (_) {}
    }
    capture();
    pip.mirror = mirror;
    stage.appendChild(mirror);
    d.body.appendChild(stage);

    var top = d.createElement("div"); top.className = "lp-top";
    var title = d.createElement("div"); title.className = "lp-title";
    top.appendChild(title);
    top.appendChild(pipButton(PICON.back, "Volver a la ventana de LuaTV", function () { closePip(); try { window.focus(); } catch (_) {} }));
    top.appendChild(pipButton(ICON.close, "Cerrar (Esc)", function () { closePip(); }));
    d.body.appendChild(top);

    var bar = d.createElement("div"); bar.className = "lp-bar";
    var playBtn = pipButton(PICON.pause, "Reproducir o pausar (espacio)", function () { togglePlay(); });
    function paintPlay() { playBtn.innerHTML = v.paused ? PICON.play : PICON.pause; }
    // al cambiar de canal o de posición el video recarga su fuente: se vuelve a capturar
    v.addEventListener("play", paintPlay); v.addEventListener("pause", paintPlay); v.addEventListener("loadeddata", capture);
    pip.unhook = function () {
      v.removeEventListener("play", paintPlay); v.removeEventListener("pause", paintPlay); v.removeEventListener("loadeddata", capture);
    };
    paintPlay();
    if (o.live) bar.appendChild(pipButton(ICON.prev, "Canal anterior", function () { o.channel(-1); }));
    if (!o.live && o.seek) bar.appendChild(pipButton(PICON.rew, "Atrás 10 s (←)", function () { o.seek(-10); }));
    bar.appendChild(playBtn);
    if (!o.live && o.seek) bar.appendChild(pipButton(PICON.fwd, "Adelante 10 s (→)", function () { o.seek(10); }));
    if (o.live) bar.appendChild(pipButton(ICON.next, "Canal siguiente", function () { o.channel(1); }));
    var sp = d.createElement("div"); sp.className = "lp-sp"; bar.appendChild(sp);
    bar.appendChild(control("lua-vol-pip"));
    d.body.appendChild(bar);
    var msg = d.createElement("div"); msg.className = "lp-msg"; d.body.appendChild(msg);

    function paintTitle() { var t = o.title ? o.title() : ""; if (title.textContent !== t) title.textContent = t || "LuaTV"; }
    paintTitle();
    pip.titleTimer = setInterval(paintTitle, 1000);

    function togglePlay() { if (v.paused) { var p = v.play(); if (p && p.catch) p.catch(function () {}); } else v.pause(); }
    var idle = 0;
    function wake() {
      d.body.classList.remove("lp-idle");
      clearTimeout(idle);
      idle = setTimeout(function () { d.body.classList.add("lp-idle"); }, 2500);
    }
    ["mousemove", "mousedown", "wheel"].forEach(function (n) { d.addEventListener(n, wake, { passive: true }); });
    d.addEventListener("mouseleave", function () { clearTimeout(idle); d.body.classList.add("lp-idle"); });
    stage.addEventListener("click", togglePlay);
    stage.addEventListener("dblclick", function () { closePip(); });
    d.addEventListener("wheel", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest(".lua-vol")) return; // la barra ya lo maneja
      LuaVolume.step(ev.deltaY < 0 ? 0.05 : -0.05); pipMsg(iconFor(), state.m || state.v === 0 ? "Sin sonido" : percent() + " %");
    }, { passive: true });
    d.addEventListener("keydown", function (ev) {
      var k = ev.key, done = true;
      if (k === " " || k === "k" || k === "K") togglePlay();
      else if (k === "ArrowUp" || k === "+") LuaVolume.step(0.05);
      else if (k === "ArrowDown" || k === "-") LuaVolume.step(-0.05);
      else if (k === "m" || k === "M") LuaVolume.toggleMute({ silent: true });
      else if (k === "ArrowLeft" || k === "ArrowRight") {
        var dir = k === "ArrowLeft" ? -1 : 1;
        if (o.live) o.channel(dir); else if (o.seek) o.seek(10 * dir);
      } else if (k === "PageUp" && o.live) o.channel(-1);
      else if (k === "PageDown" && o.live) o.channel(1);
      else if (k === "Escape" || k === "p" || k === "P") closePip();
      else done = false;
      if (done) { ev.preventDefault(); wake(); }
      if (/^(ArrowUp|ArrowDown|\+|-|m|M)$/.test(k)) pipMsg(iconFor(), state.m || state.v === 0 ? "Sin sonido" : percent() + " %");
    });
    wake();
  }
  function pipKeepAwake(on) {
    var d = window.xuperDesktopInfo;
    if (d && d.setPipActive) d.setPipActive(on).catch(function () {});
  }
  /** Suelta la ventana flotante (el video nunca dejó la ventana principal). */
  function putBackPip() {
    if (!pip) return;
    var p = pip; pip = null;
    clearInterval(p.titleTimer); clearTimeout(p.msgTimer);
    if (p.unhook) p.unhook();
    if (p.mirror) { try { p.mirror.srcObject = null; } catch (_) {} }
    pipKeepAwake(false);
    if (p.opts.stayPaused && p.opts.stayPaused()) { try { p.video.pause(); } catch (_) {} }
    if (p.opts.onLeave) { try { p.opts.onLeave(); } catch (_) {} }
  }
  function closePip() {
    if (pip) {
      var w = pip.win;
      putBackPip();
      try { w.close(); } catch (_) {}
      return;
    }
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(function () {});
  }
  /**
   * opts: { live, title(), channel(d), seek(s), onEnter(), onLeave(), stayPaused(), fail(msg) }
   */
  function openPip(video, opts) {
    opts = opts || {};
    var fail = opts.fail || function () {};
    if (!video || video.readyState < 1) { fail("Espera a que cargue el video"); return; }
    var open = pipWindowOpener();
    if (!open) {
      if (!document.pictureInPictureEnabled) { fail("La imagen en imagen no está disponible"); return; }
      video.requestPictureInPicture().catch(function () { fail("No se pudo abrir la imagen en imagen"); });
      return;
    }
    var w = video.videoWidth || 16, h = video.videoHeight || 9;
    var width = 480, height = Math.round(width * h / w);
    if (!(height > 150 && height < 600)) height = 270;
    open(width, height).then(function (win) {
      if (pip) closePip();
      pip = { win: win, video: video, opts: opts };
      buildPipUi();
      pipKeepAwake(true);
      win.addEventListener("pagehide", function () { if (pip && pip.win === win) putBackPip(); });
      if (opts.onEnter) { try { opts.onEnter(); } catch (_) {} }
    }).catch(function () {
      // sin la ventana propia, al menos la nativa
      video.requestPictureInPicture().catch(function () { fail("No se pudo abrir la imagen en imagen"); });
    });
  }
  /**
   * Cómo abrir la ventana flotante. En LuaTV (Electron) es una ventana normal "luatv-pip"
   * que main.js deja siempre encima; en un navegador, Document Picture-in-Picture.
   */
  function pipWindowOpener() {
    if (window.xuperDesktopInfo) {
      return function (width, height) {
        var sw = screen.availWidth || 1920, sh = screen.availHeight || 1080;
        var left = (screen.availLeft || 0) + sw - width - 24, top = (screen.availTop || 0) + sh - height - 64;
        var win = window.open("about:blank", "luatv-pip", "width=" + width + ",height=" + height + ",left=" + left + ",top=" + top);
        if (!win) return Promise.reject(new Error("bloqueada"));
        try { win.focus(); } catch (_) {}
        return Promise.resolve(win);
      };
    }
    if (window.documentPictureInPicture) {
      return function (width, height) { return window.documentPictureInPicture.requestWindow({ width: width, height: height }); };
    }
    return null;
  }
  window.LuaPip = {
    open: openPip,
    close: closePip,
    /** El video que está en la ventana PiP (propia o nativa), o null. */
    video: function () { return pip ? pip.video : document.pictureInPictureElement || null; },
    /** El video que está en la ventana PiP propia (no la nativa), o null. */
    held: function () { return pip ? pip.video : null; },
    active: function () { return !!(pip || document.pictureInPictureElement); }
  };

  /** Control de volumen: botón silenciar (enfocable) + barra (mouse y rueda). */
  function control(extraCls) {
    var wrap = el("div", "lua-vol " + (extraCls || ""));
    var btn = el("button", "lua-vol-btn focusable");
    btn.type = "button";
    var range = el("input", "lua-vol-range");
    range.type = "range"; range.min = "0"; range.max = "100"; range.step = "1";
    range.setAttribute("aria-label", "Volumen");
    function paint() {
      btn.innerHTML = iconFor();
      var muted = state.m || state.v === 0;
      btn.setAttribute("aria-label", muted ? "Activar sonido" : "Silenciar");
      btn.title = (muted ? "Activar sonido" : "Silenciar") + " (+ y − cambian el volumen)";
      var val = muted ? 0 : percent();
      range.value = String(val);
      range.style.setProperty("--lua-vol", val + "%");
      range.setAttribute("aria-valuetext", muted ? "Sin sonido" : val + " %");
    }
    btn._activate = function () { LuaVolume.toggleMute({ silent: true }); };
    btn.addEventListener("click", function (ev) { ev.stopPropagation(); LuaVolume.toggleMute({ silent: true }); });
    range.addEventListener("input", function (ev) { ev.stopPropagation(); LuaVolume.set(Number(range.value) / 100, { silent: true }); });
    range.addEventListener("click", function (ev) { ev.stopPropagation(); });
    range.addEventListener("keydown", function (ev) { ev.stopPropagation(); }); // las flechas mueven la barra, no la navegación
    wrap.addEventListener("wheel", function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      LuaVolume.step(ev.deltaY < 0 ? 0.05 : -0.05);
    }, { passive: false });
    wrap.appendChild(btn); wrap.appendChild(range);
    LuaVolume.onChange(paint);
    paint();
    return wrap;
  }

  /* ---------------------------------------------------------------------
     TV en vivo: barra de controles debajo del video
     --------------------------------------------------------------------- */
  function liveVideo() { return document.querySelector(".live-main .live-preview-video"); }
  function liveRows() { return Array.prototype.slice.call(document.querySelectorAll(".live-list .live-row")); }
  // Un clic en la fila cambia el canal en la vista previa (activarla abre la pantalla completa)
  function playRow(r) { r.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }
  function stepChannel(d) {
    var rows = liveRows();
    var cur = document.querySelector(".live-list .live-row.is-current");
    var i = rows.indexOf(cur);
    var target = i >= 0 ? rows[i + d] : rows[0];
    if (target) {
      playRow(target);
      try { target.scrollIntoView({ block: "nearest" }); } catch (_) {}
      return;
    }
    // la fila vecina todavía no está dibujada: usar el índice de app.js
    var x = window.__xuper, list = (x && x.channels) || [];
    if (!x || !x.liveChannel || !list.length) return;
    var n = x.state.channel;
    for (var k = 0; k < list.length; k++) {
      n = (n + d + list.length) % list.length;
      if (!x.channelAllowed || x.channelAllowed(n)) { x.liveChannel(n); return; }
    }
  }
  function livePip() {
    if (window.LuaPip.active()) { closePip(); return; }
    var v = liveVideo();
    if (!v || v.readyState < 1) { feedbackMsg(ICON.pip, "Espera a que cargue el canal"); return; }
    openPip(v, {
      live: true,
      title: function () { var n = document.querySelector(".live-main .live-channel") || document.querySelector(".live-channel"); return n ? n.textContent.trim() : "TV en vivo"; },
      channel: function (d) { stepChannel(d); },
      // si al volver ya no estás en la TV en vivo, el canal se pausa (como hace app.js al salir)
      stayPaused: function () { return !liveVisible(); },
      fail: function (msg) { feedbackMsg(ICON.pip, msg); }
    });
  }
  function liveVisible() {
    var home = document.getElementById("screen-home"), page = document.querySelector("#home-pages > .home-page.is-current");
    return !!(home && home.classList.contains("is-active") && page && page.querySelector(".live-list"));
  }
  // Si empieza otro video (película, tráiler, detalle) mientras la TV en vivo está en PiP, se cierra.
  document.addEventListener("play", function (ev) {
    var t = ev.target;
    if (pip && pip.opts.live && t && t.tagName === "VIDEO" && t !== pip.video) closePip();
  }, true);
  function feedbackMsg(icon, text) {
    if (!toast) { feedback(); }
    toast.innerHTML = icon + "<span></span>";
    toast.lastChild.textContent = text;
    toast.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("is-on"); }, 1600);
  }
  function iconBtn(icon, label, fn, cls) {
    var b = el("button", "lua-lc-btn focusable " + (cls || ""));
    b.type = "button";
    b.innerHTML = icon;
    b.setAttribute("aria-label", label);
    b.title = label;
    b._activate = function () { fn(b); };
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(b); });
    return b;
  }
  function buildLiveControls() {
    var box = el("div", "lua-live-ctrls");
    box.setAttribute("role", "toolbar");
    box.setAttribute("aria-label", "Controles de la TV en vivo");
    box.appendChild(control("lua-vol-live"));
    box.appendChild(el("span", "lua-lc-sep"));
    box.appendChild(iconBtn(ICON.prev, "Canal anterior", function () { stepChannel(-1); }));
    box.appendChild(iconBtn(ICON.next, "Canal siguiente", function () { stepChannel(1); }));
    box.appendChild(el("span", "lua-lc-sep"));
    box.appendChild(iconBtn(ICON.pip, "Imagen en imagen", livePip));
    box.appendChild(iconBtn(ICON.full, "Pantalla completa", function () {
      var f = document.querySelector(".live-main .live-fullscreen");
      if (f && f._activate) f._activate(); else if (f) f.click();
    }));
    return box;
  }
  function mountLiveControls() {
    var bar = document.querySelector(".lua-epg-bar");
    if (!bar || bar.querySelector(".lua-live-ctrls")) return;
    bar.insertBefore(buildLiveControls(), bar.firstChild);
  }

  /* ---------------------------------------------------------------------
     TV en vivo: buscador de canales
     La lista de app.js se dibuja por partes (solo unas decenas de filas en el DOM),
     así que se busca en la lista completa (__xuper.channels) y se muestran los
     resultados en un panel propio encima de la lista. Elegir uno lo pone en la
     vista previa (__xuper.liveChannel), igual que un clic en la lista.
     --------------------------------------------------------------------- */
  var MAX_RESULTS = 200;
  var search = null; // { box, input, count, panel, query, items }
  function norm(s) {
    return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  }
  function allChannels() { var x = window.__xuper; return (x && x.channels) || []; }
  function allowed(i) { var x = window.__xuper; return !x || !x.channelAllowed || x.channelAllowed(i); }
  function findChannels(q) {
    q = norm(q);
    if (!q) return [];
    var words = q.split(" "), list = allChannels(), out = [];
    for (var i = 0; i < list.length && out.length < MAX_RESULTS; i++) {
      var c = list[i];
      if (!c || !allowed(i)) continue;
      var hay = norm((c.name || "") + " " + (c.category || "") + " " + (c.index != null ? c.index : ""));
      var ok = true;
      for (var w = 0; w < words.length; w++) if (hay.indexOf(words[w]) < 0) { ok = false; break; }
      if (ok) out.push(i);
    }
    // primero los que empiezan con lo buscado
    out.sort(function (a, b) {
      var sa = norm(list[a].name).indexOf(q) === 0 ? 0 : 1, sb = norm(list[b].name).indexOf(q) === 0 ? 0 : 1;
      return sa - sb || a - b;
    });
    return out;
  }
  function currentChannel() { var x = window.__xuper; return x && x.state ? x.state.channel : -1; }
  function playChannel(i) {
    var x = window.__xuper;
    if (x && x.liveChannel) x.liveChannel(i);
    paintCurrent();
  }
  function paintCurrent() {
    if (!search) return;
    var cur = currentChannel();
    Array.prototype.forEach.call(search.panel.querySelectorAll(".lua-lr"), function (b) {
      b.classList.toggle("is-current", b._channel === cur);
    });
  }
  function renderResults() {
    var panel = search.panel, q = search.query;
    panel.innerHTML = "";
    if (!norm(q)) { panel.hidden = true; search.count.textContent = ""; return; }
    panel.hidden = false;
    var idx = findChannels(q), list = allChannels();
    search.count.textContent = idx.length >= MAX_RESULTS ? MAX_RESULTS + "+ canales" : idx.length === 1 ? "1 canal" : idx.length + " canales";
    if (!idx.length) {
      panel.appendChild(el("div", "lua-sf-empty", "No hay canales que coincidan con “" + q + "”."));
      return;
    }
    idx.forEach(function (i) {
      var c = list[i];
      var b = el("button", "lua-lr");
      b.type = "button";
      b._channel = i;
      var logo = el("span", "lua-lr-logo");
      if (c.logo) { var im = el("img"); im.alt = ""; im.loading = "lazy"; im.src = c.logo; im.onerror = function () { this.remove(); }; logo.appendChild(im); }
      b.appendChild(logo);
      var txt = el("span", "lua-lr-txt");
      txt.appendChild(el("span", "lua-lr-name", c.name || "Canal"));
      if (c.category) txt.appendChild(el("span", "lua-lr-cat", c.category));
      b.appendChild(txt);
      if (c.index != null) b.appendChild(el("span", "lua-lr-num", String(c.index)));
      b.setAttribute("aria-label", (c.name || "Canal") + (c.index != null ? ", canal " + c.index : ""));
      b.addEventListener("click", function (ev) { ev.stopPropagation(); playChannel(i); b.focus(); });
      panel.appendChild(b);
    });
    paintCurrent();
  }
  function resultButtons() { return search ? Array.prototype.slice.call(search.panel.querySelectorAll(".lua-lr")) : []; }
  function openSearch() {
    var page = document.querySelector("#home-pages > .home-page.is-current");
    var fast = page && page.querySelector(".live-fast");
    var list = page && page.querySelector(".live-list");
    if (!fast || !list) return;
    if (search) { search.input.focus(); return; }
    var box = el("div", "lua-live-search");
    box.style.left = fast.offsetLeft + "px";
    box.style.top = fast.offsetTop + "px";
    box.style.width = fast.offsetWidth + "px";
    box.style.height = fast.offsetHeight + "px";
    var ic = el("span", "lua-ls-ic"); ic.innerHTML = ICON.search;
    var input = el("input", "lua-ls-input");
    input.type = "search";
    input.placeholder = "Buscar canal";
    input.setAttribute("aria-label", "Buscar canal por nombre o número");
    input.setAttribute("autocomplete", "off");
    var count = el("span", "lua-ls-count");
    count.setAttribute("aria-live", "polite");
    var close = el("button", "lua-ls-close");
    close.type = "button"; close.innerHTML = ICON.close;
    close.setAttribute("aria-label", "Cerrar la búsqueda"); close.title = "Cerrar la búsqueda (Esc)";
    box.appendChild(ic); box.appendChild(input); box.appendChild(count); box.appendChild(close);
    var panel = el("div", "lua-live-results");
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", "Resultados de la búsqueda de canales");
    panel.hidden = true;
    panel.style.left = list.offsetLeft + "px";
    panel.style.top = list.offsetTop + "px";
    panel.style.width = list.offsetWidth + "px";
    panel.style.height = list.offsetHeight + "px";
    fast.parentNode.appendChild(box);
    fast.parentNode.appendChild(panel);
    fast.classList.add("lua-ls-hidden");
    search = { box: box, input: input, count: count, panel: panel, query: "" };
    var timer = 0;
    input.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(function () { if (search) { search.query = input.value; renderResults(); } }, 120);
    });
    input.addEventListener("keydown", function (ev) {
      ev.stopPropagation(); // que app.js no use las teclas mientras se escribe
      if (ev.key === "Escape") { ev.preventDefault(); closeSearch(); return; }
      if (ev.key === "ArrowDown" || ev.key === "Enter") {
        clearTimeout(timer);
        if (search.query !== input.value) { search.query = input.value; renderResults(); }
        var first = resultButtons()[0];
        if (!first) return;
        ev.preventDefault();
        if (ev.key === "Enter") playChannel(first._channel);
        first.focus();
      }
    });
    panel.addEventListener("keydown", function (ev) {
      var btns = resultButtons(), i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      ev.stopPropagation();
      if (ev.key === "ArrowDown") { ev.preventDefault(); if (i < btns.length - 1) btns[i + 1].focus(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); if (i > 0) btns[i - 1].focus(); else input.focus(); }
      else if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); playChannel(btns[i]._channel); }
      else if (ev.key === "Escape") { ev.preventDefault(); input.focus(); input.select(); }
      else if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey) { input.focus(); } // seguir escribiendo
    });
    close.addEventListener("click", function (ev) { ev.stopPropagation(); closeSearch(); });
    setTimeout(function () { input.focus(); }, 0);
  }
  function closeSearch() {
    if (!search) return;
    var page = document.querySelector("#home-pages > .home-page.is-current");
    var fast = (page && page.querySelector(".live-fast")) || document.querySelector(".live-fast.lua-ls-hidden");
    search.box.remove();
    search.panel.remove();
    search = null;
    if (fast) fast.classList.remove("lua-ls-hidden");
    var btn = fast && fast.querySelector(".f-srch");
    if (btn) btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  }
  // El botón de búsqueda de la lista abre este buscador (mouse y teclado)
  document.addEventListener("click", function (ev) {
    var b = ev.target && ev.target.closest && ev.target.closest(".live-fast .f-srch");
    if (!b) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    openSearch();
  }, true);
  function patchSearchButton() {
    var b = document.querySelector(".live-fast .f-srch");
    if (b && !b._luaSearch) { b._luaSearch = true; b._activate = openSearch; }
  }

  /* ---------------------------------------------------------------------
     Mantenimiento: app.js rearma la TV en vivo al cambiar de pestaña/categoría
     --------------------------------------------------------------------- */
  function livePageActive() {
    var page = document.querySelector("#home-pages > .home-page.is-current");
    return !!(page && page.querySelector(".live-main"));
  }
  var lastCur = -2;
  setInterval(function () {
    mountLiveControls();
    patchSearchButton();
    if (search && (!livePageActive() || !document.body.contains(search.box))) closeSearch();
    if (search && currentChannel() !== lastCur) { lastCur = currentChannel(); paintCurrent(); }
  }, 500);
  applyAll();
})();
