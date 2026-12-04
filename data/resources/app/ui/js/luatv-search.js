/* =========================================================================
   LuaTV — Búsqueda mejorada.

   app.js ya busca mientras se escribe. Esto agrega:
   - Búsquedas recientes (por perfil) cuando el campo está vacío.
   - Filtros por tipo (películas / series), género y año. Con algún filtro
     activo se muestra una grilla propia con TODOS los resultados que cumplen
     (app.js pagina de a 10), y al elegir uno se abre su detalle normal.
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;

  var RECENT = "luatv.search.recent";
  var MAX_RESULTS = 210;
  var GENRES_ES = {
    action: "Acción", adventure: "Aventura", animation: "Animación", comedy: "Comedia", crime: "Crimen",
    documentary: "Documental", drama: "Drama", family: "Familia", fantasy: "Fantasía", history: "Historia",
    horror: "Terror", music: "Música", musical: "Musical", mystery: "Misterio", romance: "Romance",
    "sci-fi": "Ciencia ficción", "science fiction": "Ciencia ficción", thriller: "Suspenso", war: "Bélica",
    western: "Western", sport: "Deporte", sports: "Deporte", biography: "Biografía", kids: "Infantil",
    anime: "Anime", reality: "Reality", "talk-show": "Entrevistas", news: "Noticias", short: "Cortometraje",
    "film-noir": "Cine negro", "game-show": "Concursos", "tv movie": "Película de TV", "action & adventure": "Acción y aventura",
    "sci-fi & fantasy": "Ciencia ficción y fantasía", "war & politics": "Bélica y política", soap: "Telenovela"
  };
  function genreEs(g) { var k = String(g || "").trim().toLowerCase(); return GENRES_ES[k] || (g ? g.charAt(0).toUpperCase() + g.slice(1) : ""); }
  function norm(s) { s = String(s || "").toLowerCase(); if (s.normalize) s = s.normalize("NFD").replace(/[̀-ͯ]/g, ""); return s.replace(/[^a-z0-9]+/g, " ").trim(); }

  var filters = { type: "", genre: "", decade: "" };
  function anyFilter() { return !!(filters.type || filters.genre || filters.decade); }

  function vod() { return (window.__xuper && window.__xuper.vod) || []; }
  function isSeries(it) {
    if (!it) return false;
    var many = (it.episodes && it.episodes.length > 1) || (it.seasons && it.seasons.length > 1);
    if (it.type === "movie") return !!many;
    return !!(it.type === "teleplay" || it.type === "series" || it.type === "tv" || many || (it.seasons && it.seasons.length));
  }
  function yearOf(it) { var m = /(19|20)\d{2}/.exec(String(it.year || "")); return m ? +m[0] : 0; }
  function decadeOk(y, d) {
    if (!d) return true;
    if (!y) return false;
    if (d === "old") return y < 2000;
    var start = +d; return y >= start && y < start + 10;
  }

  var genreList = null;
  function genres() {
    if (genreList) return genreList;
    var count = {};
    vod().forEach(function (it) { (it.genres || []).forEach(function (g) { var e = genreEs(g); if (e) count[e] = (count[e] || 0) + 1; }); });
    genreList = Object.keys(count).filter(function (g) { return count[g] >= 3; }).sort(function (a, b) { return a.localeCompare(b, "es"); });
    return genreList;
  }

  function query() { var i = document.getElementById("kb-edit-input"); return i ? (i.value || "").trim() : ""; }

  function results() {
    var q = norm(query()), words = q ? q.split(" ") : [];
    var list = vod(), out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || !it.title) continue;
      if (filters.type === "movie" && isSeries(it)) continue;
      if (filters.type === "series" && !isSeries(it)) continue;
      if (filters.genre && !(it.genres || []).some(function (g) { return genreEs(g) === filters.genre; })) continue;
      if (!decadeOk(yearOf(it), filters.decade)) continue;
      var score = 0;
      if (words.length) {
        var t = norm(it.title), extra = norm((it.actors || "") + " " + (it.director || ""));
        var ok = words.every(function (w) { return t.indexOf(w) >= 0 || extra.indexOf(w) >= 0; });
        if (!ok) continue;
        score = (t.indexOf(q) === 0 ? 100 : t.indexOf(q) >= 0 ? 50 : 10) - Math.min(40, t.length / 4);
      } else score = (parseFloat(it.score) || 0) + yearOf(it) / 1000;
      out.push({ it: it, idx: i, score: score });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  /* ---------------------------------------------------------------------
     Recientes
     --------------------------------------------------------------------- */
  function recents() { var r = K.get(RECENT, []); return Array.isArray(r) ? r : []; }
  function remember(q) {
    q = String(q || "").trim();
    if (q.length < 2) return;
    var r = recents().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
    r.unshift(q);
    K.set(RECENT, r.slice(0, 10));
  }
  function runQuery(q) {
    var i = document.getElementById("kb-edit-input");
    if (!i) return;
    i.value = q;
    i.dispatchEvent(new Event("input", { bubbles: true }));
    remember(q);
    paint();
  }

  /* ---------------------------------------------------------------------
     Interfaz
     --------------------------------------------------------------------- */
  var bar = null, grid = null, pop = null, shown = 0, lastSig = "";
  function screen() { return document.getElementById("screen-search"); }

  function build() {
    var s = screen();
    if (!s || bar) return;
    bar = el("div", "lua-sbar");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Filtros de búsqueda");
    grid = el("div", "lua-sgrid scrollable");
    grid.setAttribute("aria-live", "polite");
    s.appendChild(bar);
    s.appendChild(grid);
    s.classList.add("lua-sbar-on");
  }

  function chip(label, cls, on, fn, aria) {
    var b = el("button", "lua-schip focusable " + (cls || "") + (on ? " is-on" : ""), label);
    b.type = "button";
    if (aria) b.setAttribute("aria-label", aria);
    if (on) b.setAttribute("aria-pressed", "true");
    b._activate = fn;
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
    return b;
  }

  function paintBar() {
    // Conservar el foco si estaba en la barra (se rearma entera)
    var foc = bar.querySelector(".is-focused");
    var focIdx = foc ? Array.prototype.indexOf.call(bar.querySelectorAll(".lua-schip"), foc) : -1;
    bar.innerHTML = "";
    var f = el("div", "lua-sbar-filters");
    [["", "Todo"], ["movie", "Películas"], ["series", "Series"]].forEach(function (o) {
      f.appendChild(chip(o[1], "lua-stype", filters.type === o[0], function () { filters.type = o[0]; paint(true); }, "Tipo: " + o[1]));
    });
    f.appendChild(el("span", "lua-ssep"));
    f.appendChild(chip(filters.genre ? filters.genre + " ▾" : "Género ▾", "lua-sdrop", !!filters.genre, function () { openPop("genre"); }, "Filtrar por género"));
    var decLabel = { "": "Año ▾", "2020": "2020s ▾", "2010": "2010s ▾", "2000": "2000s ▾", old: "Antes de 2000 ▾" }[filters.decade];
    f.appendChild(chip(decLabel, "lua-sdrop", !!filters.decade, function () { openPop("year"); }, "Filtrar por año"));
    if (anyFilter()) f.appendChild(chip("Quitar filtros", "lua-sclear", false, function () { filters = { type: "", genre: "", decade: "" }; paint(true); }));
    bar.appendChild(f);
    var r = recents();
    if (!query() && r.length) {
      var rc = el("div", "lua-sbar-recent");
      rc.appendChild(el("span", "lua-slabel", "Recientes"));
      r.slice(0, 6).forEach(function (q) { rc.appendChild(chip(q, "lua-srecent", false, function () { runQuery(q); }, "Buscar " + q)); });
      rc.appendChild(chip("Borrar", "lua-sclear", false, function () { K.set(RECENT, []); paint(); }, "Borrar búsquedas recientes"));
      bar.appendChild(rc);
    }
    if (focIdx >= 0 && window.__xuper && window.__xuper.focus) {
      var all = bar.querySelectorAll(".lua-schip");
      var n = all[Math.min(focIdx, all.length - 1)];
      if (n) window.__xuper.focus(n);
    }
  }

  function openPop(kind) {
    closePop();
    pop = el("div", "lua-spop");
    pop.setAttribute("role", "listbox");
    var opts = kind === "genre"
      ? [["", "Todos los géneros"]].concat(genres().map(function (g) { return [g, g]; }))
      : [["", "Todos los años"], ["2020", "2020 en adelante"], ["2010", "2010 – 2019"], ["2000", "2000 – 2009"], ["old", "Antes de 2000"]];
    var cur = kind === "genre" ? filters.genre : filters.decade;
    opts.forEach(function (o) {
      pop.appendChild(chip(o[1], "lua-sopt", cur === o[0], function () {
        if (kind === "genre") filters.genre = o[0]; else filters.decade = o[0];
        closePop(); paint(true);
      }));
    });
    screen().appendChild(pop);
    var first = pop.querySelector(".is-on") || pop.querySelector(".lua-schip");
    if (first && window.__xuper && window.__xuper.focus) window.__xuper.focus(first);
  }
  function closePop() { if (pop) pop.remove(); pop = null; }

  function card(r) {
    var it = r.it;
    var c = el("div", "lua-scard focusable");
    c.setAttribute("role", "button");
    c.setAttribute("aria-label", it.title + (yearOf(it) ? ", " + yearOf(it) : ""));
    c._item = it;
    var img = el("img", "lua-scard-img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = it.poster || it.landscape || "assets/original/common/bg_placehoder_vertical.png";
    img.onerror = function () { img.onerror = null; img.src = "assets/original/common/bg_placehoder_vertical.png"; };
    c.appendChild(img);
    if (window.LuaArt && window.LuaArt.enabled && window.LuaArt.enabled()) {
      window.LuaArt.posterFor(it).then(function (u) { if (u && img.isConnected) window.LuaArt.swapImage(img, u); });
    }
    var t = el("div", "lua-scard-title", it.title);
    c.appendChild(t);
    var meta = [yearOf(it) || "", isSeries(it) ? "Serie" : "Película", it.score && it.score !== "—" ? "★ " + it.score : ""].filter(Boolean).join(" · ");
    c.appendChild(el("div", "lua-scard-meta", meta));
    var open = function () {
      remember(query());
      if (window.__xuper && window.__xuper.openDetail) window.__xuper.openDetail(r.idx);
    };
    c._activate = open;
    c.addEventListener("click", function (ev) { ev.stopPropagation(); open(); });
    return c;
  }

  function paintGrid(reset) {
    var s = screen();
    var on = anyFilter();
    s.classList.toggle("lua-filtering", on);
    if (!on) { grid.innerHTML = ""; lastSig = ""; return; }
    var sig = query() + "|" + filters.type + "|" + filters.genre + "|" + filters.decade;
    if (!reset && sig === lastSig) return;
    lastSig = sig;
    var list = results();
    grid.innerHTML = "";
    grid.scrollTop = 0;
    var head = el("div", "lua-sgrid-head", list.length ? list.length + (list.length === 1 ? " título" : " títulos") + (query() ? " para “" + query() + "”" : "") : "Ningún título coincide con los filtros.");
    grid.appendChild(head);
    var wrap = el("div", "lua-sgrid-items");
    grid.appendChild(wrap);
    shown = 0;
    function more() {
      var next = list.slice(shown, shown + 70);
      next.forEach(function (r) { wrap.appendChild(card(r)); });
      shown += next.length;
      var old = grid.querySelector(".lua-smore");
      if (old) old.remove();
      if (shown < Math.min(list.length, MAX_RESULTS * 4)) {
        var m = chip("Ver más (" + (list.length - shown) + ")", "lua-smore", false, more);
        grid.appendChild(m);
      }
    }
    more();
  }

  function paint(reset) {
    var s = screen();
    if (!s) return;
    build();
    paintBar();
    paintGrid(reset);
  }

  // Recordar la búsqueda al confirmar (Enter / botón Buscar) o al abrir un resultado de app.js
  // keyup: desktop-ui.js consume el keydown de Enter en el campo
  document.addEventListener("keyup", function (ev) {
    var sc = screen();
    if (ev.key === "Enter" && sc && sc.classList.contains("is-active") && query()) remember(query());
  }, true);
  document.addEventListener("click", function (ev) {
    var s = screen();
    if (!s || !s.classList.contains("is-active")) return;
    var t = ev.target.closest && ev.target.closest(".search-results .poster, .search-sug-chip, .kb-search-btn, [class*='search-btn']");
    if (t) remember(query());
    if (pop && !(ev.target.closest && ev.target.closest(".lua-spop"))) closePop();
  }, true);
  // _activate de los resultados de app.js (teclado): recordar la consulta al entrar al detalle
  var lastScreen = "";
  setInterval(function () {
    var cur = K.screen();
    if (lastScreen === "search" && cur === "detail" && query()) remember(query());
    lastScreen = cur;
  }, 400);

  // Escape cierra el desplegable
  window.addEventListener("keydown", function (ev) {
    if (pop && ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); closePop(); var b = bar && bar.querySelector(".lua-sdrop"); if (b && window.__xuper) window.__xuper.focus(b); }
  }, true);

  // Repintar al entrar a la búsqueda y al escribir. La consulta se guarda en recientes
  // al confirmarla (change = Enter o salir del campo) o si queda quieta 4 s.
  var idleTimer = null;
  document.addEventListener("input", function (ev) {
    if (!ev.target || ev.target.id !== "kb-edit-input") return;
    if (bar) { paintBar(); paintGrid(false); }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { if (screen().classList.contains("is-active") && query().length >= 3) remember(query()); }, 4000);
  }, true);
  document.addEventListener("change", function (ev) {
    if (ev.target && ev.target.id === "kb-edit-input" && query()) remember(query());
  }, true);
  var s0 = null;
  (function wait() {
    s0 = screen();
    if (!s0) return setTimeout(wait, 300);
    new MutationObserver(function () {
      if (s0.classList.contains("is-active")) paint(false); else closePop();
    }).observe(s0, { attributes: true, attributeFilter: ["class"] });
    paint(false);
  })();

  /* ---------------------------------------------------------------------
     Teclado: barra de filtros, desplegable y grilla propia
     --------------------------------------------------------------------- */
  function focusN(n) { if (n && window.__xuper && window.__xuper.focus) { window.__xuper.focus(n); try { n.scrollIntoView({ block: "nearest" }); } catch (_) {} return true; } return false; }
  function focusBar() {
    var s = screen();
    if (!s || !s.classList.contains("is-active") || !bar) return false;
    return focusN(bar.querySelector(".lua-schip.is-on") || bar.querySelector(".lua-schip"));
  }
  function focusInput() {
    var i = document.getElementById("kb-edit-input");
    var box = i && (i.closest(".kb-edit") || i.parentNode);
    if (box) focusN(box);
    try { i.focus(); } catch (_) {}
  }
  function firstResult() {
    var s = screen();
    if (s.classList.contains("lua-filtering")) return grid.querySelector(".lua-scard, .lua-smore");
    return s.querySelector(".search-results.is-active .focusable, .search-hot:not(.is-hidden) .poster, .search-results .poster");
  }
  window.addEventListener("keydown", function (ev) {
    var s = screen();
    if (!s || !s.classList.contains("is-active") || K.isTyping(ev.target)) return;
    var cur = document.querySelector("#screen-search .is-focused");
    if (!cur) return;
    var k = ev.key, handled = false;
    if (pop && pop.contains(cur)) {
      var opts = Array.prototype.slice.call(pop.querySelectorAll(".lua-schip")), i = opts.indexOf(cur);
      var cols = Math.max(1, Math.round(pop.clientWidth / Math.max(1, cur.offsetWidth + 10)));
      if (k === "ArrowRight") handled = focusN(opts[Math.min(opts.length - 1, i + 1)]);
      else if (k === "ArrowLeft") handled = focusN(opts[Math.max(0, i - 1)]);
      else if (k === "ArrowDown") handled = focusN(nearest(opts, cur, 1));
      else if (k === "ArrowUp") handled = focusN(nearest(opts, cur, -1)) || true;
      void cols;
    } else if (bar && bar.contains(cur)) {
      var chips = Array.prototype.slice.call(bar.querySelectorAll(".lua-schip")), j = chips.indexOf(cur);
      if (k === "ArrowRight") handled = focusN(chips[Math.min(chips.length - 1, j + 1)]);
      else if (k === "ArrowLeft") handled = focusN(chips[Math.max(0, j - 1)]);
      else if (k === "ArrowUp") { focusInput(); handled = true; }
      else if (k === "ArrowDown") handled = focusN(firstResult());
    } else if (grid && grid.contains(cur)) {
      var cards = Array.prototype.slice.call(grid.querySelectorAll(".lua-scard, .lua-smore")), c = cards.indexOf(cur);
      var per = 7;
      if (k === "ArrowRight") handled = focusN(cards[Math.min(cards.length - 1, c + 1)]);
      else if (k === "ArrowLeft") handled = focusN(cards[Math.max(0, c - 1)]);
      else if (k === "ArrowDown") handled = focusN(cards[Math.min(cards.length - 1, c + per)]);
      else if (k === "ArrowUp") handled = c - per >= 0 ? focusN(cards[c - per]) : focusBar();
    } else if (k === "ArrowUp" && !s.classList.contains("lua-filtering")) {
      // Desde la primera fila de resultados de app.js, subir a la barra
      var r = cur.getBoundingClientRect(), b = bar && bar.getBoundingClientRect();
      if (b && cur.closest(".search-results, .search-hot") && r.top - b.bottom < r.height * 0.9) handled = focusBar();
    }
    if (handled) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  }, true);
  function nearest(list, cur, dir) {
    var r = cur.getBoundingClientRect(), best = null, bd = 1e9;
    list.forEach(function (n) {
      var q = n.getBoundingClientRect();
      if (dir > 0 ? q.top <= r.top + 2 : q.top >= r.top - 2) return;
      var dd = Math.abs(q.top - r.top) * 3 + Math.abs(q.left - r.left);
      if (dd < bd) { bd = dd; best = n; }
    });
    return best;
  }

  window.LuaSearch = {
    focusBar: focusBar, recents: recents, remember: remember, filters: function () { return Object.assign({}, filters); }, setFilter: function (k, v) { filters[k] = v; paint(true); } };
})();
