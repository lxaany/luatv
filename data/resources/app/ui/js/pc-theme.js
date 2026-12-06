/* =========================================================================
   Tema PC estilo servicio de streaming.
   - Navegación superior (renombra pestañas, agrega "Explorar todo").
   - Portada destacada (billboard) que rota entre los títulos destacados.
   - Flechas de mouse en las filas y desplazamiento horizontal con el foco.
   - Fondo de la pantalla de detalle, buscador sin teclado en pantalla.
   - Reproductor: controles que se ocultan solos, botón volver, Picture in
     Picture (botón + tecla P) y aviso central al pausar / adelantar.
   Se carga después de app.js y opera solo sobre el DOM.
   ========================================================================= */
(function () {
  "use strict";

  var SVG = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.5 4.2v15.6a.6.6 0 0 0 .9.5l12.6-7.8a.6.6 0 0 0 0-1L7.4 3.7a.6.6 0 0 0-.9.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5.5" y="4" width="4.5" height="16" rx="1"/><rect x="14" y="4" width="4.5" height="16" rx="1"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/><path d="M12 11v6" stroke-linecap="round"/><circle cx="12" cy="7.6" r="1.2" fill="currentColor" stroke="none"/></svg>',
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H5M11 5l-7 7 7 7"/></svg>',
    rew: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4h4"/><text x="12.4" y="15.6" font-size="7.4" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700" font-family="Segoe UI, Arial">10</text></svg>',
    fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v4h-4"/><text x="11.6" y="15.6" font-size="7.4" text-anchor="middle" fill="currentColor" stroke="none" font-weight="700" font-family="Segoe UI, Arial">10</text></svg>',
    pip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="15" rx="2"/><rect x="11.5" y="11" width="7.5" height="6" rx="1" fill="currentColor" stroke="none"/></svg>'
  };
  window.PC_ICONS = SVG;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function isActive(id) { var el = document.getElementById(id); return !!(el && el.classList.contains("is-active")); }
  function appScale() {
    var app = document.getElementById("app");
    if (!app) return 1;
    var r = app.getBoundingClientRect();
    return r.width > 0 ? r.width / 1920 : 1;
  }
  function hoverFocus(el) {
    // app.js mueve el foco con mouseover: lo usamos para enfocar desde fuera.
    if (!el) return;
    try { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window })); } catch (_) {}
  }
  function visible(el) { return !!(el && el.offsetParent !== null && el.getClientRects().length); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function sendKey(key, code) {
    try { document.dispatchEvent(new KeyboardEvent("keydown", { key: key, keyCode: code, which: code, bubbles: true, cancelable: true })); } catch (_) {}
  }
  function goBack() {
    if (window.PalmSystem && typeof window.PalmSystem.platformBack === "function") window.PalmSystem.platformBack();
    else sendKey("Escape", 27);
  }

  /* =======================================================================
     1. NAVEGACIÓN SUPERIOR
     ======================================================================= */
  var TAB_NAMES = {
    "TV": "TV en vivo", "DESTACADOS": "Inicio", "PELÍCULA": "Películas", "PELICULA": "Películas",
    "PELÍCULAS": "Películas", "SERIES": "Series", "KIDS": "Infantil", "ANIME": "Anime",
    "NOVELAS": "Novelas", "HISTORIAL": "Mi historial", "FAVORITOS": "Mi lista"
  };
  function syncTabs() {
    var tabs = document.getElementById("home-tabs");
    if (!tabs) return;
    // Las pestañas agregadas por LuaTV (servidores propios, TV Mundial, Radio) ya traen su nombre.
    $all(".tab-item:not(.lua-nav-src):not(.lua-nav-radio):not(.pc-nav-extra) .tab-title", tabs).forEach(function (t) {
      var raw = (t.getAttribute("data-pc-raw") || t.textContent || "").trim();
      if (!t.getAttribute("data-pc-raw")) t.setAttribute("data-pc-raw", raw);
      var nice = TAB_NAMES[raw.toUpperCase()] || (raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase());
      if (t.textContent !== nice) t.textContent = nice;
      t.parentNode.title = nice;
    });
    var fab = document.getElementById("desktop-catalog-fab");
    if (fab && !tabs.querySelector(".pc-nav-extra")) {
      var extra = document.createElement("div");
      extra.className = "tab-item focusable pc-nav-extra";
      extra.title = "Explorar todo el catálogo";
      extra.innerHTML = '<div class="tab-title">Explorar todo</div>';
      extra._activate = function () { fab.click(); };
      extra.addEventListener("click", function (ev) { ev.stopPropagation(); fab.click(); });
      tabs.appendChild(extra);
    }
  }
  function syncHomeClasses() {
    var home = document.getElementById("screen-home");
    if (!home) return;
    // El menú ya no se despliega: evitamos que la TV en vivo se achique.
    if (home.classList.contains("is-rail-open")) home.classList.remove("is-rail-open");
    var pages = document.getElementById("home-pages");
    var current = pages && pages.querySelector(".home-page.is-current");
    var isLive = !!(current && current.querySelector(".live-list, .live-main, .live-channel"));
    if (pages) pages.classList.toggle("pc-vod", !!current && !isLive);
    if (!current || isLive) home.classList.remove("pc-scrolled");
  }
  document.addEventListener("scroll", function (ev) {
    var t = ev.target;
    if (!t || !t.classList || !t.classList.contains("home-page")) return;
    var home = document.getElementById("screen-home");
    if (home) home.classList.toggle("pc-scrolled", t.scrollTop > 40);
  }, true);

  /* =======================================================================
     2. PORTADA DESTACADA
     ======================================================================= */
  function itemImage(it) { return it ? (it.backdrop || it.landscape || it.poster || "") : ""; }
  function fmtDuration(d) {
    var m = String(d || "").match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return "";
    var h = Number(m[1]), min = Number(m[2]);
    if (m[3] == null) { min = h; h = 0; }
    if (!h && !min) return "";
    return (h ? h + " h " : "") + (min ? min + " min" : "");
  }
  var GENRES_ES = {
    action: "Acción", adventure: "Aventura", animation: "Animación", comedy: "Comedia", crime: "Crimen",
    documentary: "Documental", drama: "Drama", family: "Familia", fantasy: "Fantasía", history: "Historia",
    horror: "Terror", music: "Música", mystery: "Misterio", romance: "Romance", "science fiction": "Ciencia ficción",
    "sci-fi": "Ciencia ficción", thriller: "Suspenso", war: "Bélica", western: "Western", "tv movie": "Película de TV"
  };
  function genreEs(g) { var k = String(g || "").toLowerCase(); return GENRES_ES[k] || g; }
  function loadImage(url, cb) {
    if (!url) return cb("");
    var img = new Image();
    img.onload = function () { cb(url); };
    img.onerror = function () {
      if (url.indexOf("https://") === 0) {
        var alt = url.replace("https://", "http://");
        var i2 = new Image();
        i2.onload = function () { cb(alt); };
        i2.onerror = function () { cb(""); };
        i2.src = alt;
      } else cb("");
    };
    img.src = url;
  }

  function Hero(page) {
    this.page = page;
    this.items = [];
    this.index = 0;
    this.timer = null;
    this.el = document.createElement("div");
    this.el.className = "pc-hero";
    this.el._hero = this; // luatv-extras.js (tráileres) lee el título actual
    this.el.innerHTML =
      '<div class="pc-hero-bg"></div><div class="pc-hero-bg"></div>' +
      '<div class="pc-hero-vignette"></div>' +
      '<div class="pc-hero-info">' +
        '<div class="pc-hero-kicker"></div>' +
        '<h1 class="pc-hero-title"></h1>' +
        '<div class="pc-hero-meta"></div>' +
        '<p class="pc-hero-synopsis"></p>' +
        '<div class="pc-hero-actions">' +
          '<div class="pc-btn pc-btn-primary focusable pc-hero-play" role="button">' + SVG.play + '<span>Reproducir</span></div>' +
          '<div class="pc-btn pc-btn-secondary focusable pc-hero-more" role="button">' + SVG.info + '<span>Más información</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="pc-hero-dots"></div>';
    this.bgs = $all(".pc-hero-bg", this.el);
    this.bgFront = 0;
    var self = this;
    var play = $(".pc-hero-play", this.el);
    var more = $(".pc-hero-more", this.el);
    play._activate = function () { self.open(true); };
    more._activate = function () { self.open(false); };
    play.addEventListener("click", function (ev) { ev.stopPropagation(); self.open(true); });
    more.addEventListener("click", function (ev) { ev.stopPropagation(); self.open(false); });
    this.el.addEventListener("mouseover", function (ev) { self.hoverCtl = !!(ev.target.closest && ev.target.closest(".pc-hero-actions, .pc-hero-dots, .lua-trailer-ctl")); });
    this.el.addEventListener("mouseleave", function () { self.hoverCtl = false; });
  }
  Hero.prototype.collect = function () {
    var bentos = $all(":scope > .bento", this.page);
    var seen = {}, out = [];
    bentos.forEach(function (b) {
      var it = b._item;
      if (!it || !it.title || seen[it.id || it.title]) return;
      if (!itemImage(it)) return;
      seen[it.id || it.title] = 1;
      out.push({ item: it, bento: b });
    });
    return out;
  };
  function heroKey(it) { return String(it.id || it.title); }
  var HERO_MAX = 10;
  // Los bentos de app.js son 5 casilleros que cambian de título cada 5 s. El banner junta los títulos
  // que van apareciendo en una lista fija (un punto = un título) y rota por su cuenta; antes tomaba los
  // 5 casilleros tal cual y cada cambio de app.js cambiaba la película del punto actual y cortaba el tráiler.
  Hero.prototype.sync = function () {
    var list = this.collect();
    if (!list.length && !this.items.length) return false;
    var self = this, known = this.known || (this.known = {}), added = false;
    list.forEach(function (x) {
      var k = heroKey(x.item);
      if (known[k]) { known[k].bento = x.bento; return; } // la referencia al bento puede cambiar
      if (self.items.length >= HERO_MAX) return;
      var entry = { item: x.item, bento: x.bento };
      known[k] = entry;
      self.items.push(entry);
      added = true;
    });
    if (added) {
      this.renderDots();
      if (this.items.length === list.length || !this.shown) { this.shown = true; this.show(this.index, true); }
      else this.paintDots();
    }
    return true;
  };
  Hero.prototype.renderDots = function () {
    var dots = $(".pc-hero-dots", this.el);
    var self = this;
    dots.innerHTML = "";
    if (this.items.length < 2) return;
    this.items.forEach(function (_, i) {
      var d = document.createElement("button");
      d.type = "button";
      d.className = "pc-hero-dot";
      d.title = "Destacado " + (i + 1);
      d.addEventListener("click", function (ev) { ev.stopPropagation(); if (i !== self.index) self.show(i); });
      dots.appendChild(d);
    });
    this.paintDots();
  };
  Hero.prototype.paintDots = function () {
    var self = this;
    $all(".pc-hero-dot", this.el).forEach(function (d, k) { d.classList.toggle("is-active", k === self.index); });
  };
  /** Pasa al siguiente (lo llama luatv-extras.js cuando termina un tráiler). */
  Hero.prototype.next = function () { if (this.items.length > 1) this.show(this.index + 1); };
  Hero.prototype.show = function (i, instant) {
    if (!this.items.length) return;
    this.index = (i + this.items.length) % this.items.length;
    this.nextAt = Date.now() + HERO_ROTATE_MS;
    this.paintDots();
    var entry = this.items[this.index], it = entry.item, self = this;
    try { this.el.dispatchEvent(new CustomEvent("pchero", { detail: it })); } catch (_) {}
    var seq = this.showSeq = (this.showSeq || 0) + 1; // la última llamada gana aunque se rearme la lista
    var info = $(".pc-hero-info", this.el);
    var apply = function () {
      var kind = String(it.kind || (it.type === "movie" ? "película" : it.type === "series" ? "serie" : "") || "").toUpperCase();
      $(".pc-hero-kicker", self.el).innerHTML = '<i class="pc-kicker-logo" aria-hidden="true"></i>' + esc(kind || "DESTACADO");
      $(".pc-hero-title", self.el).textContent = it.title;
      var meta = [];
      if (it.score && Number(it.score) > 0) meta.push('<span class="pc-score">★ ' + esc(it.score) + '</span>');
      if (it.year && /\d{4}/.test(it.year)) meta.push("<span>" + esc(it.year) + "</span>");
      var dur = fmtDuration(it.duration);
      if (dur) meta.push("<span>" + esc(dur) + "</span>");
      if (it.seasons && it.seasons.length) meta.push("<span>" + it.seasons.length + (it.seasons.length === 1 ? " temporada" : " temporadas") + "</span>");
      if (it.moreAudio || it.moreSubtitle) meta.push('<span class="pc-pill">' + (it.moreSubtitle ? "Subtítulos" : "Audio") + "</span>");
      var g = (it.genres || []).slice(0, 3).map(genreEs).join(" · ");
      if (g) meta.push('<span style="color:#b3b3b3">' + esc(g) + "</span>");
      $(".pc-hero-meta", self.el).innerHTML = meta.join("");
      $(".pc-hero-synopsis", self.el).textContent = it.synopsis || it.tagline || "";
      self.paintDots();
      info.classList.remove("is-swapping");
    };
    // Con clave de TMDB en Ajustes se usa su fondo; si no hay o falla, el del servidor.
    var art = window.LuaArt && window.LuaArt.enabled() ? window.LuaArt.backdropFor(it) : Promise.resolve("");
    art.then(function (tmdb) { return tmdb || itemImage(it); }, function () { return itemImage(it); }).then(function (src) {
    loadImage(src, function (url) {
      if (self.showSeq !== seq) return;
      var next = self.bgs[1 - self.bgFront], prev = self.bgs[self.bgFront];
      next.style.backgroundImage = url ? 'url("' + url.replace(/"/g, "%22") + '")' : "none";
      // Forzar reflow para reiniciar la transición
      void next.offsetWidth;
      next.classList.add("is-shown");
      prev.classList.remove("is-shown");
      self.bgFront = 1 - self.bgFront;
    });
    });
    if (instant) apply();
    else { info.classList.add("is-swapping"); setTimeout(apply, 380); }
  };
  var HERO_ROTATE_MS = 9000;
  Hero.prototype.restart = function () {
    var self = this;
    if (this.timer) clearInterval(this.timer);
    this.nextAt = Date.now() + HERO_ROTATE_MS;
    // Se revisa cada segundo; el cambio toca cuando pasaron 9 s desde el último y nada lo impide.
    // (Antes se frenaba con el mouse encima del banner, que ocupa media pantalla, o con el foco en
    // "Reproducir", que es donde queda al abrir la app: por eso parecía congelado.)
    this.timer = setInterval(function () {
      if (Date.now() < (self.nextAt || 0)) return;
      if (!self.el.isConnected || !isActive("screen-home") || self.items.length < 2) return;
      if (!self.page.classList.contains("is-current") || self.page.scrollTop > 500 || document.hidden) return;
      if (self.hoverCtl) return; // mouse sobre los botones o los puntos
      // Sin rotación mientras se busca o se ve un tráiler (al terminar, luatv-extras.js llama a next()) o con "Reducir movimiento"
      if (self.el.classList.contains("lua-trailer-on") || self.el.classList.contains("lua-trailer-wait") || document.documentElement.classList.contains("lua-reduce-motion")) return;
      self.show(self.index + 1);
    }, 1000);
  };
  Hero.prototype.open = function (autoplay) {
    var entry = this.items[this.index];
    if (!entry) return;
    var b = entry.bento;
    var x = window.__xuper;
    if (x && typeof x.openItem === "function" && entry.item) x.openItem(entry.item);
    else if (b && typeof b._activate === "function") b._activate();
    else return;
    if (!autoplay) return;
    var tries = 0;
    var wait = setInterval(function () {
      tries++;
      if (tries > 40) { clearInterval(wait); return; }
      if (!isActive("screen-detail")) return;
      var btn = $("#detail-buttons .detail-btn");
      if (!btn || typeof btn._activate !== "function") return;
      clearInterval(wait);
      var label = (btn.textContent || "").toLowerCase();
      if (/reproducir|continuar|ver/.test(label)) setTimeout(function () { btn._activate(); }, 150);
    }, 100);
  };

  function syncHero() {
    var pages = document.getElementById("home-pages");
    if (!pages || !pages.classList.contains("pc-vod")) return;
    $all(".home-page", pages).forEach(function (page) {
      var hasBento = !!page.querySelector(":scope > .bento");
      var hero = page.__pcHero;
      if (!hasBento) {
        if (hero && hero.el.parentNode === page) page.removeChild(hero.el);
        page.classList.remove("pc-has-hero");
        return;
      }
      if (!hero) { hero = page.__pcHero = new Hero(page); hero.restart(); }
      if (hero.el.parentNode !== page || page.firstChild !== hero.el) page.insertBefore(hero.el, page.firstChild);
      if (hero.sync()) page.classList.add("pc-has-hero");
      // Si app.js dejó el foco en un bento oculto, lo pasamos a "Reproducir".
      if (page.classList.contains("is-current")) {
        var f = page.querySelector(":scope > .bento.is-focused");
        if (f) hoverFocus($(".pc-hero-play", hero.el));
      }
    });
  }

  /* =======================================================================
     3. FILAS: desplazamiento con el foco + flechas para el mouse
     ======================================================================= */
  // app.js ya desplaza las filas en horizontal (usa offsetLeft). Acá solo
  // corregimos el vertical: que la fila enfocada no quede bajo la barra superior.
  var lastFocused = null, focusFixTimer = null, lastInput = "key";
  window.addEventListener("keydown", function () { lastInput = "key"; }, true);
  window.addEventListener("mousemove", function (ev) { if (ev.movementX || ev.movementY) lastInput = "mouse"; }, true);
  function syncFocusScroll() {
    var f = document.querySelector("#home-pages.pc-vod > .home-page.is-current .is-focused");
    if (f === lastFocused) return;
    lastFocused = f;
    if (!f || lastInput !== "key") return; // con el mouse no movemos la página
    if (focusFixTimer) clearTimeout(focusFixTimer);
    focusFixTimer = setTimeout(function () {
      var page = f.closest && f.closest(".home-page");
      if (!page || !f.isConnected || !f.classList.contains("is-focused")) return;
      var s = appScale();
      var pr = page.getBoundingClientRect();
      // En la portada, volver arriba del todo.
      if (f.closest(".pc-hero")) {
        if (page.scrollTop > 0) try { page.scrollTo({ top: 0, behavior: "smooth" }); } catch (_) { page.scrollTop = 0; }
        return;
      }
      var anchor = f;
      var rail = f.parentNode;
      if (rail && rail.classList && rail.classList.contains("catalog-rail") && rail.previousElementSibling &&
          rail.previousElementSibling.classList.contains("kids-subtitle")) anchor = rail.previousElementSibling;
      var top = (anchor.getBoundingClientRect().top - pr.top) / s;
      var bottom = (f.getBoundingClientRect().bottom - pr.top) / s;
      var delta = 0;
      if (top < 118) delta = top - 118;
      else if (bottom > 1060) delta = bottom - 1060;
      if (delta) try { page.scrollBy({ top: delta, behavior: "smooth" }); } catch (_) { page.scrollTop += delta; }
    }, 240);
  }

  /* Arrastrar las filas de pósters con el mouse o con el dedo (pantallas táctiles).
     Un arrastre de más de 6 px no cuenta como clic. El lienzo está escalado: el
     desplazamiento se pasa a unidades de 1920×1080. */
  (function railDrag() {
    var drag = null, blockClickUntil = 0;
    document.addEventListener("dragstart", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest("#home-pages .catalog-rail")) ev.preventDefault();
    }, true);
    document.addEventListener("pointerdown", function (ev) {
      if (ev.button) return;
      var rail = ev.target && ev.target.closest ? ev.target.closest("#home-pages .catalog-rail") : null;
      if (!rail || (ev.target.closest && ev.target.closest(".pc-rail-arrow"))) return;
      drag = { el: rail, id: ev.pointerId, x: ev.clientX, start: rail.scrollLeft, moved: false };
    }, true);
    window.addEventListener("pointermove", function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var dx = ev.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 6) { drag.moved = true; drag.el.classList.add("is-dragging"); }
      if (drag.moved) { drag.el.scrollLeft = drag.start - dx / (appScale() || 1); ev.preventDefault(); }
    }, true);
    function end() {
      if (!drag) return;
      if (drag.moved) { blockClickUntil = Date.now() + 250; setTimeout(placeRailNav, 60); }
      drag.el.classList.remove("is-dragging");
      drag = null;
    }
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    document.addEventListener("click", function (ev) {
      if (Date.now() < blockClickUntil) { ev.preventDefault(); ev.stopImmediatePropagation(); }
    }, true);
  })();

  var railNav = null, railNavTarget = null;
  function buildRailNav() {
    var home = document.getElementById("screen-home");
    if (!home || document.getElementById("pc-rail-nav")) return;
    railNav = document.createElement("div");
    railNav.id = "pc-rail-nav";
    railNav.innerHTML =
      '<button type="button" class="pc-rail-arrow pc-left" aria-label="Anterior">' + SVG.left + '</button>' +
      '<button type="button" class="pc-rail-arrow pc-right" aria-label="Siguiente">' + SVG.right + '</button>';
    home.appendChild(railNav);
    var l = $(".pc-left", railNav), r = $(".pc-right", railNav);
    function scrollBy(dir) {
      if (!railNavTarget) return;
      var w = railNavTarget.clientWidth - 240;
      try { railNavTarget.scrollBy({ left: dir * w, behavior: "smooth" }); } catch (_) { railNavTarget.scrollLeft += dir * w; }
      setTimeout(placeRailNav, 450);
    }
    l.addEventListener("click", function (ev) { ev.stopPropagation(); scrollBy(-1); });
    r.addEventListener("click", function (ev) { ev.stopPropagation(); scrollBy(1); });
    [l, r].forEach(function (b) {
      b.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
      b.addEventListener("mouseover", function (ev) { ev.stopPropagation(); });
    });
    railNav.addEventListener("mouseleave", function (ev) {
      if (!railNavTarget || !railNavTarget.contains(ev.relatedTarget)) hideRailNav();
    });
  }
  function hideRailNav() {
    railNavTarget = null;
    if (railNav) $all(".pc-rail-arrow", railNav).forEach(function (b) { b.classList.remove("is-visible"); });
  }
  function placeRailNav() {
    if (!railNav || !railNavTarget || !railNavTarget.isConnected) return hideRailNav();
    var home = document.getElementById("screen-home");
    var s = appScale();
    var hr = home.getBoundingClientRect(), rr = railNavTarget.getBoundingClientRect();
    var top = (rr.top - hr.top) / s + 14, h = rr.height / s - 44;
    var l = $(".pc-left", railNav), r = $(".pc-right", railNav);
    [l, r].forEach(function (b) { b.style.top = top + "px"; b.style.height = Math.max(60, h) + "px"; });
    l.style.left = "0px";
    r.style.left = (1920 - 56) + "px";
    var max = railNavTarget.scrollWidth - railNavTarget.clientWidth;
    l.classList.toggle("is-visible", railNavTarget.scrollLeft > 4);
    r.classList.toggle("is-visible", railNavTarget.scrollLeft < max - 4);
  }
  document.addEventListener("mouseover", function (ev) {
    if (!railNav) return;
    var t = ev.target;
    if (railNav.contains(t)) return;
    var rail = t && t.closest ? t.closest("#home-pages.pc-vod .catalog-rail") : null;
    if (rail !== railNavTarget) {
      railNavTarget = rail;
      if (rail) placeRailNav(); else hideRailNav();
    }
  }, true);
  document.addEventListener("scroll", function (ev) {
    if (railNavTarget && (ev.target === railNavTarget || (ev.target.contains && ev.target.contains(railNavTarget)))) placeRailNav();
  }, true);

  /* =======================================================================
     4. DETALLE: imagen de fondo
     ======================================================================= */
  var lastDetailImg = "";
  var COUNTRIES_ES = {
    "united states": "Estados Unidos", "united states of america": "Estados Unidos", "usa": "Estados Unidos",
    "united kingdom": "Reino Unido", "uk": "Reino Unido", "japan": "Japón", "south korea": "Corea del Sur",
    "korea": "Corea del Sur", "france": "Francia", "spain": "España", "mexico": "México", "canada": "Canadá",
    "germany": "Alemania", "italy": "Italia", "brazil": "Brasil", "india": "India", "china": "China",
    "australia": "Australia", "argentina": "Argentina", "colombia": "Colombia", "chile": "Chile",
    "ireland": "Irlanda", "new zealand": "Nueva Zelanda", "sweden": "Suecia", "norway": "Noruega",
    "denmark": "Dinamarca", "belgium": "Bélgica", "netherlands": "Países Bajos", "russia": "Rusia",
    "turkey": "Turquía", "thailand": "Tailandia", "taiwan": "Taiwán", "hong kong": "Hong Kong", "peru": "Perú"
  };
  Object.assign(GENRES_ES, {
    "sci-fi & fantasy": "Ciencia ficción y fantasía", "action & adventure": "Acción y aventura",
    kids: "Infantil", reality: "Reality", "war & politics": "Bélica y política", soap: "Telenovela",
    talk: "Entrevistas", news: "Noticias", biography: "Biografía", sport: "Deportes", musical: "Musical"
  });
  /** Traduce géneros y países que el catálogo trae en inglés. */
  function translateDetail(scr) {
    var chips = scr.querySelectorAll(".detail-genres .chip, .detail-badge");
    for (var i = 0; i < chips.length; i++) {
      var el = chips[i];
      if (el.children.length) continue;
      var raw = el.textContent.trim(), k = raw.toLowerCase();
      var es = el.classList.contains("chip") ? GENRES_ES[k] : COUNTRIES_ES[k];
      if (es && es !== raw) el.textContent = es;
    }
  }
  /** Con títulos largos el texto chocaba con los botones: se compacta hasta que entre. */
  function fitDetail(scr) {
    var left = $("#detail-left", scr), btns = $("#detail-buttons", scr), title = $(".detail-title", scr);
    if (!left || !btns) return;
    var key = (title ? title.textContent : "") + "|" + left.textContent.length;
    if (scr.dataset.pcFitKey !== key) {
      scr.dataset.pcFitKey = key;
      scr.classList.remove("pc-compact", "pc-compact2");
    }
    var overflow = left.getBoundingClientRect().bottom > btns.getBoundingClientRect().top - 12;
    if (!overflow) return;
    if (!scr.classList.contains("pc-compact")) scr.classList.add("pc-compact");
    else if (!scr.classList.contains("pc-compact2")) scr.classList.add("pc-compact2");
  }
  function syncDetail() {
    var scr = document.getElementById("screen-detail");
    if (!scr || !scr.classList.contains("is-active")) return;
    translateDetail(scr);
    fitDetail(scr);
    var img = $("#detail-player .detail-player-poster", scr);
    var src = img ? (img.currentSrc || img.src || img.getAttribute("data-poster-src") || "") : "";
    if (src && src !== lastDetailImg) {
      lastDetailImg = src;
      scr.style.setProperty("--pc-detail-bg", 'url("' + src.replace(/"/g, "%22") + '")');
      // Fondo de TMDB para la vista previa del detalle (si hay clave)
      var st = window.__xuper && window.__xuper.state;
      var item = st && st.detail;
      if (img && item && window.LuaArt && window.LuaArt.enabled()) {
        window.LuaArt.backdropFor(item).then(function (url) {
          if (!url || lastDetailImg !== src) return;
          window.LuaArt.swapImage(img, url);
        });
      }
    }
  }

  /* =======================================================================
     4b. AJUSTES: textos pensados para TV -> PC
     ======================================================================= */
  var SETTINGS_TEXT = [
    [/en este televisor/gi, "en esta PC"],
    [/Instálala en otra TV/g, "Instálala en otro equipo"],
    [/Ajuste para TVs con imagen recortada/g, "Ajuste de escala de la imagen"],
    [/memoria interna de tu televisor LG webOS/g, "carpeta de datos de esta PC"],
    [/Demuxer nativo webOS/g, "Reproducción nativa"],
    [/^Configuración global de reproducción$/, "Reproducción"],
    [/^Pantalla y compatibilidad$/, "Pantalla y rendimiento"],
    [/^La compatibilidad 720p se aplica al instalar esta versión..*$/, "Tamaño de la interfaz y perfil gráfico usado para decodificar el video."],
    [/^Addons y Listas M3U$/, "Fuentes y listas M3U"],
    [/^Mi favoritos$/, "Favoritos"],
    [/DNS del televisor/g, "DNS del sistema"],
    [/del televisor/g, "de la PC"]
  ];
  function syncSettings() {
    var scr = document.getElementById("screen-settings");
    if (!scr || !scr.classList.contains("is-active")) return;
    var badges = scr.querySelectorAll(".account-badge");
    for (var b = 0; b < badges.length; b++) {
      if (/webos/i.test(badges[b].textContent)) badges[b].classList.add("pc-hide");
    }
    var nodes = scr.querySelectorAll(".settings-desc, .account-card-text, .am-sub, .sp-title, .sp-global-note, .pl-tip, .pl-title, .history-tab, .dg-head > *, .dg-summary, .dg-note");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i], t = el.textContent, n = t;
      if (el.children.length) continue;
      for (var k = 0; k < SETTINGS_TEXT.length; k++) n = n.replace(SETTINGS_TEXT[k][0], SETTINGS_TEXT[k][1]);
      if (n !== t) el.textContent = n;
    }
  }

  /* =======================================================================
     5. BUSCADOR
     ======================================================================= */
  function syncSearch() {
    var scr = document.getElementById("screen-search");
    if (!scr || scr.querySelector(".pc-search-back")) return;
    var b = document.createElement("button");
    b.type = "button";
    b.className = "pc-search-back";
    b.innerHTML = SVG.back + "<span>Volver</span>";
    b.addEventListener("click", function (ev) { ev.stopPropagation(); goBack(); });
    b.addEventListener("mouseover", function (ev) { ev.stopPropagation(); });
    var kb = document.getElementById("search-keyboard");
    (kb || scr).appendChild(b);
    var input = document.getElementById("kb-edit-input");
    if (input) input.setAttribute("placeholder", "Títulos, personas, géneros");
  }

  /* =======================================================================
     6. REPRODUCTOR
     ======================================================================= */
  var player = null, video = null, idleTimer = null, osdEl = null, osdTimer = null;

  function playerActive() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  function panelOpen() {
    var ids = ["player-episodes", "player-playsetting-view", "player-channels", "dialog-playsettings", "desktop-cast-overlay", "player-categories"];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && (el.classList.contains("is-open") || el.classList.contains("is-active") || el.classList.contains("is-visible"))) return true;
    }
    var menu = document.getElementById("dpb-speed-menu");
    if (menu && menu.classList.contains("is-open")) return true;
    var bar = document.getElementById("player-vod-infobar");
    if (bar && bar.matches(":hover")) return true;
    var tools = $("#screen-player .desktop-player-tools");
    if (tools && tools.matches(":hover")) return true;
    return false;
  }
  function wake() {
    if (!player) return;
    player.classList.remove("pc-idle");
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      if (!playerActive() || !video) return;
      if (video.paused || panelOpen()) { wake(); return; }
      player.classList.add("pc-idle");
    }, window.__luaBarMs ? window.__luaBarMs - 400 : 3200);
  }
  function osd(icon, text) {
    if (!player) return;
    if (!osdEl) {
      osdEl = document.createElement("div");
      osdEl.className = "pc-osd";
      player.appendChild(osdEl);
    }
    osdEl.innerHTML = (icon || "") + (text ? "<span>" + esc(text) + "</span>" : "");
    osdEl.classList.add("is-shown");
    if (osdTimer) clearTimeout(osdTimer);
    osdTimer = setTimeout(function () { osdEl.classList.remove("is-shown"); }, 650);
  }
  window.pcPlayerOsd = osd;

  function pipSupported() {
    return !!(document.pictureInPictureEnabled && video && !video.disablePictureInPicture);
  }
  function exitPip() {
    if (window.LuaPip) window.LuaPip.close();
    else if (document.pictureInPictureElement) document.exitPictureInPicture().catch(function () {});
  }
  function togglePip() {
    if (!video) return;
    if (window.LuaPip ? window.LuaPip.active() : document.pictureInPictureElement) { exitPip(); return; }
    if (!pipSupported()) { osd(SVG.pip, "PiP no disponible"); return; }
    if (video.readyState < 1) { osd(SVG.pip, "Espera a que cargue el video"); return; }
    if (!window.LuaPip) { video.requestPictureInPicture().catch(function () { osd(SVG.pip, "No se pudo abrir PiP"); }); return; }
    // ventana PiP propia (barra de volumen, adelantar/atrasar); si no se puede, la nativa
    var pp = window.__pcPlayer;
    window.LuaPip.open(video, {
      title: function () { var t = document.getElementById("vod-infobar-title"); return t ? t.textContent.trim() : ""; },
      // seekTo no depende de que la barra del reproductor esté visible (seekBy sí)
      seek: pp && pp.isVod && pp.isVod() ? function (s) {
        var c = pp.current ? pp.current() : 0;
        if (!(pp.seekTo && c > 0 && pp.seekTo(Math.max(0, c + s)))) { if (pp.show) pp.show(); pp.seekBy(s); }
      } : null,
      stayPaused: function () { return !playerActive(); },
      onEnter: function () { if (player) player.classList.add("pc-in-pip"); },
      onLeave: function () { if (player) player.classList.remove("pc-in-pip"); wake(); },
      fail: function (msg) { osd(SVG.pip, msg); }
    });
  }
  window.pcTogglePip = togglePip;

  function mountPlayer() {
    player = document.getElementById("screen-player");
    video = document.getElementById("player-video");
    if (!player || !video || player.__pcMounted) return;
    player.__pcMounted = true;

    // Botón "volver" arriba a la izquierda (VOD y TV en vivo)
    var back = document.createElement("button");
    back.type = "button";
    back.className = "pc-player-back";
    back.title = "Volver (Esc)";
    back.innerHTML = SVG.back;
    back.addEventListener("click", function (ev) {
      ev.stopPropagation();
      exitPip();
      // app.js escucha el teclado en document: usar el mismo camino que la tecla Escape
      goBack();
    });
    player.appendChild(back);

    // Botón PiP en las herramientas superiores (sirve también para TV en vivo)
    var tools = $(".desktop-player-tools", player);
    if (tools && !document.getElementById("pc-pip-top")) {
      var pipTop = document.createElement("button");
      pipTop.type = "button";
      pipTop.id = "pc-pip-top";
      pipTop.className = "desktop-tool-button pc-live-pip";
      pipTop.title = "Picture in Picture (P)";
      pipTop.innerHTML = SVG.pip + "<span>Mini reproductor</span>";
      pipTop.addEventListener("click", function (ev) { ev.stopPropagation(); togglePip(); });
      tools.appendChild(pipTop);
    }

    // Aviso mientras el video está en la ventana flotante
    var note = document.createElement("div");
    note.className = "pc-pip-note";
    note.innerHTML = SVG.pip + "<div>Reproduciendo en el mini reproductor</div>";
    var ret = document.createElement("button");
    ret.type = "button";
    ret.textContent = "Volver a esta ventana";
    ret.addEventListener("click", function (ev) { ev.stopPropagation(); exitPip(); });
    note.appendChild(ret);
    var stage = document.getElementById("player-stage");
    (stage || player).appendChild(note);

    video.addEventListener("enterpictureinpicture", function () { player.classList.add("pc-in-pip"); });
    video.addEventListener("leavepictureinpicture", function () {
      player.classList.remove("pc-in-pip");
      // Al cerrar la ventana flotante, el video sigue acá.
      wake();
    });

    ["mousemove", "mousedown", "wheel", "touchstart"].forEach(function (n) {
      player.addEventListener(n, wake, { passive: true });
    });
    video.addEventListener("pause", wake);
    video.addEventListener("play", wake);
    wake();
  }

  // Al salir del reproductor se cierra la ventana flotante (app.js detiene el video).
  var wasPlayer = false;
  function syncPlayer() {
    var act = playerActive();
    if (act && !wasPlayer) wake();
    if (act && player) {
      var vod = !!(window.__pcPlayer && window.__pcPlayer.isVod());
      player.classList.toggle("pc-vod-mode", vod);
    }
    if (!act && wasPlayer) {
      exitPip();
      if (player) player.classList.remove("pc-idle", "pc-in-pip");
    }
    wasPlayer = act;
  }

  // Teclas del reproductor: P = PiP. Cualquier tecla muestra los controles.
  window.addEventListener("keydown", function (ev) {
    if (!playerActive()) return;
    wake();
    var t = ev.target, tag = t && t.tagName ? t.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea") return;
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (String(ev.key).toLowerCase() === "p") {
      ev.preventDefault(); ev.stopImmediatePropagation();
      togglePip();
    }
  }, true);

  /* =======================================================================
     7. OBSERVADOR GENERAL
     ======================================================================= */
  var pending = false;
  function refresh() {
    pending = false;
    syncHomeClasses();
    syncTabs();
    syncHero();
    syncFocusScroll();
    syncDetail();
    syncSearch();
    syncSettings();
    syncPlayer();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    (window.requestAnimationFrame || setTimeout)(refresh, 16);
  }
  function start() {
    buildRailNav();
    mountPlayer();
    var app = document.getElementById("app") || document.body;
    try {
      new MutationObserver(schedule).observe(app, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "src"] });
    } catch (_) {}
    refresh();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
