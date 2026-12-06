/* =========================================================================
   LuaTV — Sonido: amplificador (hasta 200 %) y perfiles de audio.

   - Perfiles: Normal, Voces (diálogos más claros), Cine (graves y agudos) y
     Nocturno (comprime los golpes fuertes para ver de noche sin despertar a nadie).
   - Web Audio sobre #player-video: filtros → compresor del perfil → ganancia →
     limitador (evita que el sonido amplificado sature). El grafo se crea recién
     cuando hace falta (amplificador o perfil distinto de Normal): una vez creado,
     todo el sonido del video pasa por él.
   - Un video de otro origen sin CORS saldría en silencio por Web Audio. Los videos
     por MediaSource (blob:) no tienen ese problema; los que se piden directo al
     relay o al proxy locales se piden en modo CORS (window.__luaAudioCors, ver
     desktop-video-intercept.js), igual que para la mejora de video.
   - El volumen y el silencio siguen siendo los de LuaVolume (el elemento <video>).
   - Configuración en localStorage "luatv.audio.v1" {boost, profile}.
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  var STORE = "luatv.audio.v1";
  var BOOSTS = [1, 1.25, 1.5, 2];
  var PROFILES = {
    normal: { label: "Normal", low: 0, mid: 0, high: 0, comp: null },
    voces: { label: "Voces", low: -4, mid: 6, high: 1.5, comp: { threshold: -24, knee: 12, ratio: 3, attack: 0.01, release: 0.25 } },
    cine: { label: "Cine", low: 5, mid: 0, high: 3, comp: { threshold: -18, knee: 18, ratio: 2, attack: 0.02, release: 0.3 } },
    noche: { label: "Nocturno", low: -6, mid: 3, high: -1, comp: { threshold: -36, knee: 20, ratio: 8, attack: 0.005, release: 0.4 } }
  };

  var cfg = (function () {
    var c = K ? K.get(STORE, null) : null;
    c = c && typeof c === "object" ? c : {};
    return {
      boost: BOOSTS.indexOf(Number(c.boost)) >= 0 ? Number(c.boost) : 1,
      profile: PROFILES[c.profile] ? c.profile : "normal"
    };
  })();
  function save() { if (K) K.set(STORE, cfg); }
  function needed() { return cfg.boost > 1 || cfg.profile !== "normal"; }

  var ctx = null, graph = null, failed = false;

  function videoEl() { return document.getElementById("player-video"); }
  // Un video que no es MediaSource ni CORS saldría mudo por Web Audio.
  function corsSafe(v) {
    var src = String(v.currentSrc || v.src || "");
    if (!src || /^blob:/i.test(src)) return true;
    if (v.crossOrigin === "anonymous" && /^http:\/\/127\.0\.0\.1:\d+\//.test(src)) return true;
    return /^file:/i.test(src);
  }

  function build(v) {
    if (graph || failed) return !!graph;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { failed = true; return false; }
      ctx = new AC();
      var g = { video: v };
      g.src = ctx.createMediaElementSource(v);
      g.low = ctx.createBiquadFilter(); g.low.type = "lowshelf"; g.low.frequency.value = 120;
      g.mid = ctx.createBiquadFilter(); g.mid.type = "peaking"; g.mid.frequency.value = 2500; g.mid.Q.value = 0.9;
      g.high = ctx.createBiquadFilter(); g.high.type = "highshelf"; g.high.frequency.value = 7000;
      g.comp = ctx.createDynamicsCompressor();
      g.gain = ctx.createGain();
      g.limit = ctx.createDynamicsCompressor();
      g.limit.threshold.value = -1.5; g.limit.knee.value = 0; g.limit.ratio.value = 20;
      g.limit.attack.value = 0.002; g.limit.release.value = 0.12;
      g.src.connect(g.low); g.low.connect(g.mid); g.mid.connect(g.high); g.high.connect(g.comp);
      g.comp.connect(g.gain); g.gain.connect(g.limit); g.limit.connect(ctx.destination);
      graph = g;
      return true;
    } catch (_) {
      failed = true;
      return false;
    }
  }

  function applyParams() {
    if (!graph) return;
    var p = PROFILES[cfg.profile] || PROFILES.normal, t = ctx.currentTime;
    graph.low.gain.setTargetAtTime(p.low, t, 0.05);
    graph.mid.gain.setTargetAtTime(p.mid, t, 0.05);
    graph.high.gain.setTargetAtTime(p.high, t, 0.05);
    var c = p.comp || { threshold: 0, knee: 0, ratio: 1, attack: 0.003, release: 0.25 };
    graph.comp.threshold.value = c.threshold; graph.comp.knee.value = c.knee; graph.comp.ratio.value = c.ratio;
    graph.comp.attack.value = c.attack; graph.comp.release.value = c.release;
    // El compresor del perfil baja el nivel: se compensa un poco para que no suene más bajo.
    var makeup = p.comp ? (cfg.profile === "noche" ? 1.6 : 1.25) : 1;
    graph.gain.gain.setTargetAtTime(cfg.boost * makeup, t, 0.05);
  }

  // Engancha el grafo cuando hace falta y el video lo permite (se reintenta en cada carga).
  function sync() {
    window.__luaAudioCors = needed() || !!graph;
    var v = videoEl();
    if (!v) return;
    if (!graph && needed() && corsSafe(v) && (v.currentSrc || v.src)) build(v);
    if (graph) {
      applyParams();
      if (ctx.state === "suspended" && !v.paused) ctx.resume().catch(function () {});
    }
  }
  ["loadedmetadata", "playing", "play"].forEach(function (type) {
    document.addEventListener(type, function (ev) { if (ev.target && ev.target.id === "player-video") sync(); }, true);
  });

  function label() {
    var bits = [];
    if (cfg.boost > 1) bits.push("Amplificador " + Math.round(cfg.boost * 100) + " %");
    if (cfg.profile !== "normal") bits.push(PROFILES[cfg.profile].label);
    return bits.join(" · ");
  }
  function osd(text) {
    if (window.pcPlayerOsd && K && K.playerActive()) window.pcPlayerOsd("", text);
  }
  function setBoost(b) {
    cfg.boost = BOOSTS.indexOf(Number(b)) >= 0 ? Number(b) : 1;
    save(); sync();
    pendingNote();
  }
  function setProfile(p) {
    cfg.profile = PROFILES[p] ? p : "normal";
    save(); sync();
    pendingNote();
  }
  var note = null;
  function pendingNote() {
    if (!note) return;
    var v = videoEl();
    if (needed() && !graph && v && (v.currentSrc || v.src) && !corsSafe(v)) note.set("Se aplica desde el próximo video o canal.", "");
    else if (failed) note.set("Este equipo no permite procesar el sonido.", "error");
    else note.set("", "");
  }
  function cycleBoost() {
    var i = BOOSTS.indexOf(cfg.boost);
    setBoost(BOOSTS[(i + 1) % BOOSTS.length]);
    osd(cfg.boost > 1 ? "Amplificador " + Math.round(cfg.boost * 100) + " %" : "Amplificador apagado");
    return true;
  }
  function cycleProfile() {
    var keys = Object.keys(PROFILES), i = keys.indexOf(cfg.profile);
    setProfile(keys[(i + 1) % keys.length]);
    osd("Sonido: " + PROFILES[cfg.profile].label);
    return true;
  }

  window.LuaAudio = {
    get: function () { return { boost: cfg.boost, profile: cfg.profile }; },
    setBoost: setBoost, setProfile: setProfile, cycleBoost: cycleBoost, cycleProfile: cycleProfile,
    label: label, active: function () { return !!graph; }
  };

  /* ---------------------------------------------------------------------
     Panel de Ajustes → Sonido
     --------------------------------------------------------------------- */
  if (K) K.panel("audio", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18.5 6.5a8 8 0 0 1 0 11"/></svg>', function () {
    var panel = K.basePanel("Sonido", "Sube el volumen por encima del máximo y elige cómo suena: más claro para los diálogos, más cine o más suave de noche.");
    var c1 = K.card("Amplificador");
    c1.appendChild(K.choice("Volumen máximo", "Para películas que se escuchan bajo. Un limitador evita que el sonido se distorsione.",
      [{ v: 1, label: "100 %" }, { v: 1.25, label: "125 %" }, { v: 1.5, label: "150 %" }, { v: 2, label: "200 %" }],
      function () { return cfg.boost; }, setBoost));
    panel.appendChild(c1);
    var c2 = K.card("Perfil de sonido");
    c2.appendChild(K.choice("Perfil", "Voces: diálogos más claros. Cine: más graves y agudos. Nocturno: iguala los sonidos fuertes y los bajos.",
      Object.keys(PROFILES).map(function (k) { return { v: k, label: PROFILES[k].label }; }),
      function () { return cfg.profile; }, setProfile));
    panel.appendChild(c2);
    note = K.status();
    panel.appendChild(note);
    var help = K.el("p", "lua-help", "En el reproductor: la tecla A cambia el amplificador y la O, el perfil (se pueden cambiar en Teclado y mando).");
    panel.appendChild(help);
    K.onShow(panel, pendingNote);
    return panel;
  });
})();
