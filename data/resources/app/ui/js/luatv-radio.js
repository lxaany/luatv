/* =========================================================================
   LuaTV — Radio en vivo (emisoras de Radio Browser; servicio: service/radio.js).

   - Pestaña "Radio" en la barra superior (y tecla R en Inicio). Abre una capa
     con países, búsqueda por nombre, "Mis radios" (favoritas, luatv.radio.favs)
     y la grilla de emisoras. Teclado propio en fase de captura, como la guía.
   - Barra "Escuchando" abajo a la izquierda mientras suena, también con la capa
     cerrada: pausa, favorita, volumen (el global de LuaVolume) y detener.
   - Mientras suena la radio, los videos de la página (TV en vivo, mini
     reproductor) quedan en silencio y los tráileres arrancan silenciados
     (window.__luaRadioOn). Al abrir el reproductor a pantalla completa, la radio
     se detiene.
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;

  var FAVS = "luatv.radio.favs", COUNTRY = "luatv.radio.country";
  var COUNTRIES = [
    ["AR", "Argentina"], ["MX", "México"], ["CO", "Colombia"], ["CL", "Chile"], ["PE", "Perú"],
    ["ES", "España"], ["UY", "Uruguay"], ["PY", "Paraguay"], ["BO", "Bolivia"], ["EC", "Ecuador"],
    ["VE", "Venezuela"], ["CR", "Costa Rica"], ["GT", "Guatemala"], ["DO", "Rep. Dominicana"],
    ["US", "Estados Unidos"], ["BR", "Brasil"]
  ];
  var ICON = {
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>',
    starOn: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>',
    radio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8l10-4"/><circle cx="15.5" cy="14" r="2.5"/><path d="M6.5 12.5h4M6.5 15.5h4"/></svg>'
  };

  function favs() { var f = K.get(FAVS, []); return Array.isArray(f) ? f : []; }
  function isFav(id) { return favs().some(function (s) { return s.id === id; }); }
  function toggleFav(st) {
    var f = favs(), i = -1;
    f.forEach(function (s, k) { if (s.id === st.id) i = k; });
    if (i >= 0) f.splice(i, 1);
    else f.unshift({ id: st.id, name: st.name, stream: st.stream, hls: !!st.hls, logo: st.logo || "", city: st.city || "", tags: st.tags || "", country: st.country || "" });
    K.set(FAVS, f.slice(0, 100));
    return i < 0;
  }
  function defaultCountry() {
    var saved = K.get(COUNTRY, "");
    if (saved) return saved;
    var m = /-([A-Z]{2})$/i.exec(navigator.language || "");
    var cc = m ? m[1].toUpperCase() : "";
    return COUNTRIES.some(function (c) { return c[0] === cc; }) ? cc : "AR";
  }

  /* ---------------------------------------------------------------------
     Reproducción
     --------------------------------------------------------------------- */
  var audio = new Audio();
  audio.preload = "none";
  audio.setAttribute("data-lua-radio", "");
  var hls = null, current = null, bar = null;

  function volume() {
    var v = window.LuaVolume ? window.LuaVolume.get() : { volume: 1, muted: false };
    audio.volume = v.volume;
    audio.muted = v.muted;
  }
  if (window.LuaVolume) window.LuaVolume.onChange(volume);

  // Silenciar los videos de la página mientras suena la radio (LuaVolume los dejaría con sonido
  // otra vez, por eso se marcan con data-lua-own-volume).
  function muteVideos(on) {
    window.__luaRadioOn = !!on;
    Array.prototype.forEach.call(document.querySelectorAll("video"), function (v) {
      if (on) { v.setAttribute("data-lua-own-volume", "radio"); v.muted = true; }
      else if (v.getAttribute("data-lua-own-volume") === "radio") {
        v.removeAttribute("data-lua-own-volume");
        if (window.LuaVolume) window.LuaVolume.apply(v); else v.muted = false;
      }
    });
  }
  document.addEventListener("playing", function (ev) {
    if (window.__luaRadioOn && ev.target && ev.target.tagName === "VIDEO") muteVideos(true);
  }, true);

  function setState(text) { if (bar) bar.querySelector(".lua-radio-now-sub").textContent = text; }
  function paintBar() {
    if (!bar) return;
    bar.classList.toggle("is-on", !!current);
    if (!current) return;
    bar.querySelector(".lua-radio-now-name").textContent = current.name;
    var logo = bar.querySelector(".lua-radio-now-logo");
    paintLogo(logo, current);
    bar.querySelector(".lua-radio-pp").innerHTML = audio.paused ? ICON.play : ICON.pause;
    bar.querySelector(".lua-radio-pp").setAttribute("aria-label", audio.paused ? "Reproducir" : "Pausar");
    var fav = isFav(current.id);
    var fb = bar.querySelector(".lua-radio-fav");
    fb.innerHTML = fav ? ICON.starOn : ICON.star;
    fb.setAttribute("aria-label", fav ? "Quitar de Mis radios" : "Agregar a Mis radios");
    fb.title = fb.getAttribute("aria-label");
    markPlaying();
  }

  function load(st) {
    if (hls) { try { hls.destroy(); } catch (_) {} hls = null; }
    volume();
    if (st.hls && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ lowLatencyMode: false });
      hls.loadSource(st.stream);
      hls.attachMedia(audio);
      hls.on(window.Hls.Events.ERROR, function (_e, d) { if (d && d.fatal) failed(); });
    } else {
      audio.src = st.stream;
    }
    var p = audio.play();
    if (p && p.catch) p.catch(function (e) { if (!e || e.name !== "AbortError") failed(); });
  }
  function play(st) {
    ensureBar();
    current = st;
    setState("Conectando…");
    muteVideos(true);
    load(st);
    paintBar();
    if (st.id) K.svc("radioClick", { id: st.id }).catch(function () {});
  }
  function failed() {
    if (!current) return;
    setState("No se pudo reproducir esta emisora. Prueba con otra.");
    paintBar();
  }
  function togglePause() {
    if (!current) return;
    if (audio.paused) { setState("Conectando…"); muteVideos(true); load(current); }   // en vivo: se vuelve a conectar
    else { audio.pause(); setState("En pausa"); muteVideos(false); }
    paintBar();
  }
  function stop() {
    if (hls) { try { hls.destroy(); } catch (_) {} hls = null; }
    try { audio.pause(); audio.removeAttribute("src"); audio.load(); } catch (_) {}
    current = null;
    muteVideos(false);
    paintBar();
  }
  audio.addEventListener("playing", function () {
    if (!current) return;
    var bits = [current.city, current.codec && current.bitrate ? current.codec + " " + current.bitrate + " kbps" : current.codec].filter(Boolean);
    setState("En vivo" + (bits.length ? " · " + bits.join(" · ") : ""));
    paintBar();
  });
  audio.addEventListener("waiting", function () { if (current && !audio.paused) setState("Cargando…"); });
  audio.addEventListener("error", function () { if (current && !hls) failed(); });

  // Abrir el reproductor (canal a pantalla completa, película) detiene la radio.
  function watchPlayer() {
    var p = document.getElementById("screen-player");
    if (!p) return setTimeout(watchPlayer, 500);
    new MutationObserver(function () {
      if (current && p.classList.contains("is-active") && !p.classList.contains("is-mini")) stop();
    }).observe(p, { attributes: true, attributeFilter: ["class"] });
  }
  watchPlayer();

  function ensureBar() {
    if (bar && bar.isConnected) return bar;
    bar = el("div", "lua-radio-now");
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Radio");
    var logo = el("div", "lua-radio-now-logo");
    var txt = el("div", "lua-radio-now-text");
    txt.appendChild(el("div", "lua-radio-now-name"));
    txt.appendChild(el("div", "lua-radio-now-sub"));
    txt.addEventListener("click", function () { openRadio(); });
    txt.title = "Abrir Radio";
    function btn(cls, fn) {
      var b = el("button", "lua-radio-nbtn " + cls);
      b.type = "button";
      b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
      b._activate = fn;
      return b;
    }
    var pp = btn("lua-radio-pp", togglePause);
    var fav = btn("lua-radio-fav", function () { if (current) { toggleFav(current); paintBar(); if (country === "FAV") showFavs(); } });
    var st = btn("lua-radio-stop", stop);
    st.innerHTML = ICON.stop; st.setAttribute("aria-label", "Detener la radio"); st.title = "Detener la radio";
    bar.appendChild(logo); bar.appendChild(txt); bar.appendChild(pp); bar.appendChild(fav);
    if (window.LuaVolume && window.LuaVolume.control) bar.appendChild(window.LuaVolume.control("lua-vol-radio"));
    bar.appendChild(st);
    (document.getElementById("app") || document.body).appendChild(bar);
    return bar;
  }

  /* ---------------------------------------------------------------------
     Capa de emisoras
     --------------------------------------------------------------------- */
  var layer = null, grid = null, status = null, search = null, country = defaultCountry(), prevFocus = null, reqSeq = 0;

  function paintLogo(box, st) {
    box.textContent = "";
    box.classList.remove("has-img");
    var letter = el("span", "", (st.name || "?").replace(/^[^\p{L}\p{N}]+/u, "").charAt(0).toUpperCase() || "♪");
    box.appendChild(letter);
    if (!st.logo) return;
    var img = new Image();
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    // Dentro del documento desde el principio: una imagen "lazy" suelta nunca se descarga.
    img.className = "is-loading";
    img.onload = function () {
      if (img.naturalWidth > 8 && img.parentNode === box) { box.classList.add("has-img"); box.textContent = ""; img.className = ""; box.appendChild(img); }
      else if (img.parentNode) img.parentNode.removeChild(img);
    };
    img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); };
    img.src = st.logo;
    box.appendChild(img);
  }

  function card(st) {
    var c = el("button", "lua-radio-card focusable");
    c.type = "button";
    c._station = st;
    var logo = el("div", "lua-radio-logo");
    paintLogo(logo, st);
    var t = el("div", "lua-radio-ctext");
    t.appendChild(el("div", "lua-radio-cname", st.name));
    var sub = [st.city, st.tags].filter(Boolean).join(" · ");
    t.appendChild(el("div", "lua-radio-csub", sub || (st.codec ? st.codec + (st.bitrate ? " " + st.bitrate + " kbps" : "") : "")));
    c.appendChild(logo); c.appendChild(t);
    if (isFav(st.id)) c.classList.add("is-fav");
    c.setAttribute("aria-label", st.name + (sub ? ", " + sub : ""));
    var go = function () { play(st); };
    c._activate = go;
    c.addEventListener("click", function (ev) { ev.stopPropagation(); go(); });
    return c;
  }
  function markPlaying() {
    if (!grid) return;
    Array.prototype.forEach.call(grid.children, function (c) {
      var on = !!(current && c._station && c._station.id === current.id);
      c.classList.toggle("is-playing", on);
      if (c._station) c.classList.toggle("is-fav", isFav(c._station.id));
    });
  }
  function render(list, emptyText) {
    grid.textContent = "";
    if (!list.length) { status.textContent = emptyText; return; }
    status.textContent = list.length + (list.length === 1 ? " emisora" : " emisoras");
    var frag = document.createDocumentFragment();
    list.forEach(function (st) { frag.appendChild(card(st)); });
    grid.appendChild(frag);
    markPlaying();
  }
  function showFavs() {
    var f = favs();
    render(f, "Todavía no tienes radios guardadas. Mientras escuchas una, toca la estrella para agregarla.");
  }
  function loadStations() {
    var seq = ++reqSeq;
    paintChips();
    if (country === "FAV") { showFavs(); return; }
    var name = search.value.trim();
    grid.textContent = "";
    status.textContent = "Buscando emisoras…";
    K.svc("radioStations", { country: country, name: name }).then(function (r) {
      if (seq !== reqSeq) return;
      render(r.stations || [], name ? "No hay emisoras con ese nombre en este país." : "No se encontraron emisoras para este país.");
    }, function (e) {
      if (seq !== reqSeq) return;
      status.textContent = "No se pudo consultar el directorio de radios: " + (e && e.message || e);
    });
  }
  function paintChips() {
    Array.prototype.forEach.call(layer.querySelectorAll(".lua-radio-chip"), function (b) {
      var on = b.getAttribute("data-cc") === country;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }
  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = el("div", "lua-radio");
    layer.setAttribute("role", "dialog");
    layer.setAttribute("aria-label", "Radio en vivo");
    var head = el("div", "lua-radio-head");
    head.appendChild(el("div", "lua-radio-title", "Radio"));
    search = K.input("Buscar emisora por nombre", "", { onEnter: function () { if (country === "FAV") country = defaultCountry(); loadStations(); } });
    search.classList.add("lua-radio-search");
    head.appendChild(search);
    head.appendChild(K.button("Buscar", "lua-radio-hbtn", function () { if (country === "FAV") country = defaultCountry(); loadStations(); }));
    var close = K.button("Cerrar", "lua-radio-hbtn lua-radio-close", closeRadio);
    close.setAttribute("aria-label", "Cerrar Radio");
    head.appendChild(close);
    layer.appendChild(head);

    var chips = el("div", "lua-radio-chips");
    [["FAV", "★ Mis radios"]].concat(COUNTRIES).forEach(function (c) {
      var b = el("button", "lua-radio-chip focusable", c[1]);
      b.type = "button";
      b.setAttribute("data-cc", c[0]);
      var pick = function () {
        country = c[0];
        if (c[0] !== "FAV") K.set(COUNTRY, c[0]);
        loadStations();
      };
      b._activate = pick;
      b.addEventListener("click", function (ev) { ev.stopPropagation(); pick(); });
      chips.appendChild(b);
    });
    layer.appendChild(chips);
    status = el("div", "lua-radio-status");
    status.setAttribute("aria-live", "polite");
    layer.appendChild(status);
    grid = el("div", "lua-radio-grid");
    layer.appendChild(grid);
    layer.appendChild(el("div", "lua-radio-credit", "Directorio de radio-browser.info"));
    (document.getElementById("app") || document.body).appendChild(layer);
    return layer;
  }

  function openRadio() {
    ensureLayer();
    if (layer.classList.contains("is-open")) return;
    if (window.LuaSources && window.LuaSources.isOpen()) window.LuaSources.close();
    prevFocus = document.querySelector(".is-focused");
    layer.classList.add("is-open");
    document.body.classList.add("lua-radio-open");
    if (!grid.children.length) loadStations(); else { paintChips(); markPlaying(); }
    focusEl(layer.querySelector(".lua-radio-chip.is-on") || layer.querySelector(".lua-radio-chip"));
  }
  function closeRadio() {
    if (!layer) return;
    try { search.blur(); } catch (_) {}
    layer.classList.remove("is-open");
    document.body.classList.remove("lua-radio-open");
    if (prevFocus && prevFocus.isConnected) focusEl(prevFocus);
  }
  function focusEl(n) {
    if (!n) return;
    var cur = document.querySelectorAll(".is-focused");
    for (var i = 0; i < cur.length; i++) cur[i].classList.remove("is-focused");
    n.classList.add("is-focused");
    try { n.scrollIntoView({ block: "nearest" }); } catch (_) {}
  }
  // Navegación por flechas entre los elementos visibles de la capa (el más cercano en esa dirección).
  function move(cur, dir) {
    var items = Array.prototype.filter.call(layer.querySelectorAll(".focusable"), function (n) {
      var r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    });
    if (!cur || items.indexOf(cur) < 0) return items[0];
    var a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bestD = Infinity;
    items.forEach(function (n) {
      if (n === cur) return;
      var b = n.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2, dx = bx - ax, dy = by - ay;
      var ok = dir === "ArrowRight" ? dx > 4 && Math.abs(dy) < a.height * 0.6 :
        dir === "ArrowLeft" ? dx < -4 && Math.abs(dy) < a.height * 0.6 :
        dir === "ArrowDown" ? dy > 4 : dy < -4;
      if (!ok) return;
      var d = (dir === "ArrowDown" || dir === "ArrowUp") ? Math.abs(dy) * 1 + Math.abs(dx) * 2 : Math.abs(dx) + Math.abs(dy) * 4;
      if (d < bestD) { bestD = d; best = n; }
    });
    return best;
  }
  window.addEventListener("keydown", function (ev) {
    var open = layer && layer.classList.contains("is-open");
    if (!open) {
      var k = String(ev.key || "").toLowerCase();
      if (k === "r" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !K.isTyping(ev.target) && K.screen() === "home") {
        ev.preventDefault(); ev.stopImmediatePropagation(); openRadio();
      }
      return;
    }
    if (K.isTyping(ev.target)) {
      if (ev.key === "ArrowDown") { ev.preventDefault(); ev.stopImmediatePropagation(); search.blur(); focusEl(layer.querySelector(".lua-radio-chip.is-on") || layer.querySelector(".lua-radio-chip")); }
      return;   // el campo maneja sus teclas (Enter busca, Esc suelta el foco)
    }
    var cur = layer.querySelector(".is-focused");
    if (ev.key === "Escape" || ev.key === "Backspace") closeRadio();
    else if (/^Arrow/.test(ev.key)) { var n = move(cur, ev.key); if (n) focusEl(n); }
    else if (ev.key === "Enter" || ev.key === " ") { if (cur && cur._activate) cur._activate(); }
    else if (ev.key.length === 1 && /[\p{L}\p{N}]/u.test(ev.key) && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      focusEl(search); search.focus(); return;   // escribir va directo a la búsqueda
    } else return;
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  document.addEventListener("mouseover", function (ev) {
    if (!layer || !layer.classList.contains("is-open")) return;
    var f = ev.target.closest && ev.target.closest(".lua-radio .focusable");
    if (f && !f.classList.contains("is-focused")) focusEl(f);
  }, true);

  /* ---------------------------------------------------------------------
     Pestaña en la barra superior
     --------------------------------------------------------------------- */
  function syncTab() {
    var tabs = document.getElementById("home-tabs");
    if (!tabs || tabs.querySelector(".lua-nav-radio")) return;
    var t = el("div", "tab-item focusable lua-nav-radio");
    t.title = "Radio en vivo (R)";
    t.innerHTML = '<div class="tab-title">Radio</div>';
    t._activate = openRadio;
    t.addEventListener("click", function (ev) { ev.stopPropagation(); openRadio(); });
    var extra = tabs.querySelector(".pc-nav-extra");
    if (extra) tabs.insertBefore(t, extra); else tabs.appendChild(t);
  }
  setInterval(syncTab, 1000);
  syncTab();

  window.LuaRadio = { open: openRadio, close: closeRadio, stop: stop, playing: function () { return current; } };
})();
