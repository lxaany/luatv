/* =========================================================================
   LuaTV — progreso de reproducción y episodios
   - Guarda cuánto viste de cada título (luatv.progress.v1).
   - Barra de avance en los pósters y "Reanudar desde" en el detalle.
   - Aviso de siguiente episodio con cuenta regresiva y botón "Saltar intro".
   Opera sobre el DOM de app.js; no cambia su lógica.
   ========================================================================= */
(function () {
  "use strict";
  var KEY = "luatv.progress.v1";
  var MAX_ENTRIES = 400;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function isActive(id) { var el = document.getElementById(id); return !!(el && el.classList.contains("is-active")); }
  function state() { return (window.__xuper && window.__xuper.state) || null; }
  function read(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function clock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
  }
  function parseDuration(d) {
    if (!d) return 0;
    if (typeof d === "number") return d > 600 ? d : d * 60;
    var m = String(d).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (m) return m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
    var h = /(\d+)\s*h/i.exec(d), mi = /(\d+)\s*min/i.exec(d);
    if (h || mi) return (h ? +h[1] * 3600 : 0) + (mi ? +mi[1] * 60 : 0);
    var n = parseFloat(d);
    return n > 0 ? (n > 600 ? n : n * 60) : 0;
  }
  function playerActive() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  /** Posición y duración reales (app.js lee el índice del stream); la barra puede estar desactualizada. */
  function curPos() { var x = window.__xuper; if (x && x.position) { var p = x.position(); if (p >= 0) return p; } var pp = window.__pcPlayer; return pp && pp.current ? pp.current() : 0; }
  function curDur() { var x = window.__xuper; var d = x && x.duration ? x.duration() : 0; if (d > 60) return d; var pp = window.__pcPlayer; return pp && pp.duration ? pp.duration() : 0; }
  /** El video del capítulo actual se está reproduciendo de verdad (no cargando con la posición del anterior). */
  function videoPlaying() { var v = document.getElementById("player-video"); return !!(v && v.readyState >= 2 && !v.paused && !v.ended); }
  function isSeries(item) {
    // Misma regla que app.js: una película con un solo "episodio" no es serie
    if (!item) return false;
    var many = (item.episodes && item.episodes.length > 1) || (item.seasons && item.seasons.length > 1);
    if (item.type === "movie") return !!many;
    return !!(item.series || item.type === "series" || item.type === "teleplay" || item.type === "tv" || many || (item.seasons && item.seasons.length));
  }

  /* ---------------------------------------------------------------------
     1. Almacén de progreso
     --------------------------------------------------------------------- */
  var store = read(KEY, {});
  function entryFor(itemId) { return itemId ? store[String(itemId)] || null : null; }
  function saveEntry(item, ep, pos, total) {
    if (!item || !item.id || !(total > 60)) return;
    var id = String(item.id);
    store[id] = {
      pos: Math.floor(pos), total: Math.floor(total), at: Date.now(),
      title: item.title || "", episodeId: ep && ep.id ? String(ep.id) : "",
      episodeNumber: ep ? (ep.number || ep.seriesNumber || "") : ""
    };
    var keys = Object.keys(store);
    if (keys.length > MAX_ENTRIES) {
      keys.sort(function (a, b) { return store[a].at - store[b].at; });
      for (var i = 0; i < keys.length - MAX_ENTRIES; i++) delete store[keys[i]];
    }
    write(KEY, store);
  }
  /** Historial de app.js (posición desde la que va a reanudar). */
  var histMap = null, histAt = 0;
  function historyFor(itemId) {
    if (!histMap || Date.now() - histAt > 2000) {
      histMap = {}; histAt = Date.now();
      var h = read("xuper_local_profile_v1", {}).history || [];
      for (var i = h.length - 1; i >= 0; i--) if (h[i] && h[i].id) histMap[String(h[i].id)] = h[i];
    }
    return histMap[String(itemId)] || null;
  }
  /** Fracción vista (0..1) o -1 si no hay datos útiles. */
  function progressOf(item) {
    if (!item || !item.id) return -1;
    var e = entryFor(item.id);
    var h = historyFor(item.id);
    var pos = h && h.position > 0 ? h.position : (e ? e.pos : 0);
    var total = (e && e.total) || parseDuration(item.duration);
    if (!(pos > 0) || !(total > 60)) return -1;
    return Math.max(0, Math.min(1, pos / total));
  }

  setInterval(function () {
    if (!playerActive()) return;
    var st = state(), pp = window.__pcPlayer;
    if (!st || !st.playerItem || !pp || !pp.isVod || !pp.isVod()) return;
    var pos = curPos(), total = curDur();
    if (pos > 5 && total > 60 && videoPlaying()) saveEntry(st.playerItem, st.playerEpisode, pos, total);
  }, 5000);

  /* ---------------------------------------------------------------------
     2. Barras de avance en pósters y "Reanudar desde" en el detalle
     --------------------------------------------------------------------- */
  var vodById = null;
  function vodItem(id) {
    var list = (window.__xuper && window.__xuper.vod) || [];
    if (!vodById || vodById._n !== list.length) {
      vodById = { _n: list.length };
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id) vodById[String(list[i].id)] = list[i];
    }
    return vodById[String(id)] || null;
  }
  /** Tarjetas de "Continuar viendo" de app.js: su barra usaba una duración equivocada. */
  function fixHistoryCards() {
    var cards = $all(".history-rail-card");
    if (!cards.length) return;
    var hist = read("xuper_local_profile_v1", {}).history || [];
    var byTitle = {};
    for (var i = hist.length - 1; i >= 0; i--) if (hist[i] && hist[i].title) byTitle[hist[i].title] = hist[i];
    for (var c = 0; c < cards.length; c++) {
      var card = cards[c], t = card.querySelector(".p-title"), fill = card.querySelector(".history-rail-fill");
      var h = t && byTitle[t.textContent.trim()];
      if (!h || !fill) continue;
      var e = entryFor(h.id), it = vodItem(h.id);
      var total = (e && e.total) || parseDuration(it && it.duration);
      var f = total > 60 ? Math.max(0.02, Math.min(1, h.position / total)) : 0;
      var w = (f * 100).toFixed(1) + "%";
      if (fill.style.width !== w) fill.style.width = w;
      var badge = card.querySelector(".history-rail-badge");
      if (badge && total > 60) {
        var txt = "Quedan " + Math.max(1, Math.round((total - h.position) / 60)) + " min";
        if (badge.textContent !== txt) badge.textContent = txt;
      }
    }
  }
  function decoratePosters() {
    fixHistoryCards();
    var posters = $all(".poster:not(.history-rail-card)");
    for (var i = 0; i < posters.length; i++) {
      var p = posters[i], item = p._item;
      if (!item) continue;
      var f = progressOf(item);
      var bar = p.querySelector(".lua-progress");
      if (f > 0.02 && f < 0.97) {
        if (!bar) { bar = document.createElement("div"); bar.className = "lua-progress"; bar.innerHTML = "<i></i>"; p.appendChild(bar); }
        var w = (f * 100).toFixed(1) + "%";
        if (bar.firstChild.style.width !== w) bar.firstChild.style.width = w;
        bar.title = "Visto " + Math.round(f * 100) + "%";
      } else if (bar) bar.remove();
    }
  }

  var lastResumeKey = "";
  /** Nodo de texto del botón (sin tocar el ícono). */
  function labelNode(btn) {
    var kids = btn.childNodes;
    for (var i = kids.length - 1; i >= 0; i--) {
      var k = kids[i];
      if (k.nodeType === 3 && k.textContent.trim()) return k;
      if (k.nodeType === 1 && !k.querySelector("svg") && k.tagName !== "svg" && k.textContent.trim()) return k;
    }
    return btn;
  }
  function syncDetailResume() {
    var scr = document.getElementById("screen-detail");
    if (!scr || !scr.classList.contains("is-active")) { lastResumeKey = ""; return; }
    var st = state(), item = st && st.detail;
    var btn = $("#detail-buttons .detail-btn", scr);
    if (!item || !btn) return;
    var h = historyFor(item.id), e = entryFor(item.id);
    var pos = h && h.position > 0 ? h.position : 0;
    var total = (e && e.total) || parseDuration(item.duration);
    var key = item.id + "|" + pos + "|" + total;
    var box = $(".lua-resume", scr);
    if (key === lastResumeKey && (box || !(pos > 30))) return;
    lastResumeKey = key;
    var label = labelNode(btn);
    if (!btn.dataset.luaLabel) btn.dataset.luaLabel = label.textContent;
    var watched = pos > 30 && (!total || pos < total * 0.95);
    if (!watched) {
      if (box) box.remove();
      if (label.textContent !== btn.dataset.luaLabel) label.textContent = btn.dataset.luaLabel;
      return;
    }
    var ep = isSeries(item) && h && h.episodeNumber ? "Cap. " + h.episodeNumber + " · " : "";
    label.textContent = "Reanudar";
    if (!box) {
      box = document.createElement("div");
      box.className = "lua-resume";
      box.innerHTML = '<div class="lua-resume-bar"><i></i></div><span class="lua-resume-text"></span>';
      $("#detail-buttons", scr).appendChild(box);
    }
    var f = total ? Math.min(1, pos / total) : 0;
    box.querySelector("i").style.width = (f * 100).toFixed(1) + "%";
    box.querySelector(".lua-resume-text").textContent = ep + (total ? "Quedan " + Math.max(1, Math.round((total - pos) / 60)) + " min" : "Desde " + clock(pos));
    box.title = "Reanudar desde " + clock(pos);
  }

  /* ---------------------------------------------------------------------
     3. Siguiente episodio (cuenta regresiva) y "Saltar intro"
     --------------------------------------------------------------------- */
  var CFG_KEY = "luatv.watch.cfg";
  var cfg = Object.assign({ autoNext: true, countdown: 5, introSec: 85, skipIntro: true }, read(CFG_KEY, {}));
  function setCfg(k, v) { cfg[k] = v; write(CFG_KEY, cfg); }

  function sameEp(a, b) { return a && b && String(a.id) === String(b.id); }
  function nextEpisode() {
    var st = state(), item = st && st.playerItem, cur = st && st.playerEpisode;
    if (!item || !cur || !window.__xuper.seasonEpisodes) return null;
    var list = window.__xuper.seasonEpisodes(item) || [];
    for (var i = 0; i < list.length; i++) {
      if (sameEp(list[i], cur)) {
        for (var k = i + 1; k < list.length; k++) if (!sameEp(list[k], cur)) return list[k];
        return null;
      }
    }
    return null;
  }

  var seenBeforeEnd = "", overlay = null, introBtn = null, countdownTimer = null, countdownLeft = 0, dismissedFor = "";
  function playerRoot() { return document.getElementById("screen-player"); }
  function ensureOverlay() {
    var root = playerRoot();
    if (!root) return null;
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.createElement("div");
    overlay.className = "lua-next";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-live", "polite");
    overlay.innerHTML =
      '<div class="lua-next-kicker">Siguiente episodio</div>' +
      '<div class="lua-next-title"></div>' +
      '<div class="lua-next-actions">' +
      '<button type="button" class="lua-next-play focusable"><span class="lua-next-ring"></span><span class="lua-next-label">Ver ahora</span></button>' +
      '<button type="button" class="lua-next-cancel focusable">Cancelar</button></div>';
    overlay.querySelector(".lua-next-play").addEventListener("click", function (ev) { ev.stopPropagation(); goNext(); });
    overlay.querySelector(".lua-next-cancel").addEventListener("click", function (ev) { ev.stopPropagation(); cancelNext(); });
    overlay.querySelector(".lua-next-play")._activate = goNext;
    overlay.querySelector(".lua-next-cancel")._activate = cancelNext;
    root.appendChild(overlay);
    return overlay;
  }
  function epKey() { var st = state(); return st && st.playerEpisode ? String(st.playerEpisode.id) : ""; }
  function showNext(ep) {
    var o = ensureOverlay();
    if (!o || o.classList.contains("is-shown")) return;
    var n = ep.number || ep.seriesNumber || "";
    o.querySelector(".lua-next-title").textContent = (n ? "Capítulo " + n : "") + (ep.title && ep.title !== String(n) ? (n ? " · " : "") + ep.title : "");
    o.classList.add("is-shown");
    o._ep = ep;
    countdownLeft = Math.max(1, cfg.countdown | 0);
    tick();
    countdownTimer = setInterval(tick, 1000);
  }
  function tick() {
    if (!overlay) return;
    overlay.querySelector(".lua-next-label").textContent = cfg.autoNext ? "Ver ahora (" + countdownLeft + ")" : "Ver ahora";
    overlay.style.setProperty("--lua-next-p", String(1 - countdownLeft / Math.max(1, cfg.countdown)));
    if (!cfg.autoNext) return;
    if (countdownLeft <= 0) { goNext(); return; }
    countdownLeft--;
  }
  function hideNext() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    if (overlay) overlay.classList.remove("is-shown");
  }
  function cancelNext() { dismissedFor = epKey(); hideNext(); }
  function goNext() {
    var ep = overlay && overlay._ep;
    var st = state();
    hideNext();
    dismissedFor = epKey();
    if (ep && st && st.playerItem && window.__xuper.playEpisode) { markAdvance(); window.__xuper.playEpisode(st.playerItem, ep); }
  }

  function ensureIntro() {
    var root = playerRoot();
    if (!root) return null;
    if (introBtn && introBtn.isConnected) return introBtn;
    introBtn = document.createElement("button");
    introBtn.type = "button";
    introBtn.className = "lua-skip-intro focusable";
    introBtn.textContent = "Saltar intro";
    var skip = function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      var pp = window.__pcPlayer;
      if (pp && pp.seekTo) pp.seekTo(curPos() + (cfg.introSec || 85));
      introBtn.classList.remove("is-shown");
      introBtn._skippedFor = epKey();
    };
    introBtn.addEventListener("click", skip);
    introBtn._activate = skip;
    root.appendChild(introBtn);
    return introBtn;
  }

  setInterval(function () {
    if (!playerActive()) { hideNext(); if (introBtn) introBtn.classList.remove("is-shown"); return; }
    var st = state(), pp = window.__pcPlayer;
    if (!st || !pp || !pp.isVod || !pp.isVod() || !isSeries(st.playerItem) || !st.playerEpisode) {
      hideNext(); if (introBtn) introBtn.classList.remove("is-shown"); return;
    }
    var pos = curPos(), total = curDur();
    // Saltar intro: los primeros minutos de cada capítulo
    var ib = ensureIntro();
    if (ib) {
      var showIntro = cfg.skipIntro && videoPlaying() && pos >= 3 && pos < 240 && ib._skippedFor !== epKey();
      ib.classList.toggle("is-shown", !!showIntro);
    }
    // Siguiente episodio: últimos 25 s (o 3 % en capítulos largos)
    if (total > 120) {
      var left = total - pos, lead = Math.max(25, Math.min(90, total * 0.03));
      var key = epKey();
      if (dismissedFor && dismissedFor !== key) dismissedFor = "";
      // Solo si este capítulo se vio reproducir antes del tramo final: al cambiar de capítulo
      // la posición del anterior queda unos segundos y dispararía otro salto en cadena.
      if (videoPlaying() && left > lead + 5) seenBeforeEnd = key;
      if (left > 0 && left <= lead && dismissedFor !== key && seenBeforeEnd === key && videoPlaying()) {
        var nx = nextEpisode();
        if (nx) showNext(nx);
      } else if (left > lead && overlay && overlay.classList.contains("is-shown")) hideNext();
    }
  }, 1000);

  /* ---------------------------------------------------------------------
     Observador
     --------------------------------------------------------------------- */
  var pending = false;
  function refresh() { pending = false; decoratePosters(); syncDetailResume(); }
  function schedule() { if (pending) return; pending = true; setTimeout(refresh, 250); }
  var app = document.getElementById("app") || document.body;
  new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) {
      var t = list[i].target;
      if (t && t.classList && (t.classList.contains("lua-progress") || t.classList.contains("lua-resume"))) continue;
      schedule(); return;
    }
  }).observe(app, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  setTimeout(refresh, 1500);

  /* ---------------------------------------------------------------------
     Avance de capítulos seguro
     Si un capítulo "termina" a los pocos segundos (señal que no arrancó o se cortó
     enseguida), app.js pasaba al siguiente, que podía fallar igual: la serie
     avanzaba sola capítulo tras capítulo. Un fin antes de los 15 s, o dentro de los
     20 s del último avance, no pasa de capítulo: se reintenta una vez el actual.
     (Los cortes a mitad de capítulo los atiende relayCutGuard en desktop-controls.js.)
     --------------------------------------------------------------------- */
  var lastAdvanceAt = 0, retriedFor = "";
  function playerStatus(text) {
    var s = document.getElementById("player-status");
    if (!s) return;
    s.textContent = text;
    s.classList.add("is-active");
    setTimeout(function () { if (s.textContent === text) s.classList.remove("is-active"); }, 4000);
  }
  document.addEventListener("ended", function (ev) {
    var v = ev.target;
    if (!v || v.id !== "player-video" || !playerActive()) return;
    var st = state();
    if (!st || st.playerMode !== "vod" || !st.playerEpisode) return;
    var pos = curPos(), now = Date.now(), key = epKey();
    if (pos >= 15 && now - lastAdvanceAt >= 20000) { lastAdvanceAt = now; return; }   // fin normal
    ev.stopImmediatePropagation();
    var x = window.__xuper;
    if (retriedFor !== key && x && x.relayResume && x.relayResume()) { retriedFor = key; return; }
    playerStatus("El capítulo se cortó al empezar. Prueba de nuevo o elige otro capítulo.");
  }, true);
  // El avance propio (cuenta regresiva, tecla N) también cuenta como avance.
  function markAdvance() { lastAdvanceAt = Date.now(); }

  /* ---------------------------------------------------------------------
     Duración real de películas y capítulos sin duración en el catálogo
     app.js estima 45 min / 1 h 45 si el portal no la manda (la barra quedaba mal).
     El relay la pregunta al proxy (PTS del archivo): /dur/<id>.
     --------------------------------------------------------------------- */
  var durFor = "";
  function catalogHasDuration(st) {
    return !!((st.playerEpisode && parseDuration(st.playerEpisode.duration) > 60) ||
      (st.playerItem && parseDuration(st.playerItem.duration) > 60) || window.__xuperStreamDuration > 60);
  }
  function askDuration(url, tries) {
    var m = /^(http:\/\/127\.0\.0\.1:\d+)\/[st]\/([0-9a-f]+)\./.exec(url);
    if (!m) return;
    fetch(m[1] + "/dur/" + m[2]).then(function (r) { return r.json(); }).then(function (j) {
      var v = document.getElementById("player-video");
      if (!v || String(v.__xtRawSrc || "").indexOf(m[2]) < 0) return;
      if (j && j.duration > 60) window.__xuperStreamDuration = j.duration;
      else if (tries > 0) setTimeout(function () { askDuration(url, tries - 1); }, 2500);
    }).catch(function () { if (tries > 0) setTimeout(function () { askDuration(url, tries - 1); }, 2500); });
  }
  document.addEventListener("loadedmetadata", function (ev) {
    var v = ev.target;
    if (!v || v.id !== "player-video") return;
    var st = state(), raw = String(v.__xtRawSrc || "");
    if (!st || st.playerMode !== "vod" || !/:\d+\/[st]\/[0-9a-f]+\./.test(raw)) return;
    var id = raw.split("?")[0];
    if (durFor === id || catalogHasDuration(st)) return;
    durFor = id;
    askDuration(raw, 3);
  }, true);

  window.LuaWatch = {
    progressOf: progressOf, entryFor: entryFor, historyFor: historyFor,
    config: function () { return Object.assign({}, cfg); }, setConfig: setCfg,
    clock: clock, parseDuration: parseDuration, nextEpisode: nextEpisode,
    // Atajos (luatv-keys.js): devuelven false si no corresponde
    playNext: function () {
      var st = state(), nx = nextEpisode();
      if (!playerActive() || !nx || !st || !st.playerItem || !window.__xuper.playEpisode) return false;
      hideNext(); dismissedFor = epKey(); markAdvance();
      window.__xuper.playEpisode(st.playerItem, nx);
      return true;
    },
    skipIntro: function () {
      var st = state(), pp = window.__pcPlayer;
      if (!playerActive() || !st || !isSeries(st.playerItem) || !pp || !pp.seekTo) return false;
      pp.seekTo(curPos() + (cfg.introSec || 85));
      if (introBtn) { introBtn.classList.remove("is-shown"); introBtn._skippedFor = epKey(); }
      return true;
    }
  };
})();
