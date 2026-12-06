/* =========================================================================
   LuaTV — Atajos de teclado configurables y control con mando.

   Se carga ANTES de desktop-controls.js para que su listener (fase de captura
   en window) corra primero:
   - Si el usuario cambió la tecla de una acción, la tecla nueva se traduce a la
     original (evento sintético) y la original deja de hacer esa acción.
   - Acciones propias: siguiente episodio (N) y saltar intro (S).
   - Mando (Xbox / PlayStation, API Gamepad): cruceta y stick = flechas,
     A/✕ = aceptar, B/○ = volver, X/□ = pausa, LB/RB = ±10 s, etc.
   El panel "Teclado y mando" se registra cuando LuaKit está disponible.
   ========================================================================= */
(function () {
  "use strict";

  var KEY_STORE = "luatv.keys.v1";
  var PAD_STORE = "luatv.gamepad";
  var ACTIONS = [
    { id: "playpause", label: "Reproducir / pausa", def: " ", scope: "player", native: true },
    { id: "rew", label: "Retroceder 10 segundos", def: "j", scope: "player", native: true },
    { id: "fwd", label: "Adelantar 10 segundos", def: "l", scope: "player", native: true },
    { id: "fullscreen", label: "Pantalla completa", def: "f", scope: "player", native: true },
    { id: "mute", label: "Silenciar", def: "m", scope: "player", native: true },
    { id: "volup", label: "Subir volumen", def: "+", scope: "global", native: false, shift: true },
    { id: "voldown", label: "Bajar volumen", def: "-", scope: "global", native: false, shift: true },
    { id: "slower", label: "Velocidad más lenta", def: "[", scope: "player", native: true },
    { id: "faster", label: "Velocidad más rápida", def: "]", scope: "player", native: true },
    { id: "pip", label: "Imagen en imagen (PiP)", def: "p", scope: "player", native: true },
    { id: "upscale", label: "Mejora de imagen (escalado por GPU)", def: "u", scope: "player", native: false },
    { id: "amp", label: "Amplificador de sonido", def: "a", scope: "player", native: false },
    { id: "soundprofile", label: "Perfil de sonido", def: "o", scope: "player", native: false },
    { id: "next", label: "Siguiente episodio", def: "n", scope: "player", native: false },
    { id: "skip", label: "Saltar intro", def: "s", scope: "player", native: false },
    { id: "guide", label: "Guía de programación", def: "g", scope: "global", native: true },
    { id: "search", label: "Buscar", def: "/", scope: "global", native: true },
    { id: "help", label: "Ayuda de atajos", def: "F1", scope: "global", native: true }
  ];
  var RESERVED = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, Enter: 1, Escape: 1, Backspace: 1, Tab: 1, F11: 1, Shift: 1, Control: 1, Alt: 1, Meta: 1, CapsLock: 1 };

  function readMap() { try { return JSON.parse(localStorage.getItem(KEY_STORE) || "{}") || {}; } catch (_) { return {}; } }
  function writeMap(m) { try { localStorage.setItem(KEY_STORE, JSON.stringify(m)); } catch (_) {} }
  var custom = readMap();
  function keyOf(a) { return custom[a.id] || a.def; }
  function norm(k) { k = String(k || ""); return k.length === 1 ? k.toLowerCase() : k; }
  function label(k) {
    return { " ": "Espacio", "/": "/", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", PageUp: "Re Pág", PageDown: "Av Pág", Home: "Inicio", End: "Fin", Delete: "Supr", Insert: "Insert" }[k] ||
      (k.length === 1 ? k.toUpperCase() : k);
  }

  function playerActive() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  function typing(t) { t = t || document.activeElement; return !!(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)); }
  function inScope(a) { return a.scope === "global" || playerActive(); }
  function send(key) { if (window.LuaKit) window.LuaKit.sendKey(key, key === "F1" ? 112 : 0); }

  function runOwn(a) {
    var w = window.LuaWatch;
    if (a.id === "next" && w && w.playNext) return w.playNext();
    if (a.id === "skip" && w && w.skipIntro) return w.skipIntro();
    if (a.id === "volup" && window.LuaVolume) return window.LuaVolume.step(0.05);
    if (a.id === "voldown" && window.LuaVolume) return window.LuaVolume.step(-0.05);
    if (a.id === "upscale" && window.LuaUpscale) return window.LuaUpscale.cycle();
    if (a.id === "amp" && window.LuaAudio) return window.LuaAudio.cycleBoost();
    if (a.id === "soundprofile" && window.LuaAudio) return window.LuaAudio.cycleProfile();
    return false;
  }

  var capturing = null; // función que recibe la próxima tecla (panel de Ajustes)
  window.addEventListener("keydown", function (ev) {
    if (capturing) {
      ev.preventDefault(); ev.stopImmediatePropagation();
      var fn = capturing; capturing = null; fn(ev.key);
      return;
    }
    if (ev.__lua || ev.ctrlKey || ev.altKey || ev.metaKey || typing(ev.target)) return;
    var k = norm(ev.key);
    if (RESERVED[ev.key]) return;
    // 1) Tecla personalizada de alguna acción
    for (var i = 0; i < ACTIONS.length; i++) {
      var a = ACTIONS[i];
      if (custom[a.id] && norm(custom[a.id]) === k && norm(a.def) !== k) {
        if (!inScope(a)) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        if (a.native) send(a.def); else runOwn(a);
        return;
      }
    }
    // 2) Acciones propias con su tecla de siempre
    for (var j = 0; j < ACTIONS.length; j++) {
      var b = ACTIONS[j];
      if (!b.native && norm(keyOf(b)) === k && inScope(b) && (!ev.shiftKey || b.shift)) {
        if (runOwn(b) !== false) { ev.preventDefault(); ev.stopImmediatePropagation(); }
        return;
      }
    }
    // 3) Tecla original de una acción que se movió a otra tecla: ya no hace nada
    for (var n = 0; n < ACTIONS.length; n++) {
      var c = ACTIONS[n];
      if (custom[c.id] && norm(c.def) === k && norm(custom[c.id]) !== k && inScope(c)) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        return;
      }
    }
  }, true);

  /* ---------------------------------------------------------------------
     Mando (Gamepad API, mapeo estándar)
     --------------------------------------------------------------------- */
  function padEnabled() { try { return localStorage.getItem(PAD_STORE) !== "off"; } catch (_) { return true; } }
  var BUTTONS = {
    0: function () { return "Enter"; },                                  // A / ✕
    1: function () { return "Escape"; },                                 // B / ○
    2: function () { return playerActive() ? " " : null; },              // X / □
    3: function () { return playerActive() ? "f" : "/"; },               // Y / △
    4: function () { return playerActive() ? "j" : "PageUp"; },          // LB / L1
    5: function () { return playerActive() ? "l" : "PageDown"; },        // RB / R1
    6: function () { return playerActive() ? "[" : null; },              // LT / L2
    7: function () { return playerActive() ? "]" : null; },              // RT / R2
    8: function () { return "F1"; },                                     // View / Share
    9: function () { return "g"; },                                      // Menu / Options
    10: function () { return playerActive() ? "m" : null; },             // L3
    11: function () { return playerActive() ? "p" : null; },             // R3
    12: function () { return "ArrowUp"; }, 13: function () { return "ArrowDown"; },
    14: function () { return "ArrowLeft"; }, 15: function () { return "ArrowRight"; }
  };
  var REPEATABLE = { 12: 1, 13: 1, 14: 1, 15: 1, 4: 1, 5: 1 };
  var held = {}, rafOn = false, lastPadId = "";
  function press(code) {
    var key = BUTTONS[code] && BUTTONS[code]();
    if (!key) return;
    if (key === "Escape" && window.PalmSystem && typeof window.PalmSystem.platformBack === "function" && !document.querySelector(".lua-guide.is-open, .lua-picker, .lua-spop")) {
      // "Volver" igual que el botón atrás del mouse
      try { window.PalmSystem.platformBack(); return; } catch (_) {}
    }
    send(key);
    // la búsqueda (Y) abre el campo de texto: el mando no escribe, así que se baja a la UI
    if (key === "/") setTimeout(function () { var i = document.getElementById("kb-edit-input"); if (i) i.blur(); }, 300);
  }
  function poll() {
    rafOn = false;
    if (!padEnabled()) return;
    var pads = navigator.getGamepads ? navigator.getGamepads() : [];
    var now = performance.now(), any = false;
    for (var p = 0; p < pads.length; p++) {
      var gp = pads[p];
      if (!gp || !gp.connected) continue;
      any = true;
      lastPadId = gp.id;
      var state = {};
      for (var b = 0; b < gp.buttons.length && b < 16; b++) state[b] = gp.buttons[b].pressed || gp.buttons[b].value > 0.6;
      // stick izquierdo = cruceta
      var ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (ay < -0.55) state[12] = true; if (ay > 0.55) state[13] = true;
      if (ax < -0.55) state[14] = true; if (ax > 0.55) state[15] = true;
      for (var code in BUTTONS) {
        var id = p + ":" + code, on = !!state[code], h = held[id];
        if (on && !h) { held[id] = { t: now, next: now + 380 }; press(+code); }
        else if (on && h && REPEATABLE[code] && now >= h.next) { h.next = now + 110; press(+code); }
        else if (!on && h) delete held[id];
      }
    }
    if (any) schedule();
  }
  function schedule() { if (!rafOn) { rafOn = true; requestAnimationFrame(poll); } }
  window.addEventListener("gamepadconnected", function (e) {
    lastPadId = e.gamepad && e.gamepad.id || "";
    if (window.pcPlayerOsd && playerActive()) window.pcPlayerOsd("", "Mando conectado");
    toast("Mando conectado" + (padEnabled() ? "" : " (desactivado en Ajustes)"));
    schedule();
  });
  window.addEventListener("gamepaddisconnected", function () { toast("Mando desconectado"); });
  function toast(text) {
    var t = document.createElement("div");
    t.className = "lua-toast";
    t.setAttribute("role", "status");
    t.textContent = text;
    (document.getElementById("app") || document.body).appendChild(t);
    setTimeout(function () { t.classList.add("is-out"); }, 2600);
    setTimeout(function () { t.remove(); }, 3200);
  }

  /* ---------------------------------------------------------------------
     Panel "Teclado y mando"
     --------------------------------------------------------------------- */
  function registerPanel() {
    var K = window.LuaKit;
    if (!K) return false;
    K.panel("controls",
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7" width="19" height="11" rx="5.5"/><path d="M7 10.5v4M5 12.5h4M15.5 11.5h.01M17.5 13.5h.01"/></svg>',
      function () {
        var el = K.el;
        var panel = K.basePanel("Teclado y mando",
          "Cambia las teclas de las acciones del reproductor y de la app. Las flechas, Enter y Esc no se pueden cambiar " +
          "porque mueven la navegación.");
        var card = K.card("Atajos de teclado");
        var table = el("div", "lua-keys");
        var st = K.status();
        function paint() {
          table.innerHTML = "";
          ACTIONS.forEach(function (a) {
            var row = el("div", "lua-key-row");
            row.appendChild(el("div", "lua-key-label", a.label));
            var cap = el("kbd", "lua-kbd" + (custom[a.id] ? " is-custom" : ""), label(keyOf(a)));
            row.appendChild(cap);
            var change = K.button("Cambiar", "", function () {
              st.set("Presiona la tecla nueva para “" + a.label + "”… (Esc cancela)", "");
              cap.classList.add("is-waiting"); cap.textContent = "…";
              capturing = function (key) {
                cap.classList.remove("is-waiting");
                if (key === "Escape") { st.set("Sin cambios.", ""); paint(); return; }
                if (RESERVED[key]) { st.set("Esa tecla está reservada para la navegación.", "error"); paint(); return; }
                var k = norm(key);
                var other = ACTIONS.filter(function (x) { return x.id !== a.id && norm(keyOf(x)) === k; })[0];
                if (other) { st.set("La tecla " + label(key) + " ya la usa “" + other.label + "”.", "error"); paint(); return; }
                if (k === norm(a.def)) delete custom[a.id]; else custom[a.id] = k;
                writeMap(custom);
                st.set("“" + a.label + "” ahora es " + label(k) + ".", "ok");
                paint();
              };
            });
            change.setAttribute("aria-label", "Cambiar tecla de " + a.label);
            row.appendChild(change);
            if (custom[a.id]) row.appendChild(K.button("Original (" + label(a.def) + ")", "lua-btn-ghost", function () { delete custom[a.id]; writeMap(custom); st.set("Restablecida.", "ok"); paint(); }));
            table.appendChild(row);
          });
        }
        paint();
        card.appendChild(table);
        card.appendChild(st);
        var rr = el("div", "lua-row");
        rr.appendChild(K.button("Restablecer todas", "", function () { custom = {}; writeMap(custom); st.set("Se restablecieron todos los atajos.", "ok"); paint(); }));
        card.appendChild(rr);
        panel.appendChild(card);

        var pad = K.card("Mando de Xbox o PlayStation");
        pad.appendChild(K.toggle("Usar mando", "Conéctalo por USB o Bluetooth; se detecta solo al tocar un botón", padEnabled, function (v) {
          try { localStorage.setItem(PAD_STORE, v ? "on" : "off"); } catch (_) {}
          if (v) schedule();
        }));
        var padSt = el("div", "lua-status");
        function padInfo() {
          var pads = navigator.getGamepads ? Array.prototype.filter.call(navigator.getGamepads(), Boolean) : [];
          padSt.textContent = pads.length ? "Conectado: " + pads.map(function (p) { return p.id.replace(/\s*\(.*\)\s*$/, ""); }).join(", ") : "Ningún mando detectado todavía (toca cualquier botón del mando).";
        }
        padInfo();
        pad.appendChild(padSt);
        var map = el("div", "lua-padmap");
        [["Cruceta / stick izquierdo", "Moverse"], ["A / ✕", "Aceptar"], ["B / ○", "Volver"],
         ["X / □", "Pausa (reproductor)"], ["Y / △", "Pantalla completa · Buscar"], ["LB · RB / L1 · R1", "−10 s · +10 s · cambiar página"],
         ["LT · RT / L2 · R2", "Velocidad"], ["Menú / Options", "Guía de programación"], ["Vista / Share", "Ayuda"],
         ["L3 · R3", "Silenciar · PiP"]].forEach(function (x) {
          var r = el("div", "lua-padmap-row"); r.appendChild(el("b", "", x[0])); r.appendChild(el("span", "", x[1])); map.appendChild(r);
        });
        pad.appendChild(map);
        panel.appendChild(pad);
        K.onShow(panel, function () { custom = readMap(); paint(); padInfo(); });
        return panel;
      });
    return true;
  }
  if (!registerPanel()) document.addEventListener("DOMContentLoaded", registerPanel);

  window.LuaKeys = { actions: function () { return ACTIONS.map(function (a) { return { id: a.id, label: a.label, key: keyOf(a) }; }); }, padId: function () { return lastPadId; } };
})();
