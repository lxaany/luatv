/* =========================================================================
   LuaTV — Servidores propios y TV Mundial (interfaz).

   - Ajustes → Servidores propios: agregar, editar, ordenar y quitar servidores
     Xtream, listas M3U (enlace o archivo) y API / JSON. Se guardan en el proceso
     principal (sources-store.js) con la contraseña cifrada; acá nunca vuelve.
   - Cada servidor (hasta 4) y "TV Mundial" son pestañas de la barra superior. La
     capa (.lua-src) muestra Canales / Películas / Series, categorías, búsqueda y
     una grilla con "Cargar más".
   - Películas y series se abren con el detalle de siempre (__xuper.openItem: ids
     "luasrc:…" que atiende service/sources.js). Al volver al inicio se reabre la capa.
   - Canales: la categoría elegida pasa a ser la lista de la TV en vivo
     (__xuper.loadChannels) y se abre el canal en pantalla completa; canal +/− recorre
     esa categoría.
   - Control parental: sin "Contenido para adultos" (o en un perfil infantil) se
     ocultan categorías y títulos +18 (el servicio filtra con el mismo criterio).
   - Carátulas de respaldo (window.LuaPosterFallback): si un póster no carga o es el
     de relleno, se busca uno en TVMaze, Jikan o iTunes (sin clave).
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;
  var api = (window.xuperDesktopInfo && window.xuperDesktopInfo.sources) || null;
  var WORLD_TAB = "luatv.world.tab";
  var WORLD_CC = "luatv.world.country";
  var MAX_TABS = 4;
  var PAGE = 120;
  var COUNTRIES = [["AR", "Argentina"], ["MX", "México"], ["CO", "Colombia"], ["CL", "Chile"], ["PE", "Perú"], ["ES", "España"],
    ["UY", "Uruguay"], ["PY", "Paraguay"], ["BO", "Bolivia"], ["EC", "Ecuador"], ["VE", "Venezuela"], ["CR", "Costa Rica"],
    ["GT", "Guatemala"], ["DO", "Rep. Dominicana"], ["US", "Estados Unidos"], ["BR", "Brasil"], ["SPA", "En español (todos)"]];
  var KIND_LABEL = { live: "Canales", movie: "Películas", series: "Series" };
  var TYPE_LABEL = { xtream: "Xtream", m3u: "Lista M3U", json: "API / JSON" };

  var servers = [];
  function loadServers() {
    if (!api) return Promise.resolve([]);
    return api.list().then(function (r) { servers = (r && r.list) || []; syncTabs(); return servers; }, function () { return servers; });
  }

  /* ---------------------------------------------------------------------
     Capa de navegación
     --------------------------------------------------------------------- */
  var layer, titleEl, search, kindsBox, catsBox, grid, status, moreBtn, refreshBtn;
  var view = null;         // {server, world, name, kind, category, q, offset, total, kinds}
  var reqSeq = 0, prevFocus = null, reopenOnHome = false, lastCard = null;

  function focusEl(n) {
    if (!n) return;
    var cur = document.querySelectorAll(".is-focused");
    for (var i = 0; i < cur.length; i++) cur[i].classList.remove("is-focused");
    n.classList.add("is-focused");
    try { n.scrollIntoView({ block: "nearest" }); } catch (_) {}
  }
  function chip(label, cls, fn) {
    var b = el("button", "lua-src-chip focusable " + (cls || ""), label);
    b.type = "button";
    b._activate = fn;
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
    return b;
  }
  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = el("div", "lua-src");
    layer.setAttribute("role", "dialog");
    var head = el("div", "lua-src-head");
    titleEl = el("div", "lua-src-title", "");
    head.appendChild(titleEl);
    search = K.input("Buscar por nombre", "", { onEnter: function () { reload(); } });
    search.classList.add("lua-src-search");
    head.appendChild(search);
    head.appendChild(K.button("Buscar", "lua-src-hbtn", function () { reload(); }));
    refreshBtn = K.button("Actualizar lista", "lua-src-hbtn", function () { reload(true); });
    head.appendChild(refreshBtn);
    var close = K.button("Cerrar", "lua-src-hbtn lua-src-close", closeLayer);
    close.setAttribute("aria-label", "Cerrar");
    head.appendChild(close);
    layer.appendChild(head);
    kindsBox = el("div", "lua-src-kinds");
    layer.appendChild(kindsBox);
    var body = el("div", "lua-src-body");
    catsBox = el("div", "lua-src-cats");
    catsBox.setAttribute("aria-label", "Categorías");
    body.appendChild(catsBox);
    var right = el("div", "lua-src-main");
    status = el("div", "lua-src-status");
    status.setAttribute("aria-live", "polite");
    right.appendChild(status);
    grid = el("div", "lua-src-grid");
    right.appendChild(grid);
    moreBtn = K.button("Cargar más", "lua-src-more", function () { loadPage(false); });
    right.appendChild(moreBtn);
    body.appendChild(right);
    layer.appendChild(body);
    (document.getElementById("app") || document.body).appendChild(layer);
    return layer;
  }

  function open(target) {
    ensureLayer();
    if (window.LuaRadio && window.LuaRadio.close) { try { window.LuaRadio.close(); } catch (_) {} }
    var same = view && ((target.world && view.world) || (target.server && view.server === target.server));
    if (!same) {
      view = target.world ?
        { world: true, name: "TV Mundial", kind: "live", country: K.get(WORLD_CC, "AR"), category: "*", q: "", offset: 0, total: 0, kinds: ["live"] } :
        { server: target.server, name: target.name, kind: "live", category: "*", q: "", offset: 0, total: 0, kinds: null };
      search.value = "";
    }
    prevFocus = prevFocus || document.querySelector(".is-focused");
    layer.classList.add("is-open");
    document.body.classList.add("lua-src-open");
    titleEl.textContent = view.name;
    markTabs();
    if (!same || !grid.children.length) start();
    else focusEl(grid.querySelector(".focusable") || kindsBox.querySelector(".is-on"));
  }
  function closeLayer() {
    if (!layer) return;
    try { search.blur(); } catch (_) {}
    layer.classList.remove("is-open");
    document.body.classList.remove("lua-src-open");
    reopenOnHome = false;
    markTabs();
    if (prevFocus && prevFocus.isConnected) focusEl(prevFocus);
    prevFocus = null;
  }
  function isOpen() { return !!(layer && layer.classList.contains("is-open")); }

  function start() {
    grid.textContent = ""; catsBox.textContent = ""; kindsBox.textContent = "";
    moreBtn.style.display = "none";
    if (view.world) { paintKinds(); reload(); return; }
    status.textContent = "Conectando con el servidor…";
    var seq = ++reqSeq;
    K.svc("srcKinds", { server: view.server }).then(function (r) {
      if (seq !== reqSeq) return;
      view.kinds = (r.kinds && r.kinds.length) ? r.kinds : ["live"];
      if (view.kinds.indexOf(view.kind) < 0) view.kind = view.kinds[0];
      paintKinds();
      reload();
    }, function (e) {
      if (seq !== reqSeq) return;
      status.textContent = "No se pudo abrir el servidor: " + (e && e.message || e);
      paintKinds();
    });
  }
  function paintKinds() {
    kindsBox.textContent = "";
    if (view.world) {
      COUNTRIES.forEach(function (c) {
        var b = chip(c[1], c[0] === view.country ? "is-on" : "", function () {
          view.country = c[0]; K.set(WORLD_CC, c[0]); view.category = "*"; paintKinds(); reload();
        });
        kindsBox.appendChild(b);
      });
      return;
    }
    (view.kinds || []).forEach(function (k) {
      kindsBox.appendChild(chip(KIND_LABEL[k], k === view.kind ? "is-on lua-src-kind" : "lua-src-kind", function () {
        if (view.kind === k) return;
        view.kind = k; view.category = "*"; paintKinds(); reload();
      }));
    });
  }
  function paintCats(cats) {
    catsBox.textContent = "";
    var all = chip("Todas", view.category === "*" ? "is-on" : "", function () { view.category = "*"; reload(); });
    catsBox.appendChild(all);
    (cats || []).forEach(function (c) {
      var b = chip(c.name, c.id === view.category ? "is-on" : "", function () { view.category = c.id; reload(); });
      b.appendChild(el("span", "lua-src-count", String(c.count)));
      catsBox.appendChild(b);
    });
  }
  function payload() {
    var p = { category: view.category, q: search.value.trim(), offset: view.offset, limit: PAGE, adult: K.adultOk() };
    if (view.world) p.country = view.country; else { p.server = view.server; p.kind = view.kind; }
    return p;
  }
  function reload(refresh) {
    view.offset = 0;
    grid.textContent = "";
    loadPage(true, refresh);
  }
  function loadPage(first, refresh) {
    var seq = ++reqSeq;
    var p = payload();
    if (refresh) p.refresh = true;
    status.textContent = first ? (view.kind === "live" ? "Cargando canales…" : "Cargando títulos…") : "Cargando más…";
    moreBtn.style.display = "none";
    K.svc(view.world ? "worldBrowse" : "srcBrowse", p).then(function (r) {
      if (seq !== reqSeq) return;
      if (first) paintCats(r.categories);
      view.total = r.total || 0;
      var frag = document.createDocumentFragment();
      (r.items || []).forEach(function (it) { frag.appendChild(view.kind === "live" ? liveCard(it) : vodCard(it)); });
      grid.appendChild(frag);
      view.offset += (r.items || []).length;
      var n = grid.children.length;
      status.textContent = !view.total ? (p.q ? "No hay resultados con ese nombre." : "No hay nada en esta categoría.") :
        n + " de " + view.total.toLocaleString("es") + (view.kind === "live" ? " canales" : view.kind === "movie" ? " películas" : " series");
      moreBtn.style.display = n < view.total ? "" : "none";
      if (first && isOpen() && !K.isTyping(document.activeElement)) {
        var cur = layer.querySelector(".is-focused");
        if (!cur || !cur.isConnected || !layer.contains(cur)) focusEl(grid.querySelector(".focusable") || catsBox.querySelector(".is-on"));
      }
    }, function (e) {
      if (seq !== reqSeq) return;
      status.textContent = "No se pudo cargar: " + (e && e.message || e);
    });
  }

  function paintImg(box, url, letter) {
    box.appendChild(el("span", "lua-src-letter", letter));
    if (!url) return;
    var img = new Image();
    img.alt = ""; img.decoding = "async"; img.loading = "lazy";
    img.className = "is-loading";
    img.onload = function () { if (img.naturalWidth > 8) { img.className = ""; box.classList.add("has-img"); } else img.remove(); };
    img.onerror = function () { img.remove(); };
    img.src = url;
    box.appendChild(img);
  }
  function first(name) { return String(name || "?").replace(/^[^\p{L}\p{N}]+/u, "").charAt(0).toUpperCase() || "•"; }
  function liveCard(it) {
    var c = el("button", "lua-src-live focusable");
    c.type = "button";
    c._ch = it;
    var logo = el("div", "lua-src-logo");
    paintImg(logo, it.logo, first(it.name));
    var t = el("div", "lua-src-ltext");
    t.appendChild(el("div", "lua-src-lname", it.name));
    if (it.group) t.appendChild(el("div", "lua-src-lsub", it.group));
    c.appendChild(logo); c.appendChild(t);
    c.setAttribute("aria-label", it.name);
    var go = function () { lastCard = c; playLive(it); };
    c._activate = go;
    c.addEventListener("click", function (ev) { ev.stopPropagation(); go(); });
    return c;
  }
  function vodCard(it) {
    var c = el("button", "lua-src-vod focusable");
    c.type = "button";
    c._item = it;
    var art = el("div", "lua-src-poster");
    paintImg(art, it.poster, first(it.title));
    if (!it.poster && fallbackOn()) {
      posterFallback(it).then(function (u) { if (u && art.isConnected && !art.classList.contains("has-img")) { art.textContent = ""; paintImg(art, u, first(it.title)); } });
    }
    c.appendChild(art);
    var t = el("div", "lua-src-vtitle", it.title);
    c.appendChild(t);
    var meta = [it.year, it.score && Number(it.score) > 0 ? "★ " + it.score : ""].filter(Boolean).join(" · ");
    if (meta) c.appendChild(el("div", "lua-src-vmeta", meta));
    c.setAttribute("aria-label", it.title + (it.year ? ", " + it.year : ""));
    var go = function () { lastCard = c; openVod(it); };
    c._activate = go;
    c.addEventListener("click", function (ev) { ev.stopPropagation(); go(); });
    return c;
  }

  function openVod(it) {
    var x = window.__xuper;
    if (!x || !x.openItem) return;
    var copy = {};
    Object.keys(it).forEach(function (k) { copy[k] = it[k]; });
    layer.classList.remove("is-open");
    document.body.classList.remove("lua-src-open");
    reopenOnHome = true;
    x.openItem(copy);
  }
  function playLive(it) {
    var x = window.__xuper;
    if (!x || !x.loadChannels) return;
    status.textContent = "Abriendo " + it.name + "…";
    var p = payload();
    p.offset = 0; p.limit = 3000; p.q = "";
    // La TV en vivo recorre la categoría elegida (canal + / −).
    K.svc(view.world ? "worldBrowse" : "srcBrowse", p).then(function (r) {
      var list = (r.items || []).map(function (c) {
        return { name: c.name, logo: c.logo, group: c.group, streamUrl: c.streamUrl, channelCode: c.channelCode, now: c.now || "" };
      });
      var idx = 0;
      list.forEach(function (c, i) { if (c.streamUrl === it.streamUrl) idx = i; });
      if (!list.length) { list = [it]; idx = 0; }
      layer.classList.remove("is-open");
      document.body.classList.remove("lua-src-open");
      reopenOnHome = true;
      x.loadChannels(list, function () {
        try { x.liveChannel(idx); } catch (_) {}
        setTimeout(function () { try { x.openPlayer("live"); } catch (_) {} }, 60);
      });
    }, function (e) { status.textContent = "No se pudo abrir el canal: " + (e && e.message || e); });
  }
  // Al volver al inicio desde el detalle o el reproductor, se reabre la capa.
  setInterval(function () {
    if (!reopenOnHome || !layer) return;
    if (K.screen() === "home" && !isOpen()) {
      reopenOnHome = false;
      layer.classList.add("is-open");
      document.body.classList.add("lua-src-open");
      markTabs();
      var c = lastCard && lastCard.isConnected ? lastCard : grid.querySelector(".focusable");
      focusEl(c || kindsBox.querySelector(".is-on"));
    }
  }, 400);

  /* Navegación con flechas (igual que la radio: el elemento más cercano en esa dirección) */
  function move(cur, dir) {
    var items = Array.prototype.filter.call(layer.querySelectorAll(".focusable"), function (n) {
      var r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && n.offsetParent !== null;
    });
    if (!cur || items.indexOf(cur) < 0) return items[0];
    var a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bestD = Infinity;
    var inCats = catsBox.contains(cur);
    items.forEach(function (n) {
      if (n === cur) return;
      // En la lista de categorías, arriba/abajo se queda en la lista.
      if (inCats && (dir === "ArrowDown" || dir === "ArrowUp") && !catsBox.contains(n)) return;
      var b = n.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2, dx = bx - ax, dy = by - ay;
      var ok = dir === "ArrowRight" ? dx > 4 && Math.abs(dy) < Math.max(a.height, 200) :
        dir === "ArrowLeft" ? dx < -4 && Math.abs(dy) < Math.max(a.height, 200) :
        dir === "ArrowDown" ? dy > 4 : dy < -4;
      if (!ok) return;
      var d = (dir === "ArrowDown" || dir === "ArrowUp") ? Math.abs(dy) + Math.abs(dx) * 2 : Math.abs(dx) + Math.abs(dy) * 4;
      if (d < bestD) { bestD = d; best = n; }
    });
    return best;
  }
  window.addEventListener("keydown", function (ev) {
    if (!isOpen()) return;
    if (K.isTyping(ev.target)) {
      if (ev.key === "ArrowDown") { ev.preventDefault(); ev.stopImmediatePropagation(); search.blur(); focusEl(grid.querySelector(".focusable") || kindsBox.querySelector(".focusable")); }
      return;
    }
    var cur = layer.querySelector(".is-focused");
    if (ev.key === "Escape" || ev.key === "Backspace") closeLayer();
    else if (/^Arrow/.test(ev.key)) { var n = move(cur, ev.key); if (n) focusEl(n); }
    else if (ev.key === "Enter" || ev.key === " ") { if (cur && cur._activate) cur._activate(); }
    else if (ev.key.length === 1 && /[\p{L}\p{N}]/u.test(ev.key) && !ev.ctrlKey && !ev.altKey && !ev.metaKey) { focusEl(search); search.focus(); return; }
    else return;
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  document.addEventListener("mouseover", function (ev) {
    if (!isOpen()) return;
    var f = ev.target.closest && ev.target.closest(".lua-src .focusable");
    if (f && !f.classList.contains("is-focused")) focusEl(f);
  }, true);
  // Cerca del final de la grilla se cargan más automáticamente.
  document.addEventListener("scroll", function (ev) {
    if (!isOpen() || ev.target !== grid) return;
    if (moreBtn.style.display !== "none" && grid.scrollTop + grid.clientHeight > grid.scrollHeight - 600) {
      if (!grid._busy) { grid._busy = true; loadPage(false); setTimeout(function () { grid._busy = false; }, 800); }
    }
  }, true);

  /* ---------------------------------------------------------------------
     Pestañas de la barra superior
     --------------------------------------------------------------------- */
  function worldTabOn() { return K.get(WORLD_TAB, true) !== false; }
  function tabTargets() {
    var t = servers.slice(0, MAX_TABS).map(function (s) { return { key: "s:" + s.id, label: s.name, server: s.id, name: s.name }; });
    if (worldTabOn()) t.push({ key: "world", label: "TV Mundial", world: true, name: "TV Mundial" });
    return t;
  }
  function syncTabs() {
    var tabs = document.getElementById("home-tabs");
    if (!tabs) return;
    var want = tabTargets(), keys = want.map(function (w) { return w.key; });
    Array.prototype.forEach.call(tabs.querySelectorAll(".lua-nav-src"), function (t) {
      if (keys.indexOf(t.getAttribute("data-key")) < 0) t.remove();
    });
    var anchor = tabs.querySelector(".lua-nav-radio") || tabs.querySelector(".pc-nav-extra");
    want.forEach(function (w) {
      var t = tabs.querySelector('.lua-nav-src[data-key="' + w.key + '"]');
      if (!t) {
        t = el("div", "tab-item focusable lua-nav-src");
        t.setAttribute("data-key", w.key);
        t.innerHTML = '<div class="tab-title"></div>';
        t.addEventListener("click", function (ev) { ev.stopPropagation(); t._activate(); });
      }
      t._activate = function () { open(w); };
      t.querySelector(".tab-title").textContent = w.label;
      t.title = w.world ? "Canales abiertos del mundo (IPTV-Org y Free-TV)" : w.label + " (servidor propio)";
      if (anchor) tabs.insertBefore(t, anchor); else tabs.appendChild(t);
    });
    markTabs();
    if (typeof fitTabs === "function") fitTabs();
  }
  function markTabs() {
    var on = isOpen() && view;
    Array.prototype.forEach.call(document.querySelectorAll(".lua-nav-src"), function (t) {
      var k = t.getAttribute("data-key");
      t.classList.toggle("lua-nav-on", !!on && (view.world ? k === "world" : k === "s:" + view.server));
    });
  }
  // Con varias pestañas extra la barra no entra: se achican de a poco hasta que la última
  // termina antes de los íconos de la derecha (buscar, perfil).
  var FIT = ["lua-tabs-fit1", "lua-tabs-fit2", "lua-tabs-fit3"];
  function fitTabs() {
    var tabs = document.getElementById("home-tabs"), icons = document.getElementById("home-notify");
    if (!tabs || !icons || !tabs.offsetParent) return;
    var items = tabs.querySelectorAll(".tab-item");
    if (!items.length) return;
    function overflows() {
      var last = items[items.length - 1].getBoundingClientRect(), ic = icons.getBoundingClientRect();
      return ic.width > 0 && last.right > ic.left - 12;
    }
    var level = 0;
    FIT.forEach(function (c, i) { if (tabs.classList.contains(c)) level = i + 1; });
    // Se prueba desde el tamaño normal cada vez (las pestañas pueden haber cambiado).
    FIT.forEach(function (c) { tabs.classList.remove(c); });
    var k = 0;
    while (overflows() && k < FIT.length) { tabs.classList.add(FIT[k]); k++; }
    if (k !== level) markTabs();
  }
  setInterval(function () {
    var tabs = document.getElementById("home-tabs");
    if (tabs && tabs.querySelectorAll(".lua-nav-src").length !== tabTargets().length) syncTabs();
    fitTabs();
  }, 1000);
  window.addEventListener("resize", function () { setTimeout(fitTabs, 100); });

  /* ---------------------------------------------------------------------
     Ajustes → Servidores propios
     --------------------------------------------------------------------- */
  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 7h.01M7 17h.01"/></svg>';
  K.panel("servers", ICON, function () {
    var panel = K.basePanel("Servidores propios",
      "Agrega tus propias fuentes: un servidor Xtream (dirección, usuario y contraseña), una lista M3U o un catálogo en JSON. " +
      "Cada uno aparece como una pestaña en la barra superior, con sus canales, películas y series.");
    var listCard = K.card("Tus servidores");
    var listBox = el("div", "lua-srv-list");
    listCard.appendChild(listBox);
    panel.appendChild(listCard);

    // ---- Formulario ----
    var form = K.card("Agregar servidor");
    var formTitle = form.querySelector(".lua-label");
    var editing = null, type = "xtream", m3uFile = null;
    var typeRow = K.choice("Tipo", "", [{ v: "xtream", label: "Xtream" }, { v: "m3u", label: "Lista M3U" }, { v: "json", label: "API / JSON" }],
      function () { return type; }, function (v) { type = v; paintForm(); });
    form.appendChild(typeRow);
    function field(label, inp, help) {
      var w = el("div", "lua-srv-field");
      w.appendChild(el("div", "lua-srv-flabel", label));
      w.appendChild(inp);
      w.appendChild(el("div", "lua-srv-fhelp", help || ""));
      form.appendChild(w);
      return w;
    }
    var nameIn = K.input("Ej.: Mi servidor", ""), urlIn = K.input("http://servidor.com:8080", ""), userIn = K.input("Usuario", "");
    var passIn = K.input("Contraseña", "", { type: "password" }), tokIn = K.input("Clave o token (opcional)", "", { type: "password" });
    [nameIn, urlIn, userIn, passIn, tokIn].forEach(function (i) { i.classList.add("lua-input-wide"); });
    var fName = field("Nombre", nameIn, "Así se llama la pestaña en la barra superior.");
    var fUrl = field("Dirección", urlIn, "");
    var fUser = field("Usuario", userIn);
    var fPass = field("Contraseña", passIn, "Se guarda cifrada en esta PC.");
    var fTok = field("Clave de la API", tokIn, "Se manda como «Authorization: Bearer» y «X-API-Key». Se guarda cifrada.");
    // Archivo M3U
    var fileIn = el("input"); fileIn.type = "file"; fileIn.accept = ".m3u,.m3u8,.txt"; fileIn.style.display = "none";
    var fileRow = el("div", "lua-row lua-srv-file");
    var fileName = el("span", "lua-srv-fname", "");
    fileRow.appendChild(K.button("Elegir archivo…", "", function () { fileIn.click(); }));
    fileRow.appendChild(fileName);
    fileRow.appendChild(fileIn);
    form.appendChild(fileRow);
    fileIn.addEventListener("change", function () {
      var f = fileIn.files && fileIn.files[0];
      if (!f) return;
      if (f.size > 64 * 1024 * 1024) { st.set("El archivo es demasiado grande (máximo 64 MB).", "error"); return; }
      var rd = new FileReader();
      rd.onload = function () { m3uFile = { name: f.name, content: String(rd.result || "") }; urlIn.value = ""; fileName.textContent = f.name; st.set("", ""); };
      rd.onerror = function () { st.set("No se pudo leer el archivo.", "error"); };
      rd.readAsText(f);
    });
    var insecure = false;
    var insRow = K.toggle("Aceptar certificado no válido", "Solo si el servidor usa https con un certificado vencido o propio y confías en él. Se aplica solo a este servidor.",
      function () { return insecure; }, function (v) { insecure = v; });
    form.appendChild(insRow);
    var st = K.status();
    var actions = el("div", "lua-row");
    var saveBtn = K.button("Probar y guardar", "lua-btn-primary", function () { doSave(false); });
    var forceBtn = K.button("Guardar igual", "", function () { doSave(true); });
    var cancelBtn = K.button("Cancelar", "", function () { resetForm(); });
    actions.appendChild(saveBtn); actions.appendChild(forceBtn); actions.appendChild(cancelBtn);
    form.appendChild(actions);
    form.appendChild(st);
    panel.appendChild(form);

    function paintForm() {
      typeRow._paint();
      fUser.style.display = fPass.style.display = type === "xtream" ? "" : "none";
      fTok.style.display = type === "json" ? "" : "none";
      fileRow.style.display = type === "m3u" ? "" : "none";
      urlIn.placeholder = type === "xtream" ? "http://servidor.com:8080" : type === "m3u" ? "https://…/lista.m3u (o elige un archivo)" : "https://…/catalogo.json";
      fUrl.querySelector(".lua-srv-fhelp").textContent = type === "xtream" ? "La dirección del panel, con el puerto si tiene. Sirve también la del enlace get.php." :
        type === "m3u" ? "Enlace a la lista. Los enlaces a archivos de video pasan a Películas y los «Serie S01E02», a Series." :
        "Debe devolver una lista de títulos con «title» y «url» (o «stream_url»). Se aceptan películas, series con «episodes» y canales.";
      passIn.placeholder = editing && editing.hasPass ? "Sin cambios (escribe para reemplazarla)" : "Contraseña";
      tokIn.placeholder = editing && editing.hasToken ? "Sin cambios (escribe para reemplazarla)" : "Clave o token (opcional)";
      fileName.textContent = m3uFile ? m3uFile.name : editing && editing.file ? editing.file + " (guardado)" : "Ningún archivo";
      formTitle.textContent = editing ? "Editar «" + editing.name + "»" : "Agregar servidor";
      cancelBtn.style.display = editing ? "" : "none";
      insRow._paint();
    }
    function resetForm() {
      editing = null; type = "xtream"; m3uFile = null; insecure = false;
      nameIn.value = urlIn.value = userIn.value = passIn.value = tokIn.value = "";
      forceBtn.style.display = "none";
      st.set("", "");
      paintForm();
    }
    function edit(s) {
      editing = s; type = s.type; m3uFile = null; insecure = !!s.insecure;
      nameIn.value = s.name; urlIn.value = s.url || ""; userIn.value = s.user || ""; passIn.value = ""; tokIn.value = "";
      forceBtn.style.display = "none";
      st.set("", "");
      paintForm();
      try { form.scrollIntoView({ block: "start", behavior: "smooth" }); } catch (_) {}
    }
    function doSave(force) {
      if (!api) { st.set("Esta función necesita la app de escritorio.", "error"); return; }
      var p = { id: editing ? editing.id : "", type: type, name: nameIn.value, url: urlIn.value, user: userIn.value, pass: passIn.value,
        token: tokIn.value, insecure: insecure, force: !!force };
      if (type === "m3u" && m3uFile) { p.content = m3uFile.content; p.fileName = m3uFile.name; p.url = ""; }
      st.set(force ? "Guardando…" : "Probando la conexión… (puede tardar hasta un minuto)", "");
      saveBtn.disabled = true;
      api.save(p).then(function (r) {
        saveBtn.disabled = false;
        if (!r || !r.ok) {
          st.set((r && r.error) || "No se pudo guardar.", "error");
          forceBtn.style.display = r && r.canForce ? "" : "none";
          return;
        }
        servers = r.list || servers;
        var msg = (r.warning ? "Guardado sin probar: " + r.warning : r.summary || "Guardado.");
        resetForm();
        st.set(msg, r.warning ? "" : "ok");
        paintList();
        syncTabs();
      }, function (e) { saveBtn.disabled = false; st.set("No se pudo guardar: " + (e && e.message || e), "error"); });
    }

    function paintList() {
      listBox.textContent = "";
      if (!servers.length) {
        listBox.appendChild(el("p", "lua-sub", "Todavía no agregaste servidores."));
        return;
      }
      servers.forEach(function (s, i) {
        var row = el("div", "lua-srv-row");
        var txt = el("div", "lua-srv-text");
        txt.appendChild(el("div", "lua-srv-name", s.name));
        var sub = TYPE_LABEL[s.type] + " · " + (s.file ? s.file : s.url.replace(/^https?:\/\//, "").replace(/\/.*$/, "")) + (s.user ? " · " + s.user : "");
        txt.appendChild(el("div", "lua-srv-sub", sub + (s.insecure ? " · certificado no verificado" : "")));
        if (s.summary) txt.appendChild(el("div", "lua-srv-sub", s.summary));
        if (i >= MAX_TABS) txt.appendChild(el("div", "lua-srv-sub", "Sin pestaña (solo las primeras " + MAX_TABS + "): ábrelo desde acá o súbelo en la lista."));
        row.appendChild(txt);
        var btns = el("div", "lua-row lua-srv-btns");
        btns.appendChild(K.button("Abrir", "lua-btn-primary", function () { open({ server: s.id, name: s.name }); }));
        btns.appendChild(K.button("Editar", "", function () { edit(s); }));
        if (i > 0) btns.appendChild(K.button("Subir", "", function () {
          api.move(s.id, -1).then(function (r) { servers = r.list || servers; paintList(); syncTabs(); });
        }));
        btns.appendChild(K.button("Quitar", "", function (b) {
          if (!b._sure) { b._sure = true; b.textContent = "¿Quitar? Toca otra vez"; setTimeout(function () { b._sure = false; b.textContent = "Quitar"; }, 4000); return; }
          api.remove(s.id).then(function (r) { servers = r.list || []; if (editing && editing.id === s.id) resetForm(); paintList(); syncTabs(); });
        }));
        row.appendChild(btns);
        listBox.appendChild(row);
      });
    }

    var world = K.card("TV Mundial", "Canales abiertos y gratuitos de las listas públicas IPTV-Org y Free-TV, por país y categoría. Algunos pueden no funcionar: dependen de cada canal.");
    world.appendChild(K.toggle("Mostrar la pestaña TV Mundial", "", worldTabOn, function (v) { K.set(WORLD_TAB, !!v); syncTabs(); }));
    panel.appendChild(world);
    panel.appendChild(el("p", "lua-help", "Usa solo servidores y listas a los que tengas acceso legítimo. LuaTV no ofrece contenido: solo reproduce lo que tú agregas."));

    resetForm();
    paintList();
    K.onShow(panel, function () { loadServers().then(paintList); });
    return panel;
  });

  /* ---------------------------------------------------------------------
     Carátulas de respaldo (sin clave)
     --------------------------------------------------------------------- */
  var FALLBACK = "luatv.posterFallback";
  function fallbackOn() { return K.get(FALLBACK, true) !== false; }
  var memo = {};
  function posterFallback(item) {
    var title = String(item.title || item.name || "").trim();
    if (!title) return Promise.resolve("");
    var kind = /anime/i.test(String(item.category || "") + " " + String(item.genres || "") + " " + String(item.group || "")) ? "anime" :
      (item.type === "teleplay" || /serie|novela/i.test(String(item.kind || item.category || ""))) ? "serie" : "movie";
    var key = kind + "|" + title.toLowerCase() + "|" + (item.year || "");
    if (!memo[key]) memo[key] = K.svc("posterFallback", { title: title, kind: kind, year: item.year || "" }).then(function (r) { return r.url || ""; }, function () { return ""; });
    return memo[key];
  }
  var PLACEHOLDER = /bg_placehoder_vertical|img_thubnail_default|placeholder/i;
  var SEL = ".poster img.p-img, .history-card img, .section-grid .poster img, .lua-scard-img img";
  function itemFor(img) {
    var card = img.closest(".poster, .history-card, .dcat-card, .lua-scard, [class*='card']");
    return card && card._item ? card._item : null;
  }
  function tryFallback(img) {
    if (!fallbackOn() || img.dataset.luaFb) return;
    if (window.LuaArt && window.LuaArt.enabled && window.LuaArt.enabled() && img.dataset.luaArt) return;   // ya tiene la de TMDB
    var item = itemFor(img);
    if (!item) return;
    img.dataset.luaFb = "1";
    posterFallback(item).then(function (u) {
      if (!u || !img.isConnected) return;
      img.onerror = null;
      img.setAttribute("src", u);
      if (img.hasAttribute("data-poster-src")) img.setAttribute("data-poster-src", u);
    });
  }
  document.addEventListener("error", function (ev) {
    var t = ev.target;
    if (t && t.tagName === "IMG" && t.matches && t.matches(SEL)) tryFallback(t);
  }, true);
  document.addEventListener("load", function (ev) {
    var t = ev.target;
    if (t && t.tagName === "IMG" && PLACEHOLDER.test(t.getAttribute("src") || "") && t.matches && t.matches(SEL)) tryFallback(t);
  }, true);

  window.LuaPosterFallback = {
    lookup: posterFallback,
    card: function () {
      var c = K.card("Carátulas de respaldo", "Si un título no tiene imagen, se busca una en TVMaze (series), Jikan (anime) o iTunes (películas). No hace falta clave.");
      c.appendChild(K.toggle("Buscar carátulas que faltan", "", fallbackOn, function (v) { K.set(FALLBACK, !!v); }));
      return c;
    }
  };

  window.LuaSources = { open: open, close: closeLayer, isOpen: isOpen, reload: loadServers };
  loadServers();
})();
