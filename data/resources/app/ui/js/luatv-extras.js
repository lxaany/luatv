/* =========================================================================
   LuaTV — Mini reproductor, tráileres, accesibilidad y paneles de Ajustes
   "Episodios y tráileres", "Accesibilidad" y "Escritorio".
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;
  var root = document.documentElement;

  /* =====================================================================
     1. Accesibilidad
     ===================================================================== */
  var A11Y = "luatv.a11y";
  var a11y = Object.assign({ text: 0, contrast: false, motion: false, focus: false, announce: false, barMs: 3600 }, K.get(A11Y, {}));
  function setA11y(k, v) { a11y[k] = v; K.set(A11Y, a11y); applyA11y(); }
  function applyA11y() {
    root.classList.toggle("lua-text-1", a11y.text === 1);
    root.classList.toggle("lua-text-2", a11y.text === 2);
    root.classList.toggle("lua-contrast", !!a11y.contrast);
    root.classList.toggle("lua-reduce-motion", !!a11y.motion);
    root.classList.toggle("lua-focus-strong", !!a11y.focus);
    window.__luaBarMs = a11y.barMs > 3600 ? a11y.barMs : 0;
    if (a11y.motion) stopTrailer();
  }
  // Seguir la preferencia del sistema la primera vez
  try {
    if (!K.get(A11Y, null) && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) a11y.motion = true;
  } catch (_) {}
  applyA11y();

  // Anunciar el elemento con foco a los lectores de pantalla (Narrador, NVDA).
  // La navegación de la app mueve una clase, no el foco real, así que se usa una región aria-live.
  var live = el("div", "lua-sr");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("role", "status");
  document.body.appendChild(live);
  var lastSaid = "", sayTimer = null;
  function describe(n) {
    var t = n.getAttribute("aria-label") || n.getAttribute("title") || "";
    if (!t) {
      var tt = n.querySelector && n.querySelector(".p-title, .row-name, .lua-scard-title, .settings-label, .d-name");
      t = (tt ? tt.textContent : n.textContent || "").replace(/\s+/g, " ").trim();
    }
    if (n._item && n._item.title && t.indexOf(n._item.title) < 0) t = n._item.title + (t ? ", " + t : "");
    return t.slice(0, 160);
  }
  new MutationObserver(function (recs) {
    if (!a11y.announce) return;
    for (var i = recs.length - 1; i >= 0; i--) {
      var n = recs[i].target;
      if (n.classList && n.classList.contains("is-focused")) {
        clearTimeout(sayTimer);
        sayTimer = setTimeout(function () {
          var t = describe(n);
          if (t && t !== lastSaid) { lastSaid = t; live.textContent = t; }
        }, 160);
        return;
      }
    }
  }).observe(document.getElementById("app") || document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });

  K.panel("a11y",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4.5" r="1.8"/><path d="M5 8.5l7 1.5 7-1.5M12 10v4.5M12 14.5l-3.5 6M12 14.5l3.5 6"/></svg>',
    function () {
      var panel = K.basePanel("Accesibilidad", "Opciones para ver, leer y manejar LuaTV con más comodidad. Se aplican al instante.");
      var c1 = K.card("Lectura");
      c1.appendChild(K.choice("Tamaño del texto", "Títulos, nombres de canales, sinopsis y menús",
        [{ v: 0, label: "Normal" }, { v: 1, label: "Grande" }, { v: 2, label: "Muy grande" }],
        function () { return a11y.text; }, function (v) { setA11y("text", v); }));
      c1.appendChild(K.toggle("Alto contraste", "Textos secundarios más claros, bordes visibles y fondos más oscuros",
        function () { return a11y.contrast; }, function (v) { setA11y("contrast", v); }));
      panel.appendChild(c1);
      var c2 = K.card("Navegación");
      c2.appendChild(K.toggle("Foco más visible", "Marco blanco grueso alrededor del elemento seleccionado",
        function () { return a11y.focus; }, function (v) { setA11y("focus", v); }));
      c2.appendChild(K.toggle("Anunciar la selección", "Lee en voz alta (con Narrador o NVDA) el elemento seleccionado al moverse con el teclado o el mando",
        function () { return a11y.announce; }, function (v) { setA11y("announce", v); if (v) live.textContent = "Anuncios activados"; }));
      panel.appendChild(c2);
      var c3 = K.card("Movimiento y reproductor");
      c3.appendChild(K.toggle("Reducir movimiento", "Sin animaciones, sin cambio automático del banner y sin tráileres",
        function () { return a11y.motion; }, function (v) { setA11y("motion", v); }));
      c3.appendChild(K.choice("Barra del reproductor visible", "Tiempo antes de ocultarse sin mover el mouse",
        [{ v: 3600, label: "4 s" }, { v: 8000, label: "8 s" }, { v: 15000, label: "15 s" }],
        function () { return a11y.barMs; }, function (v) { setA11y("barMs", v); }));
      c3.appendChild(el("p", "lua-help", "El tamaño y el fondo de los subtítulos se cambian en Ajustes → Reproducción."));
      panel.appendChild(c3);
      return panel;
    });

  /* =====================================================================
     2. Mini reproductor de la TV en vivo
     ===================================================================== */
  var MINI = "luatv.mini";
  function miniEnabled() { return K.get(MINI, true) !== false; }
  var mini = null, miniVideo = null, miniHome = null, miniNext = null;
  function previewVideo() { return document.querySelector(".live-preview-video"); }
  function liveMain() { return document.querySelector(".live-main"); }

  // app.js pregunta esto al salir de la pestaña de TV en vivo (si devuelve true, no corta el video)
  window.__luaMiniKeep = function () {
    // la TV en vivo está en la ventana PiP propia: se deja sonando allá
    var held = window.LuaPip && window.LuaPip.held();
    if (held && held.classList.contains("live-preview-video")) return true;
    var v = previewVideo(), m = liveMain();
    if (!miniEnabled() || !v || !m || v.paused || !m.classList.contains("is-preview-playing")) return false;
    setTimeout(openMini, 0);
    return true;
  };

  function openMini() {
    var v = previewVideo();
    if (!v || mini) return;
    miniVideo = v; miniHome = v.parentNode; miniNext = v.nextSibling;
    mini = el("div", "lua-mini");
    mini.setAttribute("role", "region");
    mini.setAttribute("aria-label", "Mini reproductor de TV en vivo");
    var stage = el("div", "lua-mini-stage");
    mini.appendChild(stage);
    var bar = el("div", "lua-mini-bar");
    var name = el("div", "lua-mini-name", (document.querySelector(".live-channel") || {}).textContent || "TV en vivo");
    bar.appendChild(name);
    if (window.LuaVolume) bar.appendChild(window.LuaVolume.control("lua-vol-mini"));
    else {
      var mute = miniBtn(v.muted ? "unmute" : "mute", v.muted ? "Activar sonido" : "Silenciar", function () {
        v.muted = !v.muted;
        mute.innerHTML = ICON[v.muted ? "unmute" : "mute"];
        mute.setAttribute("aria-label", v.muted ? "Activar sonido" : "Silenciar");
        mute.title = mute.getAttribute("aria-label");
      });
      bar.appendChild(mute);
    }
    bar.appendChild(miniBtn("expand", "Volver a la TV en vivo", backToLive));
    bar.appendChild(miniBtn("close", "Cerrar el mini reproductor", function () { closeMini(true); }));
    mini.appendChild(bar);
    stage.addEventListener("click", backToLive);
    (document.getElementById("app") || document.body).appendChild(mini);
    stage.appendChild(v); // mover el mismo <video>: sigue reproduciendo sin cortes
    if (v.paused) v.play().catch(function () {});
  }
  var ICON = {
    mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/></svg>',
    unmute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
    expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };
  function miniBtn(icon, label, fn) {
    var b = el("button", "lua-mini-btn");
    b.type = "button";
    b.innerHTML = ICON[icon];
    b.setAttribute("aria-label", label);
    b.title = label;
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
    return b;
  }
  function putBack() {
    if (!miniVideo || !miniHome) return;
    if (miniNext && miniNext.parentNode === miniHome) miniHome.insertBefore(miniVideo, miniNext);
    else miniHome.insertBefore(miniVideo, miniHome.firstChild);
  }
  /** stop=true corta el canal (como hace app.js al salir de la pestaña). */
  function closeMini(stop) {
    if (!mini) return;
    var v = miniVideo;
    putBack();
    mini.remove();
    mini = null; miniVideo = null;
    if (stop && v) {
      try { v.pause(); } catch (_) {}
      v.removeAttribute("src");
      try { v.load(); } catch (_) {}
      var m = liveMain();
      if (m) m.classList.remove("is-preview-playing", "is-preview-loading");
    }
  }
  function backToLive() {
    var tab = document.querySelector("#home-tabs .tab-item");
    if (window.__xuper && window.__xuper.selectTab) { try { window.__xuper.selectTab(0); } catch (_) { if (tab) tab.click(); } }
    else if (tab) tab.click();
  }
  function livePageCurrent() {
    var page = document.querySelector("#home-pages > .home-page.is-current");
    return !!(page && page.querySelector(".live-list"));
  }
  // Volver a la pestaña de TV en vivo → el video vuelve a su lugar; reproductor a pantalla completa → se corta
  setInterval(function () {
    if (!mini) return;
    if (K.playerActive()) { closeMini(true); return; }
    var home = document.getElementById("screen-home");
    if (home && home.classList.contains("is-active") && livePageCurrent()) { closeMini(false); return; }
    var n = document.querySelector(".live-channel");
    var nm = mini.querySelector(".lua-mini-name");
    if (n && nm && nm.textContent !== n.textContent) nm.textContent = n.textContent;
  }, 300);
  // Si empieza a sonar otro video (detalle, tráiler, reproductor), se cierra el mini
  document.addEventListener("play", function (ev) {
    if (mini && ev.target !== miniVideo && ev.target.tagName === "VIDEO") closeMini(true);
  }, true);

  /* =====================================================================
     3. Tráileres en el banner del inicio
     ===================================================================== */
  var TR = "luatv.trailers";
  function trCfg() { return Object.assign({ on: true, sound: false, delay: 6 }, K.get(TR, {})); }
  var trTimer = null, trFrame = null, trHero = null, trItem = null, trSeq = 0, trPending = false, trWatch = null;
  function stopTrailer() {
    clearTimeout(trTimer); trTimer = null;
    clearTimeout(trWatch); trWatch = null;
    trSeq++; trPending = false;
    if (trFrame) { trFrame.remove(); trFrame = null; }
    // en todos los banners (no solo el último): si uno quedaba con "lua-trailer-wait" no volvía a rotar
    Array.prototype.forEach.call(document.querySelectorAll(".pc-hero"), function (h) {
      h.classList.remove("lua-trailer-on", "lua-trailer-ready", "lua-trailer-wait");
      var c = h.querySelector(".lua-trailer-ctl"); if (c) c.remove();
    });
    trItem = null;
  }
  /** El tráiler terminó o no se pudo ver: se cierra y el banner sigue con el próximo título. */
  function trailerDone(advance) {
    var h = trHero;
    stopTrailer();
    if (advance && h && h._hero && h._hero.next && heroVisible(h)) h._hero.next();
  }
  // Mensajes del reproductor de YouTube (enablejsapi): estado 1 = reproduciendo, 0 = terminó
  window.addEventListener("message", function (ev) {
    if (!trFrame || ev.source !== trFrame.contentWindow) return;
    if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(ev.origin)) return;
    var d; try { d = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data; } catch (_) { return; }
    if (!d) return;
    trFrame._luaGotMsg = true;
    var st = d.event === "onStateChange" ? d.info : (d.event === "infoDelivery" && d.info && d.info.playerState != null ? d.info.playerState : null);
    if (d.event === "onError") { if (trFrame._luaNext) trFrame._luaNext(); return; }
    if (st === 1 && trHero && !trHero.classList.contains("lua-trailer-ready")) {
      // ya se ve el video: se muestra (la interfaz de YouTube se va en ~1 s)
      var f0 = trFrame;
      setTimeout(function () { if (trFrame === f0 && trHero) trHero.classList.add("lua-trailer-ready"); }, 900);
    }
    if (st === 0) trailerDone(true);
  });
  function heroVisible(h) {
    if (!h || !h.isConnected) return false;
    var home = document.getElementById("screen-home");
    if (!home || !home.classList.contains("is-active") || document.hidden) return false;
    var r = h.getBoundingClientRect();
    return r.height > 100 && r.bottom > window.innerHeight * 0.35 && r.top < window.innerHeight * 0.5;
  }
  function scheduleTrailer(h, item) {
    stopTrailer();
    var cfg = trCfg();
    if (!cfg.on || a11y.motion || !item || !window.LuaArt || !window.LuaArt.enabled || !window.LuaArt.enabled()) return;
    trHero = h;
    // mientras espera, el banner no rota (si rotara antes del retraso nunca habría tráiler)
    h.classList.add("lua-trailer-wait");
    var seq = trSeq;
    // se busca ya (TMDB puede tardar varios segundos) y se muestra al cumplirse el retraso
    var keyP = window.LuaArt.details ? window.LuaArt.details(item).then(function (d) { return (d && d.trailers) || []; })
      : window.LuaArt.trailerFor(item).then(function (k) { return k ? [k] : []; });
    keyP.catch(function () {});
    trTimer = setTimeout(function () {
      trTimer = null;
      if (!heroVisible(h)) { h.classList.remove("lua-trailer-wait"); return; }
      trPending = true;
      keyP.then(function (keys) {
        if (seq !== trSeq) { if (trHero !== h) h.classList.remove("lua-trailer-wait"); return; } // se canceló o se programó otro
        trPending = false;
        h.classList.remove("lua-trailer-wait");
        if (!keys || !keys.length || !heroVisible(h) || trHero !== h || !h._hero || h._hero.items[h._hero.index].item !== item) return;
        playTrailer(h, item, keys, 0);
      }, function () { if (seq === trSeq) { trPending = false; h.classList.remove("lua-trailer-wait"); } });
    }, Math.max(2, cfg.delay) * 1000);
  }
  // API del reproductor embebido (enablejsapi=1): hay que anunciarse con "listening"
  function ytCmd(f, func, args) {
    try {
      var w = f.contentWindow;
      w.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*");
      w.postMessage(JSON.stringify({ event: "command", func: func, args: args || [], id: 1, channel: "widget" }), "*");
    } catch (_) {}
  }
  function playTrailer(h, item, keys, ki) {
    var cfg = trCfg();
    var key = keys[ki];
    trItem = item;
    var f = el("iframe", "lua-trailer");
    // si YouTube no deja ver este video (bloqueado para insertar, borrado…) se prueba el siguiente
    f._luaNext = function () {
      if (trFrame !== f) return;
      var hh = trHero;
      stopTrailer();
      if (keys[ki + 1] && hh && heroVisible(hh)) { trHero = hh; playTrailer(hh, item, keys, ki + 1); }
      else if (hh && hh._hero) hh._hero.nextAt = Date.now() + 2500; // sin tráiler: el banner sigue rotando
    };
    // si en 15 s no empezó a reproducirse, se da por perdido; y ninguno dura más de 4 min
    clearTimeout(trWatch);
    trWatch = setTimeout(function () { if (trFrame === f && f._luaGotMsg && !h.classList.contains("lua-trailer-ready")) f._luaNext(); }, 15000);
    setTimeout(function () { if (trFrame === f) trailerDone(true); }, 240000);
    f.setAttribute("allow", "autoplay; encrypted-media");
    f.setAttribute("tabindex", "-1");
    f.setAttribute("aria-hidden", "true");
    f.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    f.src = "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(key) +
      "?autoplay=1&mute=" + (cfg.sound ? 0 : 1) + "&controls=0&rel=0&playsinline=1&modestbranding=1&iv_load_policy=3&disablekb=1&fs=0&enablejsapi=1";
    var bgs = h.querySelectorAll(".pc-hero-bg");
    var after = bgs[bgs.length - 1];
    after.parentNode.insertBefore(f, after.nextSibling);
    trFrame = f;
    h.classList.add("lua-trailer-on");
    f.addEventListener("load", function () {
      // el parámetro mute=1 no siempre se respeta: forzar el silencio por la API varias veces
      // mientras el reproductor arranca
      [0, 300, 800, 1500, 2500, 4000].forEach(function (ms) {
        setTimeout(function () { if (trFrame !== f) return; if (muted) ytCmd(f, "mute"); else ytCmd(f, "setVolume", [trVol]); }, ms);
      });
      // "listening" otra vez por si el reproductor tardó en estar listo (así manda su estado)
      [1000, 3000, 6000].forEach(function (ms) { setTimeout(function () { if (trFrame === f) ytCmd(f, "getPlayerState"); }, ms); });
      // si el reproductor no manda su estado, se muestra igual a los 3 s (como antes)
      setTimeout(function () { if (trFrame === f && !f._luaGotMsg) h.classList.add("lua-trailer-ready"); }, 3000);
    });
    var ctl = el("div", "lua-trailer-ctl");
    // con el mini reproductor de la TV en vivo sonando, el tráiler arranca siempre en silencio
    var muted = !cfg.sound || !!mini || !!window.__luaRadioOn;   // tampoco encima de la radio
    // Volumen propio del tráiler (empieza silenciado salvo que se elija lo contrario en Ajustes)
    var trVol = Math.round(((window.LuaVolume && window.LuaVolume.get().volume) || 1) * 100) || 100;
    var snd = el("div", "lua-vol lua-vol-trailer");
    var sndBtn = el("button", "lua-vol-btn");
    sndBtn.type = "button";
    var sndRange = el("input", "lua-vol-range");
    sndRange.type = "range"; sndRange.min = "0"; sndRange.max = "100"; sndRange.step = "1";
    sndRange.setAttribute("aria-label", "Volumen del tráiler");
    function paintSnd() {
      var off = muted || trVol === 0;
      sndBtn.innerHTML = ICON[off ? "unmute" : "mute"];
      sndBtn.setAttribute("aria-label", off ? "Activar sonido del tráiler" : "Silenciar el tráiler");
      sndBtn.title = sndBtn.getAttribute("aria-label");
      sndRange.value = String(off ? 0 : trVol);
      sndRange.style.setProperty("--lua-vol", (off ? 0 : trVol) + "%");
    }
    paintSnd();
    sndBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      muted = !muted;
      if (!muted && trVol === 0) trVol = 50;
      paintSnd();
      if (!muted) ytCmd(f, "setVolume", [trVol]);
      ytCmd(f, muted ? "mute" : "unMute");
    });
    sndRange.addEventListener("click", function (ev) { ev.stopPropagation(); });
    sndRange.addEventListener("keydown", function (ev) { ev.stopPropagation(); });
    sndRange.addEventListener("input", function (ev) {
      ev.stopPropagation();
      trVol = Number(sndRange.value) || 0;
      var wasMuted = muted;
      muted = trVol === 0;
      paintSnd();
      ytCmd(f, "setVolume", [trVol]);
      if (muted) ytCmd(f, "mute"); else if (wasMuted) ytCmd(f, "unMute");
    });
    snd.appendChild(sndBtn); snd.appendChild(sndRange);
    var stop = el("button", "lua-trailer-btn");
    stop.type = "button";
    stop.innerHTML = ICON.close;
    stop.setAttribute("aria-label", "Cerrar el tráiler");
    stop.title = "Cerrar el tráiler";
    stop.addEventListener("click", function (ev) { ev.stopPropagation(); var hh = trHero; stopTrailer(); if (hh) hh._luaNoTrailer = item; });
    ctl.appendChild(snd); ctl.appendChild(stop);
    h.appendChild(ctl);
  }
  // Cortar el tráiler al salir del inicio, al bajar o al minimizar
  setInterval(function () {
    if (trFrame && !heroVisible(trHero)) { stopTrailer(); return; }
    // Banner visible sin tráiler ni espera en curso (p. ej. al volver al inicio): programarlo
    if (trFrame || trTimer || trPending) return;
    var h = document.querySelector("#home-pages > .home-page.is-current .pc-hero");
    if (!h || !h._hero) return;
    if (!heroVisible(h)) { h._luaTried = null; return; }
    var cur = h._hero.items[h._hero.index];
    if (cur && h._luaNoTrailer !== cur.item && h._luaTried !== cur.item) { h._luaTried = cur.item; scheduleTrailer(h, cur.item); }
  }, 700);
  document.addEventListener("visibilitychange", function () { if (document.hidden) stopTrailer(); });

  // Banner: tráiler y sinopsis completa de TMDB
  function hookHeroes() {
    Array.prototype.forEach.call(document.querySelectorAll(".pc-hero"), function (h) {
      if (h._luaHooked) return;
      h._luaHooked = true;
      h.addEventListener("pchero", function (ev) {
        var item = ev.detail;
        if (h._luaNoTrailer && h._luaNoTrailer !== item) h._luaNoTrailer = null;
        if (!h._luaNoTrailer) scheduleTrailer(h, item); else stopTrailer();
        if (window.LuaArt && window.LuaArt.details) {
          window.LuaArt.details(item).then(function (d) {
            var p = h.querySelector(".pc-hero-synopsis");
            if (!d || !d.overview || !p || !h._hero || h._hero.items[h._hero.index].item !== item) return;
            var cur = (item.synopsis || "").trim();
            if (d.overview.length > cur.length * 0.8 || cur.length < 40) setTimeout(function () { if (h._hero.items[h._hero.index].item === item) p.textContent = d.overview; }, 420);
          });
        }
      });
      // si el banner ya mostraba algo, programar su tráiler
      var hh = h._hero;
      if (hh && hh.items && hh.items[hh.index]) scheduleTrailer(h, hh.items[hh.index].item);
    });
  }
  new MutationObserver(function () { hookHeroes(); }).observe(document.getElementById("app") || document.body, { childList: true, subtree: true });
  setTimeout(hookHeroes, 1500);

  /* =====================================================================
     4. Paneles "Episodios y tráileres" y "Escritorio"
     ===================================================================== */
  K.panel("watchopts",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="13" rx="2"/><path d="M10 9l5 2.5-5 2.5z"/><path d="M7 21h10"/></svg>',
    function () {
      var W = window.LuaWatch;
      var panel = K.basePanel("Episodios y tráileres", "Cómo se encadenan los capítulos de las series y qué se reproduce en el banner del inicio.");
      var c1 = K.card("Series");
      if (W) {
        c1.appendChild(K.toggle("Siguiente episodio automático", "Al final de cada capítulo aparece el siguiente con una cuenta regresiva",
          function () { return W.config().autoNext; }, function (v) { W.setConfig("autoNext", v); }));
        c1.appendChild(K.choice("Cuenta regresiva", "Segundos antes de pasar al siguiente capítulo",
          [{ v: 5, label: "5 s" }, { v: 10, label: "10 s" }, { v: 15, label: "15 s" }],
          function () { return W.config().countdown; }, function (v) { W.setConfig("countdown", v); }));
        c1.appendChild(K.toggle("Botón “Saltar intro”", "Aparece en los primeros minutos de cada capítulo (tecla S)",
          function () { return W.config().skipIntro; }, function (v) { W.setConfig("skipIntro", v); }));
        c1.appendChild(K.choice("Duración de la intro", "Cuánto adelanta “Saltar intro”",
          [{ v: 30, label: "30 s" }, { v: 60, label: "60 s" }, { v: 85, label: "85 s" }, { v: 120, label: "2 min" }],
          function () { return W.config().introSec; }, function (v) { W.setConfig("introSec", v); }));
      }
      panel.appendChild(c1);
      var c2 = K.card("Tráileres");
      c2.appendChild(K.toggle("Tráileres en el banner", "Después de unos segundos sin moverse, el banner reproduce el tráiler (necesita la clave de TMDB)",
        function () { return trCfg().on; }, function (v) { var c = trCfg(); c.on = v; K.set(TR, c); if (!v) stopTrailer(); }));
      c2.appendChild(K.toggle("Con sonido", "Si está apagado, el tráiler empieza silenciado",
        function () { return trCfg().sound; }, function (v) { var c = trCfg(); c.sound = v; K.set(TR, c); }));
      c2.appendChild(K.choice("Esperar antes de empezar", "",
        [{ v: 4, label: "4 s" }, { v: 6, label: "6 s" }, { v: 10, label: "10 s" }],
        function () { return trCfg().delay; }, function (v) { var c = trCfg(); c.delay = v; K.set(TR, c); }));
      var hint = el("p", "lua-help", "");
      c2.appendChild(hint);
      panel.appendChild(c2);
      K.onShow(panel, function () {
        hint.textContent = window.LuaArt && window.LuaArt.enabled() ? "Los tráileres salen de los videos oficiales que publica TMDB (YouTube)." :
          "Para ver tráileres agrega tu clave de TMDB en Ajustes → Portadas e información.";
      });
      return panel;
    });

  K.panel("desktop",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/><rect x="13" y="9" width="6" height="5" rx="1"/></svg>',
    function () {
      var info = window.xuperDesktopInfo || {};
      var isWin = !info.platform || info.platform === "windows";
      var panel = K.basePanel("Escritorio", "Cómo se comporta LuaTV en tu computadora.");
      var c1 = K.card("Ventana");
      var opts = { closeToTray: false, openAtLogin: false };
      var st = K.status();
      function setOpt(k, v) {
        opts[k] = v;
        if (!info.setDesktopOptions) { st.set("No disponible en esta versión.", "error"); return; }
        var p = {}; p[k] = v;
        info.setDesktopOptions(p).then(function (r) { opts = r || opts; rows.forEach(function (x) { x._paint(); }); st.set("Guardado.", "ok"); }, function () { st.set("No se pudo guardar.", "error"); });
      }
      var rows = [
        K.toggle("Al cerrar, seguir en la bandeja", isWin ? "La X oculta la ventana; LuaTV queda en el área de notificación (al lado del reloj). Para salir: clic derecho en el ícono → Salir" : "La X oculta la ventana; LuaTV queda en la bandeja del sistema. En GNOME hace falta la extensión AppIndicator para ver el ícono",
          function () { return opts.closeToTray; }, function (v) { setOpt("closeToTray", v); }),
        K.toggle(isWin ? "Abrir LuaTV al iniciar Windows" : "Abrir LuaTV al iniciar sesión", "",
          function () { return opts.openAtLogin; }, function (v) { setOpt("openAtLogin", v); })
      ];
      rows.forEach(function (r) { c1.appendChild(r); });
      c1.appendChild(st);
      panel.appendChild(c1);
      var c2 = K.card("TV en vivo");
      c2.appendChild(K.toggle("Mini reproductor al navegar", "Al pasar de la TV en vivo al catálogo, el canal sigue en una ventanita en la esquina",
        miniEnabled, function (v) { K.set(MINI, v); if (!v) closeMini(true); }));
      c2.appendChild(el("p", "lua-help", "LuaTV recuerda el último canal que miraste y lo vuelve a poner al abrir la app."));
      panel.appendChild(c2);
      K.onShow(panel, function () {
        if (info.getDesktopOptions) info.getDesktopOptions().then(function (r) { opts = r || opts; rows.forEach(function (x) { x._paint(); }); }, function () {});
      });
      return panel;
    });

  // Al ocultarse en la bandeja se pausa lo que se esté reproduciendo
  if (window.xuperDesktopInfo && window.xuperDesktopInfo.onHiddenToTray) {
    window.xuperDesktopInfo.onHiddenToTray(function () {
      stopTrailer();
      Array.prototype.forEach.call(document.querySelectorAll("video"), function (v) { try { v.pause(); } catch (_) {} });
    });
  }

  window.LuaExtras = { trailerState: function () { var h = document.querySelector("#home-pages > .home-page.is-current .pc-hero"); return { frame: !!trFrame, timer: !!trTimer, visible: heroVisible(h), tried: !!(h && h._luaTried), off: !!(h && h._luaNoTrailer), hooked: !!(h && h._luaHooked) }; },
    a11y: function () { return Object.assign({}, a11y); }, setA11y: setA11y, closeMini: closeMini, stopTrailer: stopTrailer, mini: function () { return !!mini; } };
})();
