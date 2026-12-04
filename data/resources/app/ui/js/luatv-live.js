/* =========================================================================
   LuaTV — Guía de programación (EPG) para la TV en vivo.

   El catálogo de canales no trae programación, así que se usa una guía XMLTV
   que el usuario configura en Ajustes → Guía de programación (URL .xml o .xml.gz).
   El servicio local la descarga y la cruza por nombre de canal (service/epg.js).

   - Lista de canales: debajo del nombre, el programa de ahora.
   - Debajo del video: "Ahora" con avance y "A continuación".
   - Reproductor en vivo: línea con el programa actual.
   - Guía completa: tecla G o botón "Guía" (lista de canales con lo que sigue).
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;

  var URL_KEY = "luatv.epg.url";
  var SHOW_KEY = "luatv.epg.rows";
  var data = {};            // nombre de canal -> [{t,s,e,d,c}]
  var lastNames = "", lastFetch = 0, loading = false, lastError = "";

  function epgUrl() { return String(K.get(URL_KEY, "") || "").trim(); }
  function showRows() { return K.get(SHOW_KEY, true) !== false; }
  function hhmm(ms) { var d = new Date(ms); return (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes(); }

  function channelNames() {
    var seen = {}, out = [];
    var nodes = document.querySelectorAll(".live-row .row-name, .pc-channel-name, .live-channel");
    for (var i = 0; i < nodes.length; i++) {
      var n = (nodes[i].firstChild && nodes[i].firstChild.nodeType === 3 ? nodes[i].firstChild.nodeValue : nodes[i].textContent || "").trim();
      if (n && !seen[n]) { seen[n] = 1; out.push(n); }
    }
    return out;
  }

  /** Programa actual y siguientes de un canal. */
  function progsFor(name) {
    var list = data[name] || [], now = Date.now();
    return list.filter(function (p) { return !p.e || p.e > now; });
  }

  function fetchGuide(force) {
    var url = epgUrl();
    if (!url || loading) return Promise.resolve();
    var names = channelNames();
    var sig = names.join("|");
    if (!force && sig === lastNames && Date.now() - lastFetch < 5 * 60 * 1000) return Promise.resolve();
    if (!names.length) return Promise.resolve();
    loading = true;
    return K.svc("epg", { url: url, names: names, limit: 8 }).then(function (j) {
      data = j.channels || {};
      lastNames = sig; lastFetch = Date.now(); lastError = "";
      render();
      if (guide && guide.classList.contains("is-open")) fillGuide();
      return j;
    }, function (err) {
      lastError = err && err.message || "error";
      lastFetch = Date.now(); lastNames = sig;
      throw err;
    }).finally(function () { loading = false; });
  }

  /* ---------------------------------------------------------------------
     Pintado
     --------------------------------------------------------------------- */
  function renderRows() {
    var rows = document.querySelectorAll(".live-row");
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], nameEl = r.querySelector(".row-name");
      if (!nameEl) continue;
      var name = (nameEl.firstChild && nameEl.firstChild.nodeType === 3 ? nameEl.firstChild.nodeValue : nameEl.textContent).trim();
      var p = showRows() ? progsFor(name)[0] : null;
      var line = r.querySelector(".lua-epg-now");
      if (!p) { if (line) line.remove(); if (r.classList.contains("lua-has-epg")) r.classList.remove("lua-has-epg"); continue; }
      if (!line) { line = el("div", "lua-epg-now"); r.appendChild(line); }
      line.style.left = nameEl.offsetLeft + "px";
      line.style.width = Math.max(120, nameEl.offsetWidth) + "px";
      var txt = p.t || "Sin título";
      if (line.textContent !== txt) line.textContent = txt;
      line.title = hhmm(p.s) + (p.e ? "–" + hhmm(p.e) : "") + "  " + txt;
      if (!r.classList.contains("lua-has-epg")) r.classList.add("lua-has-epg");
    }
  }

  function progressOf(p) {
    if (!p || !p.e) return 0;
    return Math.max(0, Math.min(1, (Date.now() - p.s) / (p.e - p.s)));
  }

  function currentName() {
    var c = document.querySelector(".live-channel");
    return c ? (c.firstChild && c.firstChild.nodeType === 3 ? c.firstChild.nodeValue : c.textContent).trim() : "";
  }

  function renderBar() {
    var main = document.querySelector(".live-main");
    var bar = document.querySelector(".lua-epg-bar");
    if (!main || !main.parentNode) { if (bar) bar.remove(); return; }
    var url = epgUrl();
    var list = progsFor(currentName());
    if (!bar) {
      bar = el("div", "lua-epg-bar");
      bar.innerHTML = '<div class="lua-epg-cols"></div>';
      var gb = K.button("Guía", "lua-epg-open", function () { openGuide(); });
      gb.setAttribute("aria-label", "Abrir la guía de programación (G)");
      gb.title = "Guía de programación (G)";
      bar.appendChild(gb);
      main.parentNode.insertBefore(bar, main.nextSibling);
    }
    bar.style.top = (main.offsetTop + main.offsetHeight + 18) + "px";
    bar.style.left = main.offsetLeft + "px";
    bar.style.width = main.offsetWidth + "px";
    var cols = bar.querySelector(".lua-epg-cols");
    var html = "";
    if (!url) html = '<div class="lua-epg-hint">Configura una guía en Ajustes → Guía de programación para ver qué dan en cada canal.</div>';
    else if (!list.length) html = '<div class="lua-epg-hint">' + (lastError ? "No se pudo leer la guía: " + esc(lastError) : loading || !lastFetch ? "Cargando la guía…" : "Sin programación para este canal en la guía.") + "</div>";
    else {
      var a = list[0], b = list[1];
      html = '<div class="lua-epg-col is-now"><div class="lua-epg-k">Ahora · ' + hhmm(a.s) + (a.e ? "–" + hhmm(a.e) : "") + "</div>" +
        '<div class="lua-epg-t">' + esc(a.t) + "</div>" +
        '<div class="lua-epg-prog"><i style="width:' + Math.round(progressOf(a) * 100) + '%"></i></div></div>';
      if (b) html += '<div class="lua-epg-col"><div class="lua-epg-k">A continuación · ' + hhmm(b.s) + "</div>" +
        '<div class="lua-epg-t">' + esc(b.t) + "</div></div>";
    }
    if (cols.innerHTML !== html) cols.innerHTML = html;
  }

  function renderPlayer() {
    var ib = document.getElementById("player-infobar");
    if (!ib) return;
    var line = ib.querySelector(".lua-epg-pl");
    var st = window.__xuper && window.__xuper.state;
    var list = st && st.playerMode === "live" ? progsFor(currentName()) : [];
    if (!list.length) { if (line) line.remove(); return; }
    if (!line) { line = el("div", "lua-epg-pl"); ib.appendChild(line); }
    var a = list[0], b = list[1];
    var html = '<b>Ahora</b> ' + esc(a.t) + ' <span>' + hhmm(a.s) + (a.e ? "–" + hhmm(a.e) : "") + "</span>" +
      (b ? ' <em>·</em> <b>Después</b> ' + esc(b.t) + ' <span>' + hhmm(b.s) + "</span>" : "");
    if (line.innerHTML !== html) line.innerHTML = html;
  }

  function esc(s) { return String(s || "").replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]; }); }

  function render() {
    try { renderRows(); renderBar(); renderPlayer(); } catch (e) { console.error("[LuaTV] guía", e); }
  }

  /* ---------------------------------------------------------------------
     Guía completa
     --------------------------------------------------------------------- */
  var guide = null, guidePrevFocus = null;
  function ensureGuide() {
    if (guide && guide.isConnected) return guide;
    guide = el("div", "lua-guide");
    guide.setAttribute("role", "dialog");
    guide.setAttribute("aria-label", "Guía de programación");
    guide.innerHTML = '<div class="lua-guide-head"><div class="lua-guide-title">Guía de programación</div>' +
      '<div class="lua-guide-clock"></div></div><div class="lua-guide-list"></div>';
    var close = K.button("Cerrar", "lua-guide-close", closeGuide);
    close.setAttribute("aria-label", "Cerrar la guía");
    guide.querySelector(".lua-guide-head").appendChild(close);
    (document.getElementById("app") || document.body).appendChild(guide);
    return guide;
  }
  function fillGuide() {
    var list = guide.querySelector(".lua-guide-list");
    var prev = list.querySelector(".lua-guide-row.is-focused");
    var prevIdx = prev ? Array.prototype.indexOf.call(list.children, prev) : -1;
    guide.querySelector(".lua-guide-clock").textContent = hhmm(Date.now());
    var rows = document.querySelectorAll(".live-row");
    var frag = document.createDocumentFragment(), any = false;
    for (var i = 0; i < rows.length; i++) {
      var nameEl = rows[i].querySelector(".row-name");
      if (!nameEl) continue;
      var name = (nameEl.firstChild && nameEl.firstChild.nodeType === 3 ? nameEl.firstChild.nodeValue : nameEl.textContent).trim();
      var progs = progsFor(name).slice(0, 4);
      var r = el("div", "lua-guide-row focusable");
      r.setAttribute("role", "button");
      var ch = el("div", "lua-guide-ch");
      var icon = rows[i].querySelector(".row-icon");
      var logo = el("div", "lua-guide-logo");
      if (icon) logo.style.backgroundImage = icon.style.backgroundImage;
      ch.appendChild(logo);
      ch.appendChild(el("div", "lua-guide-name", name));
      r.appendChild(ch);
      var cells = el("div", "lua-guide-cells");
      if (!progs.length) cells.appendChild(el("div", "lua-guide-cell is-empty", "Sin programación"));
      progs.forEach(function (p, k) {
        var c = el("div", "lua-guide-cell" + (k === 0 ? " is-now" : ""));
        c.appendChild(el("div", "lua-guide-time", hhmm(p.s) + (p.e ? "–" + hhmm(p.e) : "")));
        c.appendChild(el("div", "lua-guide-prog", p.t || "Sin título"));
        if (k === 0 && p.e) { var bar = el("div", "lua-epg-prog"); var f = el("i"); f.style.width = Math.round(progressOf(p) * 100) + "%"; bar.appendChild(f); c.appendChild(bar); }
        if (p.d) c.title = p.d;
        cells.appendChild(c);
        any = true;
      });
      r.appendChild(cells);
      r.setAttribute("aria-label", name + (progs[0] ? ", ahora: " + progs[0].t : ""));
      (function (row) {
        var go = function () { closeGuide(); if (row._activate) row._activate(); else row.click(); };
        r._activate = go;
        r.addEventListener("click", function (ev) { ev.stopPropagation(); go(); });
      })(rows[i]);
      frag.appendChild(r);
    }
    list.innerHTML = "";
    if (!epgUrl()) list.appendChild(el("div", "lua-guide-empty", "No hay una guía configurada. Agregala en Ajustes → Guía de programación."));
    else if (!any && lastError) list.appendChild(el("div", "lua-guide-empty", "No se pudo leer la guía: " + lastError));
    list.appendChild(frag);
    if (prevIdx >= 0 && list.children[prevIdx]) focusEl(list.children[prevIdx]);
  }
  function openGuide() {
    ensureGuide();
    guidePrevFocus = document.querySelector(".is-focused");
    fillGuide();
    guide.classList.add("is-open");
    document.body.classList.add("lua-guide-open");
    var first = guide.querySelector(".lua-guide-row") || guide.querySelector(".lua-guide-close");
    focusEl(first);
    fetchGuide(false).catch(function () {});
  }
  function closeGuide() {
    if (!guide) return;
    guide.classList.remove("is-open");
    document.body.classList.remove("lua-guide-open");
    if (guidePrevFocus && guidePrevFocus.isConnected) focusEl(guidePrevFocus);
  }
  function focusEl(n) {
    if (!n) return;
    var cur = document.querySelectorAll(".is-focused");
    for (var i = 0; i < cur.length; i++) cur[i].classList.remove("is-focused");
    n.classList.add("is-focused");
    try { n.scrollIntoView({ block: "nearest" }); } catch (_) {}
  }
  // Teclado dentro de la guía (antes que app.js)
  window.addEventListener("keydown", function (ev) {
    if (ev.__lua && !guide) return;
    var open = guide && guide.classList.contains("is-open");
    if (!open) {
      var k = String(ev.key || "").toLowerCase();
      if (k === "g" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !K.isTyping(ev.target) && livePageActive()) {
        ev.preventDefault(); ev.stopImmediatePropagation(); openGuide();
      }
      return;
    }
    var items = Array.prototype.slice.call(guide.querySelectorAll(".lua-guide-row, .lua-guide-close"));
    var cur = guide.querySelector(".is-focused");
    var i = items.indexOf(cur);
    if (ev.key === "Escape" || ev.key === "Backspace" || String(ev.key).toLowerCase() === "g") { closeGuide(); }
    else if (ev.key === "ArrowDown") focusEl(items[Math.min(items.length - 1, i + 1)] || items[0]);
    else if (ev.key === "ArrowUp") focusEl(items[Math.max(0, i - 1)] || items[0]);
    else if (ev.key === "Enter" || ev.key === " ") { if (cur && cur._activate) cur._activate(); }
    else if (ev.key === "PageDown") focusEl(items[Math.min(items.length - 1, i + 8)]);
    else if (ev.key === "PageUp") focusEl(items[Math.max(0, i - 8)]);
    else return;
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  document.addEventListener("mouseover", function (ev) {
    if (!guide || !guide.classList.contains("is-open")) return;
    var r = ev.target.closest && ev.target.closest(".lua-guide-row, .lua-guide-close");
    if (r && guide.contains(r)) focusEl(r);
  }, true);

  function livePageActive() {
    var home = document.getElementById("screen-home");
    var page = document.querySelector("#home-pages > .home-page.is-current");
    return !!(home && home.classList.contains("is-active") && page && page.querySelector(".live-list")) ||
      (K.playerActive() && window.__xuper && window.__xuper.state.playerMode === "live");
  }

  /* ---------------------------------------------------------------------
     Panel de Ajustes
     --------------------------------------------------------------------- */
  K.panel("guide",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 4v16M13 13h5M13 16h3"/></svg>',
    function () {
      var panel = K.basePanel("Guía de programación",
        "Muestra qué se está emitiendo y qué sigue en cada canal. Usa una guía en formato XMLTV (.xml o .xml.gz) " +
        "como las que acompañan a muchas listas M3U (atributo url-tvg).");
      var c = K.card("Dirección de la guía (XMLTV)");
      var row = el("div", "lua-row");
      var st = K.status();
      var inp = K.input("https://ejemplo.com/guia.xml.gz", epgUrl(), { onEnter: function () { save(); } });
      inp.classList.add("lua-input-wide");
      function save() {
        var v = (inp.value || "").trim();
        if (v && !/^https?:\/\//i.test(v)) { st.set("La dirección tiene que empezar con http:// o https://", "error"); return; }
        K.set(URL_KEY, v || null);
        data = {}; lastNames = ""; lastError = "";
        if (!v) { st.set("Guía quitada.", ""); render(); return; }
        st.set("Descargando y leyendo la guía… (las guías grandes pueden tardar un minuto)", "");
        lastNames = "";
        var names = channelNames();
        K.svc("epg", { url: v, names: names, limit: 8 }).then(function (j) {
          data = j.channels || {}; lastFetch = Date.now(); lastNames = names.join("|");
          st.set("Guía cargada: " + (j.total || 0) + " programas. Coinciden " + j.matched + " de " + names.length + " canales cargados.", j.matched ? "ok" : "");
          render();
        }, function (err) { lastError = err.message; st.set("No se pudo leer la guía: " + err.message, "error"); });
      }
      row.appendChild(inp);
      row.appendChild(K.button("Guardar y probar", "lua-btn-primary", save));
      row.appendChild(K.button("Quitar", "", function () { inp.value = ""; save(); }));
      c.appendChild(row);
      c.appendChild(st);
      c.appendChild(el("p", "lua-help", "Los canales se cruzan por nombre (sin “HD”, “FHD”, etc.). La guía se vuelve a descargar cada 3 horas y se guarda en esta PC."));
      panel.appendChild(c);
      var c2 = K.card("Opciones");
      c2.appendChild(K.toggle("Programa actual en la lista de canales", "Debajo del nombre de cada canal", showRows, function (v) { K.set(SHOW_KEY, v); render(); }));
      c2.appendChild(el("p", "lua-help", "Atajo: tecla G en la TV en vivo abre la guía completa."));
      panel.appendChild(c2);
      K.onShow(panel, function () {
        inp.value = epgUrl();
        st.set(epgUrl() ? (lastError ? "Último intento: " + lastError : "Guía configurada.") : "Sin guía configurada.", epgUrl() && !lastError ? "ok" : lastError ? "error" : "");
      });
      return panel;
    });

  /* ---------------------------------------------------------------------
     Ciclo
     --------------------------------------------------------------------- */
  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(function () { pending = false; render(); if (epgUrl()) fetchGuide(false).catch(function () {}); }, 400);
  }
  var app = document.getElementById("app") || document.body;
  new MutationObserver(function (recs) {
    for (var i = 0; i < recs.length; i++) {
      var t = recs[i].target;
      if (t.closest && t.closest(".lua-epg-bar, .lua-guide, .lua-epg-now, .lua-epg-pl")) continue;
      schedule(); return;
    }
  }).observe(app, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  setInterval(function () { render(); if (epgUrl()) fetchGuide(false).catch(function () {}); }, 30000);
  setTimeout(schedule, 2000);

  window.LuaGuide = { open: openGuide, close: closeGuide, refresh: function () { return fetchGuide(true); }, data: function () { return data; } };
})();
