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
  var MAP_PREFIX = "luatv.tmdb.v2:"; // v2: nueva elección del resultado (v1 tomaba el primero con el mismo título)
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

  // Palabras con peso de una sinopsis (para comparar la del catálogo con la de TMDB)
  var STOP = { antes: 1, desde: 1, donde: 1, entre: 1, hasta: 1, sobre: 1, tiene: 1, todos: 1, todas: 1, cuando: 1, mientras: 1, porque: 1, luego: 1, otros: 1, otras: 1, nuevo: 1, nueva: 1, despues: 1, durante: 1, contra: 1, puede: 1, ellos: 1, ellas: 1, quien: 1, cuyo: 1, mismo: 1, misma: 1, tambien: 1, aunque: 1, hacia: 1 };
  function words(t) {
    var out = {};
    norm(t).split(" ").forEach(function (w) { if (w.length >= 5 && !STOP[w]) out[w.replace(/(es|s)$/, "")] = 1; });
    return out;
  }
  function isAnimated(item) {
    var g = [].concat(item.genres || [], item.kind || "", item.type || "", item.category || "").join(" ");
    return /anima|anime|infantil|kids|cartoon/i.test(g);
  }
  /**
   * Elige el resultado de TMDB que mejor corresponde al título del catálogo. Hay muchos títulos repetidos
   * ("Flow" tiene varias películas): además del nombre se miran el año, si es animada, la sinopsis y la
   * popularidad (la más conocida suele ser la del catálogo).
   */
  function pick(results, title, item) {
    var want = norm(title);
    var withImg = (results || []).filter(function (r) { return r && (r.poster_path || r.backdrop_path) && r.media_type !== "person"; });
    if (!withImg.length) return null;
    item = item || {};
    var year = Number(yearOf(item)) || 0;
    var anim = isAnimated(item);
    var syn = words(item.synopsis || item.description || "");
    var nsyn = Object.keys(syn).length;
    var best = null, bestScore = -1e9;
    withImg.forEach(function (r, idx) {
      var raw = [r.title, r.name, r.original_title, r.original_name].filter(Boolean);
      var names = raw.map(norm);
      var sc = 0;
      if (names.indexOf(want) >= 0) sc += 50;
      // mismo título con subtítulo ("Flow, un mundo que salvar"): casi tan bueno como exacto
      else if (raw.some(function (n) { var k = norm(n); return k.indexOf(want + " ") === 0 && /^[^,:(\-–—]*[,:(\-–—]/.test(n) && norm(n.split(/[,:(\-–—]/)[0]) === want; })) sc += 45;
      else if (names.some(function (n) { return n.indexOf(want) === 0 || want.indexOf(n) === 0; })) sc += 15;
      var ry = Number(String(r.release_date || r.first_air_date || "").slice(0, 4)) || 0;
      if (year && ry) sc += ry === year ? 40 : Math.abs(ry - year) === 1 ? 25 : -25;
      var rAnim = (r.genre_ids || []).indexOf(16) >= 0;
      if (anim && rAnim) sc += 30;
      else if (anim && !rAnim) sc -= 15;
      if (nsyn && r.overview) {
        var rw = words(r.overview), shared = 0;
        for (var w in syn) if (rw[w]) shared++;
        sc += Math.min(36, shared * 6);
      }
      sc += Math.min(40, Math.log(1 + (r.vote_count || 0)) * 5); // popularidad
      if (r.backdrop_path) sc += 3;
      sc += Math.max(0, 6 - idx * 1.5); // el orden de relevancia de TMDB
      if (sc > bestScore) { bestScore = sc; best = r; }
    });
    return best;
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
      // Las entradas viejas no tenían el id de TMDB (hace falta para sinopsis y puntajes): se vuelven a buscar
      if (saved && ((saved.p || saved.b) && saved.i || (!saved.p && !saved.b && Date.now() - saved.t < MISS_TTL))) {
        return (memo[id] = Promise.resolve(saved.p || saved.b ? { poster: saved.p, backdrop: saved.b, id: saved.i, media: saved.m } : null));
      }
    } catch (_) {}
    var p = limited(function () {
      var params = { query: title, language: "es-ES", include_adult: "false" };
      if (kind === "movie" && year) params.year = year;
      if (kind === "tv" && year) params.first_air_date_year = year;
      var path = kind === "movie" ? "/search/movie" : kind === "tv" ? "/search/tv" : "/search/multi";
      return request(path, params).then(function (data) {
        var r = pick(data && data.results, title, item);
        if (!r && year) {
          delete params.year; delete params.first_air_date_year;
          return request(path, params).then(function (d2) { return pick(d2 && d2.results, title, item); });
        }
        return r;
      });
    }).then(function (r) {
      var media = r ? (kind === "multi" ? (r.media_type === "tv" ? "tv" : "movie") : kind) : "";
      var out = r ? { poster: r.poster_path || "", backdrop: r.backdrop_path || "", id: r.id, media: media } : null;
      try { localStorage.setItem(MAP_PREFIX + id, JSON.stringify({ p: out && out.poster, b: out && out.backdrop, i: out && out.id, m: media, t: Date.now() })); } catch (_) {}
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

  /* ---------------------------------------------------------------------
     Sinopsis, puntajes y tráileres (TMDB en español + IMDb vía OMDb)
     --------------------------------------------------------------------- */
  var DET_PREFIX = "luatv.tmdbd.v1:";
  var OMDB_PREFIX = "luatv.omdb.v1:";
  var OMDB_LS = "luatv.omdbKey";
  var DET_TTL = 7 * 24 * 3600 * 1000;
  var detMemo = {};
  function getOmdbKey() { try { return (localStorage.getItem(OMDB_LS) || "").trim(); } catch (_) { return ""; } }
  function setOmdbKey(k) { try { if (k) localStorage.setItem(OMDB_LS, k); else localStorage.removeItem(OMDB_LS); } catch (_) {} }
  function readCache(key) {
    try { var v = JSON.parse(localStorage.getItem(key) || "null"); return v && Date.now() - v.t < DET_TTL ? v : null; } catch (_) { return null; }
  }
  function writeCache(key, v) { v.t = Date.now(); try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {} }

  function pickTrailers(videos) {
    var list = (videos && videos.results || []).filter(function (v) { return v && v.site === "YouTube" && v.key && /Trailer|Teaser/i.test(v.type); });
    list.sort(function (a, b) {
      var sa = (a.iso_639_1 === "es" ? 0 : 2) + (a.type === "Trailer" ? 0 : 1) + (a.official ? 0 : 0.5);
      var sb = (b.iso_639_1 === "es" ? 0 : 2) + (b.type === "Trailer" ? 0 : 1) + (b.official ? 0 : 0.5);
      return sa - sb;
    });
    return list.slice(0, 3).map(function (v) { return v.key; });
  }

  /** { overview, vote, votes, imdb, trailers[], genres[], runtime, tagline } o null. */
  function detailsFor(item) {
    if (!enabled()) return Promise.resolve(null);
    return lookup(item).then(function (r) {
      if (!r || !r.id) return null;
      var media = r.media === "tv" ? "tv" : "movie";
      var ck = DET_PREFIX + media + r.id;
      if (detMemo[ck]) return detMemo[ck];
      var saved = readCache(ck);
      if (saved) return (detMemo[ck] = Promise.resolve(saved));
      var p = limited(function () {
        return request("/" + media + "/" + r.id, {
          language: "es-MX", append_to_response: "videos,external_ids", include_video_language: "es,en,null"
        }).then(function (d) {
          var out = {
            overview: d.overview || "", vote: Number(d.vote_average) || 0, votes: Number(d.vote_count) || 0,
            imdb: d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || "",
            trailers: pickTrailers(d.videos),
            genres: (d.genres || []).map(function (g) { return g.name; }),
            runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || 0,
            tagline: d.tagline || ""
          };
          if (out.overview) return out;
          // Sin sinopsis en español latino: probar español de España
          return request("/" + media + "/" + r.id, { language: "es-ES" }).then(function (d2) {
            out.overview = d2.overview || "";
            return out;
          }, function () { return out; });
        });
      }).then(function (out) { writeCache(ck, out); return out; }, function (err) { delete detMemo[ck]; throw err; });
      detMemo[ck] = p;
      return p;
    }).catch(function () { return null; });
  }

  /** Puntaje de IMDb y otros (Rotten Tomatoes, Metacritic) con la clave de OMDb del usuario. */
  function omdbFor(imdbId) {
    var key = getOmdbKey();
    if (!key || !imdbId) return Promise.resolve(null);
    var ck = OMDB_PREFIX + imdbId;
    var saved = readCache(ck);
    if (saved) return Promise.resolve(saved);
    return fetch("https://www.omdbapi.com/?i=" + encodeURIComponent(imdbId) + "&apikey=" + encodeURIComponent(key))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || j.Response === "False") throw new Error(j && j.Error || "OMDb");
        var out = { imdb: j.imdbRating && j.imdbRating !== "N/A" ? j.imdbRating : "", votes: j.imdbVotes && j.imdbVotes !== "N/A" ? j.imdbVotes : "" };
        (j.Ratings || []).forEach(function (x) {
          if (/Rotten/i.test(x.Source)) out.rt = x.Value;
          if (/Metacritic/i.test(x.Source)) out.mc = x.Value.replace(/\/100$/, "");
        });
        writeCache(ck, out);
        return out;
      }).catch(function () { return null; });
  }

  function trailerFor(item) {
    return detailsFor(item).then(function (d) { return d && d.trailers && d.trailers[0] || ""; });
  }

  // Pantalla de detalle: sinopsis completa en español y puntajes reales
  var detSeq = 0;
  function applyDetail() {
    var scr = document.getElementById("screen-detail");
    var x = window.__xuper && window.__xuper.state;
    var item = x && x.detail;
    if (!scr || !scr.classList.contains("is-active") || !item || !enabled()) return;
    var id = String(item.id);
    var row0 = scr.querySelector(".detail-badge-year, .detail-badge");
    row0 = row0 && row0.parentNode;
    var txt0 = scr.querySelector(".detail-synopsis .text");
    // Ya aplicado a este título: no repetir (evita un ciclo con el observador)
    if (row0 && row0.dataset.luaRated === id && txt0 && txt0.dataset.luaFor === id) return;
    if (row0 && row0.dataset.luaRated && row0.dataset.luaRated !== id) {
      Array.prototype.forEach.call(row0.querySelectorAll(".lua-rating"), function (n) { n.remove(); });
      delete row0.dataset.luaRated;
      var sc0 = scr.querySelector(".detail-score.lua-hidden");
      if (sc0) sc0.classList.remove("lua-hidden");
    }
    var seq = ++detSeq;
    detailsFor(item).then(function (d) {
      if (seq !== detSeq || !scr.classList.contains("is-active")) return;
      if (!d) { if (row0) row0.dataset.luaRated = id; if (txt0) txt0.dataset.luaFor = id; return; }
      var txt = scr.querySelector(".detail-synopsis .text");
      if (txt && d.overview && txt.dataset.luaFor !== String(item.id)) {
        var cur = (txt.textContent || "").trim();
        // La de TMDB reemplaza a la del catálogo si es más completa o la original está vacía/en otro idioma
        if (d.overview.length > cur.length * 0.8 || cur.length < 40) {
          txt.dataset.luaOrig = cur;
          txt.textContent = d.overview;
        }
        txt.dataset.luaFor = String(item.id);
      }
      return omdbFor(d.imdb).then(function (o) {
        if (seq !== detSeq) return;
        var row = scr.querySelector(".detail-badge-year, .detail-badge");
        row = row && row.parentNode;
        if (!row || row.dataset.luaRated === id) return;
        row.dataset.luaRated = id;
        Array.prototype.forEach.call(row.querySelectorAll(".lua-rating"), function (n) { n.remove(); });
        function badge(label, val, title) {
          var b = el("span", "detail-badge lua-rating");
          b.appendChild(el("b", "", label));
          b.appendChild(document.createTextNode(" " + val));
          if (title) b.title = title;
          row.insertBefore(b, row.firstChild);
        }
        if (o && o.mc) badge("Metacritic", o.mc, "Puntaje de la crítica (Metacritic)");
        if (o && o.rt) badge("Rotten", o.rt, "Rotten Tomatoes");
        if (d.vote && d.votes >= 5) badge("TMDB", d.vote.toFixed(1), d.votes + " votos en TMDB");
        if (o && o.imdb) badge("IMDb", o.imdb, (o.votes ? o.votes + " votos" : "") + " en IMDb");
        var sc = scr.querySelector(".detail-score");
        if (sc) sc.classList.toggle("lua-hidden", !!((o && o.imdb) || (d.vote && d.votes >= 5)));
      });
    });
  }
  function startDetail() {
    var scr = document.getElementById("screen-detail");
    if (!scr) return;
    var t = null;
    new MutationObserver(function (recs) {
      for (var i = 0; i < recs.length; i++) {
        var n = recs[i].target;
        if (n.classList && (n.classList.contains("lua-rating") || n.classList.contains("lua-resume"))) continue;
        clearTimeout(t); t = setTimeout(applyDetail, 120); return;
      }
    }).observe(scr, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true });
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
    panel.appendChild(el("div", "lua-title", "Portadas e información"));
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
    input.placeholder = "Pega tu API Key (v3) o tu token de lectura (v4)";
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
        setStatus("TMDB rechazó la clave (" + (err && err.message || err) + "). Revísala; mientras tanto se usan las imágenes del servidor.", "error");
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

    // IMDb: no tiene API pública; OMDb devuelve sus puntajes con una clave gratuita
    var om = el("div", "lua-card");
    om.appendChild(el("div", "lua-label", "Puntajes de IMDb (opcional)"));
    om.appendChild(el("p", "lua-sub", "Con una clave de OMDb, el detalle muestra el puntaje de IMDb, Rotten Tomatoes y Metacritic. " +
      "Con la clave de TMDB ya se muestran la sinopsis completa en español y el puntaje de TMDB."));
    var orow = el("div", "lua-row");
    var oin = el("input", "lua-input focusable");
    oin.type = "password"; oin.autocomplete = "off"; oin.spellcheck = false;
    oin.placeholder = "Clave de OMDb (8 caracteres)";
    oin.value = getOmdbKey();
    oin._activate = function () { try { oin.focus(); } catch (_) {} };
    var ost = el("div", "lua-status");
    function oStatus(t, k) { ost.textContent = t; ost.className = "lua-status" + (k ? " is-" + k : ""); }
    function oSave() {
      var v = (oin.value || "").trim();
      if (!v) { setOmdbKey(""); oStatus("Sin clave de OMDb: no se muestran puntajes de IMDb.", ""); return; }
      oStatus("Comprobando la clave…", "");
      fetch("https://www.omdbapi.com/?i=tt0111161&apikey=" + encodeURIComponent(v)).then(function (r) { return r.json(); }).then(function (j) {
        if (j && j.Response === "True") { setOmdbKey(v); oStatus("Clave válida: los puntajes de IMDb aparecen en el detalle.", "ok"); }
        else oStatus("OMDb rechazó la clave (" + (j && j.Error || "error") + ").", "error");
      }, function () { oStatus("No se pudo contactar a OMDb. Revisa la conexión.", "error"); });
    }
    oin.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); oSave(); oin.blur(); }
      else if (ev.key === "Escape") oin.blur();
      ev.stopPropagation();
    });
    orow.appendChild(oin);
    orow.appendChild(button("Guardar y probar", "lua-btn-primary", oSave));
    orow.appendChild(button("Quitar", "", function () { oin.value = ""; setOmdbKey(""); oStatus("Sin clave de OMDb: no se muestran puntajes de IMDb.", ""); }));
    om.appendChild(orow);
    om.appendChild(ost);
    om.appendChild(el("p", "lua-help", "La clave se pide gratis en omdbapi.com (opción FREE, 1000 consultas por día). Se guarda solo en esta PC y cada título se consulta una vez por semana."));
    oStatus(getOmdbKey() ? "Clave de OMDb guardada." : "Sin clave de OMDb: no se muestran puntajes de IMDb.", getOmdbKey() ? "ok" : "");
    panel.appendChild(om);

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
    // Carátulas de respaldo sin clave (luatv-sources.js)
    if (window.LuaPosterFallback) { try { panel.appendChild(window.LuaPosterFallback.card()); } catch (_) {} }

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
    txt.appendChild(el("div", "lua-sub", "TV en vivo, películas y series para Windows y Linux."));
    head.appendChild(logo); head.appendChild(txt);
    panel.appendChild(head);

    var info = window.xuperDesktopInfo || {};
    var card = el("div", "lua-card");
    function line(k, v) { var r = el("div", "lua-kv"); r.appendChild(el("span", "", k)); r.appendChild(el("b", "", v)); card.appendChild(r); }
    line("Versión", "LuaTV " + (info.luatvVersion || "") + " (base " + (info.appVersion || "3.1.96") + ")");
    line("Motor", "Electron · Chromium " + ((navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || ""));
    line("Datos", "Favoritos, historial y ajustes se guardan solo en esta PC.");
    line("Actualizaciones", "Desde GitHub (lxaany/luatv): Ajustes → Actualizaciones.");
    panel.appendChild(card);

    var keys = el("div", "lua-row");
    keys.appendChild(button("Ver atajos de teclado (F1)", "lua-btn-primary", function () {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", keyCode: 112, which: 112, bubbles: true, cancelable: true }));
    }));
    panel.appendChild(keys);
    return panel;
  }

  window.LuaSettings = {
    icon: function (id) {
      var p = window.LuaKit && window.LuaKit.panels[id];
      return ICONS[id] || (p && p.icon) || "";
    },
    extend: function (nt) {
      try { nt.covers = coversPanel(); } catch (e) { console.error("[LuaTV] panel portadas", e); }
      try { nt.about = aboutPanel(); } catch (e) { console.error("[LuaTV] panel acerca de", e); }
      // Paneles registrados por las demás funciones (guía, perfiles, accesibilidad...)
      var reg = window.LuaKit ? window.LuaKit.panels : {};
      Object.keys(reg).forEach(function (id) {
        try { nt[id] = reg[id].factory(); } catch (e) { console.error("[LuaTV] panel " + id, e); }
      });
    }
  };

  window.LuaArt = {
    enabled: enabled,
    posterFor: posterFor,
    backdropFor: backdropFor,
    swapImage: swapImage,
    details: detailsFor,
    omdb: omdbFor,
    trailerFor: trailerFor
  };

  function start() { startPosters(); startDetail(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
