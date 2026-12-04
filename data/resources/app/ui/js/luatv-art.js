/* =========================================================================
   LuaTV — Portadas desde TMDB + paneles propios de Ajustes.

   - Si hay una clave de TMDB guardada en Ajustes → Portadas e imágenes, los
     pósters, el banner del inicio y el fondo del detalle se piden a TMDB
     (image.tmdb.org, ya en tamaños chicos). Sin clave, todo sigue viniendo
     del servidor del catálogo como siempre.
   - Las búsquedas se guardan en localStorage para no repetirlas.
   - window.LuaSettings agrega los paneles "Portadas e imágenes" y
     "Acerca de LuaTV" a la pantalla de Ajustes (app.js llama a extend()).
   ========================================================================= */
(function () {
  "use strict";

  var KEY_LS = "luatv.tmdbKey";
  var MAP_PREFIX = "luatv.tmdb.v1:";
  var MISS_TTL = 3 * 24 * 3600 * 1000;    // reintentar títulos no encontrados cada 3 días
  var API = "https://api.themoviedb.org/3";
  var IMG = "https://image.tmdb.org/t/p/";
  var PARALLEL = 4;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* ---------------------------------------------------------------------
     Clave
     --------------------------------------------------------------------- */
  function getKey() { try { return (localStorage.getItem(KEY_LS) || "").trim(); } catch (_) { return ""; } }
  function setKey(k) {
    try {
      if (k) localStorage.setItem(KEY_LS, k); else localStorage.removeItem(KEY_LS);
    } catch (_) {}
    memo = {};
  }
  function enabled() { return !!getKey(); }

  // TMDB acepta la "API Key" (v3, 32 caracteres) o el "token de lectura" (v4, empieza con eyJ).
  function request(path, params) {
    var key = getKey();
    if (!key) return Promise.reject(new Error("sin clave"));
    var q = [];
    for (var k in params) if (params[k] !== "" && params[k] != null) q.push(k + "=" + encodeURIComponent(params[k]));
    var headers = { Accept: "application/json" };
    if (/^eyJ/.test(key)) headers.Authorization = "Bearer " + key;
    else q.push("api_key=" + encodeURIComponent(key));
    return fetch(API + path + (q.length ? "?" + q.join("&") : ""), { headers: headers }).then(function (r) {
      if (r.status === 401) throw new Error("Clave inválida");
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }

  /* ---------------------------------------------------------------------
     Búsqueda con caché y cola
     --------------------------------------------------------------------- */
  var memo = {};
  var queue = [], active = 0;
  function limited(fn) {
    return new Promise(function (resolve, reject) {
      queue.push({ fn: fn, resolve: resolve, reject: reject });
      pump();
    });
  }
  function pump() {
    while (active < PARALLEL && queue.length) {
      var job = queue.shift();
      active++;
      job.fn().then(job.resolve, job.reject).then(function () { active--; pump(); }, function () { active--; pump(); });
    }
  }

  function cleanTitle(t) {
    return String(t || "")
      .replace(/\((tr[aá]iler|trailer)\)/gi, "")
      .replace(/\(\s*\d{4}\s*\)/g, "")
      .replace(/[®™©]/g, "")
      .replace(/\s+(T|temporada\s*)\d+\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  function norm(t) {
    return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function yearOf(item) {
    var y = String(item.year || "");
    var m = /(19|20)\d{2}/.exec(y) || /(19|20)\d{2}/.exec(String(item.releaseDate || "")) || /\((\d{4})\)/.exec(String(item.title || ""));
    return m ? m[0].replace(/[()]/g, "") : "";
  }
  function kindOf(item) {
    var t = String(item.type || item.kind || "").toLowerCase();
    if (/movie|pel[ií]cula|film/.test(t)) return "movie";
    if (/tv|serie|teleplay|anime|novela|show/.test(t)) return "tv";
    return "multi";
  }

  function pick(results, title) {
    var want = norm(title);
    var withImg = (results || []).filter(function (r) { return r && (r.poster_path || r.backdrop_path) && r.media_type !== "person"; });
    if (!withImg.length) return null;
    for (var i = 0; i < withImg.length; i++) {
      var r = withImg[i];
      if ([r.title, r.name, r.original_title, r.original_name].some(function (n) { return n && norm(n) === want; })) return r;
    }
    return withImg[0];
  }

  /** Devuelve { poster, backdrop } (rutas de TMDB) o null. */
  function lookup(item) {
    if (!item || !enabled()) return Promise.resolve(null);
    var title = cleanTitle(item.title || item.name);
    if (!title) return Promise.resolve(null);
    var kind = kindOf(item), year = yearOf(item);
    var id = kind + "|" + norm(title) + "|" + year;
    if (memo[id]) return memo[id];
    try {
      var saved = JSON.parse(localStorage.getItem(MAP_PREFIX + id) || "null");
      if (saved && (saved.p || saved.b || Date.now() - saved.t < MISS_TTL)) {
        return (memo[id] = Promise.resolve(saved.p || saved.b ? { poster: saved.p, backdrop: saved.b } : null));
      }
    } catch (_) {}
    var p = limited(function () {
      var params = { query: title, language: "es-ES", include_adult: "false" };
      if (kind === "movie" && year) params.year = year;
      if (kind === "tv" && year) params.first_air_date_year = year;
      var path = kind === "movie" ? "/search/movie" : kind === "tv" ? "/search/tv" : "/search/multi";
      return request(path, params).then(function (data) {
        var r = pick(data && data.results, title);
        if (!r && year) {
          delete params.year; delete params.first_air_date_year;
          return request(path, params).then(function (d2) { return pick(d2 && d2.results, title); });
        }
        return r;
      });
    }).then(function (r) {
      var out = r ? { poster: r.poster_path || "", backdrop: r.backdrop_path || "" } : null;
      try { localStorage.setItem(MAP_PREFIX + id, JSON.stringify({ p: out && out.poster, b: out && out.backdrop, t: Date.now() })); } catch (_) {}
      return out;
    }, function (err) {
      delete memo[id];          // error de red o de clave: no se guarda como "no encontrado"
      throw err;
    });
    memo[id] = p;
    return p;
  }

  function posterFor(item) {
    return lookup(item).then(function (r) { return r && r.poster ? IMG + "w342" + r.poster : ""; }, function () { return ""; });
  }
  function backdropFor(item) {
    return lookup(item).then(function (r) { return r && r.backdrop ? IMG + "w1280" + r.backdrop : ""; }, function () { return ""; });
  }

  /** Cambia la imagen y vuelve a la original si la de TMDB falla. */
  function swapImage(img, url) {
    if (!img || !url) return;
    var cur = img.getAttribute("src") || "";
    if (cur === url) return;
    if (!img.dataset.luaOrig && cur && cur.indexOf(IMG) !== 0) img.dataset.luaOrig = cur;
    img.dataset.luaArt = url;
    img.onerror = function () {
      img.onerror = null;
      var orig = img.dataset.luaOrig;
      delete img.dataset.luaArt;
      if (orig) img.setAttribute("src", orig);
    };
    img.setAttribute("src", url);
    if (img.hasAttribute("data-poster-src")) img.setAttribute("data-poster-src", url);
  }

  /* ---------------------------------------------------------------------
     Pósters visibles en pantalla
     --------------------------------------------------------------------- */
  var POSTER_SEL = ".poster img.p-img, .history-card img, .section-grid .poster img";
  var io = null;
  function itemForImg(img) {
    var card = img.closest(".poster, .history-card, .dcat-card, [class*='card']");
    return card && card._item ? card._item : null;
  }
  function handleVisible(img) {
    var item = itemForImg(img);
    if (!item) return;
    posterFor(item).then(function (url) { if (url && img.isConnected) swapImage(img, url); });
  }
  function watch(root) {
    if (!io || !enabled()) return;
    var list = root.querySelectorAll ? root.querySelectorAll(POSTER_SEL) : [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].dataset.luaWatched) continue;
      list[i].dataset.luaWatched = "1";
      io.observe(list[i]);
    }
  }
  function startPosters() {
    if (!("IntersectionObserver" in window)) return;
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        handleVisible(e.target);
      });
    }, { rootMargin: "400px 800px" });
    var app = document.getElementById("app") || document.body;
    var pending = false, roots = [];
    new MutationObserver(function (records) {
      if (!enabled()) return;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === "attributes") {
          // app.js volvió a poner la imagen del servidor: reaplicar la de TMDB
          var t = r.target;
          if (t.dataset && t.dataset.luaArt && t.getAttribute("src") !== t.dataset.luaArt && !(t.getAttribute("src") || "").startsWith(IMG)) {
            if (t.getAttribute("src") !== t.dataset.luaOrig) t.dataset.luaOrig = t.getAttribute("src");
            swapImage(t, t.dataset.luaArt);
          }
          continue;
        }
        for (var j = 0; j < r.addedNodes.length; j++) if (r.addedNodes[j].nodeType === 1) roots.push(r.addedNodes[j]);
      }
      if (pending || !roots.length) return;
      pending = true;
      setTimeout(function () {
        pending = false;
        var list = roots; roots = [];
        list.forEach(function (n) { if (n.isConnected) watch(n.matches && n.matches("img") ? n.parentNode : n); });
      }, 60);
    }).observe(app, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
    watch(app);
  }

  /* ---------------------------------------------------------------------
     Paneles de Ajustes
     --------------------------------------------------------------------- */
  var ICONS = {
    covers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
    about: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>'
  };

  function fmtBytes(n) {
    if (!n) return "0 MB";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / 1024 / 1024).toFixed(n > 100 * 1024 * 1024 ? 0 : 1) + " MB";
  }

  // Botón enfocable para la navegación con teclado de app.js
  function button(label, cls, onActivate) {
    var b = el("button", "lua-btn focusable " + (cls || ""), label);
    b.type = "button";
    b._activate = onActivate;
    b.addEventListener("click", function (ev) { ev.stopPropagation(); onActivate(); });
    return b;
  }

  function coversPanel() {
    var panel = el("div", "settings-panel lua-panel lua-covers-panel");
    panel.appendChild(el("div", "lua-title", "Portadas e imágenes"));
    panel.appendChild(el("p", "lua-sub",
      "Con una clave de TMDB (The Movie Database), las portadas y los fondos se descargan desde sus servidores, " +
      "que son más rápidos y tienen mejor calidad. Sin clave, LuaTV usa las imágenes del catálogo como siempre."));

    var box = el("div", "lua-card");
    box.appendChild(el("div", "lua-label", "Clave de API de TMDB"));
    var row = el("div", "lua-row");
    var input = el("input", "lua-input focusable");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Pegá tu API Key (v3) o tu token de lectura (v4)";
    input.value = getKey();
    input._activate = function () { try { input.focus(); } catch (_) {} };
    // Mientras se escribe, las teclas no deben mover la navegación de la app.
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); save(); input.blur(); }
      else if (ev.key === "Escape") { input.blur(); }
      ev.stopPropagation();
    });
    var eye = button("Mostrar", "lua-btn-ghost", function () {
      input.type = input.type === "password" ? "text" : "password";
      eye.textContent = input.type === "password" ? "Mostrar" : "Ocultar";
    });
    row.appendChild(input); row.appendChild(eye);
    box.appendChild(row);

    var status = el("div", "lua-status");
    var actions = el("div", "lua-row");
    function setStatus(text, kind) { status.textContent = text; status.className = "lua-status" + (kind ? " is-" + kind : ""); }
    function refreshStatus() {
      if (enabled()) setStatus("Clave guardada: las portadas se piden a TMDB.", "ok");
      else setStatus("Sin clave: se usan las imágenes del servidor del catálogo.", "");
    }
    function save() {
      var v = (input.value || "").trim();
      setKey(v);
      if (!v) { refreshStatus(); return; }
      setStatus("Comprobando la clave…", "");
      request("/configuration", {}).then(function () {
        setStatus("Clave válida y guardada. Las portadas nuevas se cargan desde TMDB.", "ok");
        watch(document.getElementById("app") || document.body);
      }, function (err) {
        setStatus("TMDB rechazó la clave (" + (err && err.message || err) + "). Revisala; mientras tanto se usan las imágenes del servidor.", "error");
        setKey("");
      });
    }
    actions.appendChild(button("Guardar y probar", "lua-btn-primary", save));
    actions.appendChild(button("Quitar clave", "", function () { input.value = ""; setKey(""); refreshStatus(); }));
    box.appendChild(actions);
    box.appendChild(status);
    var help = el("p", "lua-help",
      "La clave es gratuita: se crea en themoviedb.org → Configuración → API. Se guarda solo en esta PC. " +
      "Los cambios se ven en las portadas que se carguen a partir de ahora.");
    box.appendChild(help);
    panel.appendChild(box);

    var cache = el("div", "lua-card");
    cache.appendChild(el("div", "lua-label", "Caché de imágenes"));
    var cacheInfo = el("p", "lua-sub", "Las imágenes se achican y se guardan en disco para que la app cargue rápido.");
    var cacheStat = el("div", "lua-stat", "…");
    cache.appendChild(cacheInfo);
    cache.appendChild(cacheStat);
    var info = window.xuperDesktopInfo || {};
    function loadStats() {
      if (!info.getImageCacheStats) { cacheStat.textContent = "No disponible"; return; }
      info.getImageCacheStats().then(function (s) {
        cacheStat.textContent = s.files + " imágenes · " + fmtBytes(s.bytes) + " de " + fmtBytes(s.limit) + " como máximo";
      }, function () { cacheStat.textContent = "No disponible"; });
    }
    var crow = el("div", "lua-row");
    crow.appendChild(button("Vaciar caché", "", function () {
      if (!info.clearImageCache) return;
      cacheStat.textContent = "Vaciando…";
      info.clearImageCache().then(loadStats, loadStats);
    }));
    crow.appendChild(button("Olvidar búsquedas de TMDB", "", function () {
      try {
        var del = [];
        for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(MAP_PREFIX) === 0) del.push(k); }
        del.forEach(function (k) { localStorage.removeItem(k); });
        memo = {};
        setStatus("Se borraron " + del.length + " búsquedas guardadas.", "ok");
      } catch (_) {}
    }));
    cache.appendChild(crow);
    panel.appendChild(cache);

    refreshStatus();
    loadStats();
    // Actualizar los números cada vez que se abre el panel
    new MutationObserver(function () { if (panel.classList.contains("is-active")) { loadStats(); input.value = getKey(); refreshStatus(); } })
      .observe(panel, { attributes: true, attributeFilter: ["class"] });
    return panel;
  }

  function aboutPanel() {
    var panel = el("div", "settings-panel lua-panel lua-about-panel");
    var head = el("div", "lua-about-head");
    var logo = el("img", "lua-about-logo");
    logo.src = "images/brand/luatv-logo-512.png";
    logo.alt = "";
    var txt = el("div");
    txt.appendChild(el("div", "lua-about-name", "LuaTV"));
    txt.appendChild(el("div", "lua-sub", "TV en vivo, películas y series para Windows."));
    head.appendChild(logo); head.appendChild(txt);
    panel.appendChild(head);

    var info = window.xuperDesktopInfo || {};
    var card = el("div", "lua-card");
    function line(k, v) { var r = el("div", "lua-kv"); r.appendChild(el("span", "", k)); r.appendChild(el("b", "", v)); card.appendChild(r); }
    line("Versión", "LuaTV (base " + (info.appVersion || "3.1.96") + ")");
    line("Motor", "Electron · Chromium " + ((navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || ""));
    line("Datos", "Favoritos, historial y ajustes se guardan solo en esta PC.");
    line("Actualizaciones", "Desactivadas: las versiones del proyecto original reemplazarían LuaTV.");
    panel.appendChild(card);

    var keys = el("div", "lua-row");
    keys.appendChild(button("Ver atajos de teclado (F1)", "lua-btn-primary", function () {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", keyCode: 112, which: 112, bubbles: true, cancelable: true }));
    }));
    panel.appendChild(keys);
    return panel;
  }

  window.LuaSettings = {
    icon: function (id) { return ICONS[id] || ""; },
    extend: function (nt) {
      try { nt.covers = coversPanel(); } catch (e) { console.error("[LuaTV] panel portadas", e); }
      try { nt.about = aboutPanel(); } catch (e) { console.error("[LuaTV] panel acerca de", e); }
    }
  };

  window.LuaArt = {
    enabled: enabled,
    posterFor: posterFor,
    backdropFor: backdropFor,
    swapImage: swapImage
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startPosters);
  else startPosters();
})();
