/* =========================================================================
   LuaTV — utilidades compartidas por las funciones nuevas.

   - window.LuaKit: creación de controles (botones, interruptores, opciones)
     compatibles con la navegación por foco de app.js (.focusable + _activate).
   - Registro de paneles de Ajustes: LuaKit.panel(id, icono, fábrica). app.js
     llama a LuaSettings.extend() (luatv-art.js), que agrega estos paneles.
   - LuaKit.svc(método, datos): pedido a la API local (el token lo agrega Electron).
   ========================================================================= */
(function () {
  "use strict";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function get(key, def) {
    try { var v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch (_) { return def; }
  }
  function set(key, val) {
    try { if (val == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function button(label, cls, fn) {
    var b = el("button", "lua-btn focusable " + (cls || ""), label);
    b.type = "button";
    b._activate = function () { fn(b); };
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(b); });
    return b;
  }

  /** Fila con interruptor. get() → bool, set(bool). */
  function toggle(label, desc, getter, setter) {
    var row = el("div", "lua-opt");
    var txt = el("div", "lua-opt-text");
    txt.appendChild(el("div", "lua-opt-label", label));
    if (desc) txt.appendChild(el("div", "lua-opt-desc", desc));
    var sw = el("button", "lua-switch focusable");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-label", label);
    sw.appendChild(el("span", "lua-switch-knob"));
    function paint() {
      var on = !!getter();
      sw.classList.toggle("is-on", on);
      sw.setAttribute("aria-checked", on ? "true" : "false");
    }
    function flip() { setter(!getter()); paint(); }
    sw._activate = flip;
    sw.addEventListener("click", function (ev) { ev.stopPropagation(); flip(); });
    row.appendChild(txt); row.appendChild(sw);
    row._paint = paint;
    paint();
    return row;
  }

  /** Fila con opciones excluyentes. options: [{v, label}] */
  function choice(label, desc, options, getter, setter) {
    var row = el("div", "lua-opt lua-opt-choice");
    var txt = el("div", "lua-opt-text");
    txt.appendChild(el("div", "lua-opt-label", label));
    if (desc) txt.appendChild(el("div", "lua-opt-desc", desc));
    var seg = el("div", "lua-seg");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", label);
    var btns = options.map(function (o) {
      var b = el("button", "lua-seg-btn focusable", o.label);
      b.type = "button";
      b.setAttribute("role", "radio");
      var pick = function () { setter(o.v); paint(); };
      b._activate = pick;
      b.addEventListener("click", function (ev) { ev.stopPropagation(); pick(); });
      seg.appendChild(b);
      return { b: b, v: o.v };
    });
    function paint() {
      var cur = getter();
      btns.forEach(function (x) {
        var on = String(x.v) === String(cur);
        x.b.classList.toggle("is-on", on);
        x.b.setAttribute("aria-checked", on ? "true" : "false");
      });
    }
    row.appendChild(txt); row.appendChild(seg);
    row._paint = paint;
    paint();
    return row;
  }

  function input(placeholder, value, opts) {
    opts = opts || {};
    var i = el("input", "lua-input focusable");
    i.type = opts.type || "text";
    i.autocomplete = "off";
    i.spellcheck = false;
    i.placeholder = placeholder || "";
    i.value = value || "";
    i._activate = function () { try { i.focus(); } catch (_) {} };
    // Mientras se escribe, las teclas no deben mover la navegación de la app.
    i.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); if (opts.onEnter) opts.onEnter(i.value); i.blur(); }
      else if (ev.key === "Escape") { i.blur(); }
      ev.stopPropagation();
    });
    return i;
  }

  function status() {
    var s = el("div", "lua-status");
    s.set = function (text, kind) { s.textContent = text || ""; s.className = "lua-status" + (kind ? " is-" + kind : ""); };
    return s;
  }

  /** Ejecuta fn cada vez que se muestra el panel. */
  function onShow(panel, fn) {
    new MutationObserver(function () { if (panel.classList.contains("is-active")) fn(); })
      .observe(panel, { attributes: true, attributeFilter: ["class"] });
  }

  function basePanel(title, sub) {
    var panel = el("div", "settings-panel lua-panel");
    panel.appendChild(el("div", "lua-title", title));
    if (sub) panel.appendChild(el("p", "lua-sub", sub));
    return panel;
  }
  function card(label, desc) {
    var c = el("div", "lua-card");
    if (label) c.appendChild(el("div", "lua-label", label));
    if (desc) c.appendChild(el("p", "lua-sub", desc));
    return c;
  }

  var panels = {};
  function panel(id, icon, factory) { panels[id] = { icon: icon, factory: factory }; }

  function svc(method, payload) {
    var api = window.XUPERTV_API || {};
    var base = String(api.devServiceUrl || api.serviceUrl || "http://127.0.0.1:8915").replace(/\/$/, "");
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)/.test(base)) base = "http://127.0.0.1:8915";
    return fetch(base + "/" + method + "?q=" + encodeURIComponent(JSON.stringify(payload || {})))
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || j.returnValue === false) throw new Error(j && j.errorText || "error");
        return j;
      });
  }

  /** Pantalla activa de app.js ("home", "player", "detail", ...). */
  function screen() {
    var s = document.querySelector("#app > section.screen.is-active, #app section[id^='screen-'].is-active");
    return s ? s.id.replace(/^screen-/, "") : "";
  }
  function playerActive() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  function isTyping(t) {
    t = t || document.activeElement;
    return !!(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable));
  }
  /** Simula una tecla como la recibe app.js (en document). */
  function sendKey(key, code) {
    var map = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, " ": 32, F1: 112, "/": 191 };
    var kc = code || map[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    var ev = new KeyboardEvent("keydown", { key: key, keyCode: kc, which: kc, bubbles: true, cancelable: true });
    try { Object.defineProperty(ev, "keyCode", { get: function () { return kc; } }); Object.defineProperty(ev, "which", { get: function () { return kc; } }); } catch (_) {}
    ev.__lua = true;
    (document.activeElement && document.activeElement !== document.body ? document.activeElement : document).dispatchEvent(ev);
    var up = new KeyboardEvent("keyup", { key: key, keyCode: kc, which: kc, bubbles: true, cancelable: true });
    up.__lua = true;
    document.dispatchEvent(up);
  }

  // app.js llama a firstFocusable() al cerrar el diálogo de actualización, pero esa función
  // no existe en el código minificado (daba "firstFocusable is not defined").
  if (typeof window.firstFocusable !== "function") {
    window.firstFocusable = function () {
      var scr = document.querySelector("section.is-active") || document;
      var list = scr.querySelectorAll(".focusable");
      for (var i = 0; i < list.length; i++) {
        var r = list[i].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return list[i];
      }
      return null;
    };
  }
  /* Control parental: el contenido +18 se muestra solo si está activado en Ajustes → Control
     parental (estado de app.js, window.X.adultEnabled) y el perfil no es infantil. */
  var ADULT_RE = /(^|[^a-z])(xxx|adult[oa]?s?|porno?|sex|erotic[oa]?|onlyfans|hentai|18\+|\+18)([^a-z]|$)/i;
  function adultOk() {
    return !!(window.X && window.X.adultEnabled) && !document.documentElement.classList.contains("lua-kids");
  }
  function isAdult(text) { return ADULT_RE.test(String(text || "")); }

  window.LuaKit = {
    el: el, get: get, set: set, button: button, toggle: toggle, choice: choice, input: input,
    status: status, onShow: onShow, basePanel: basePanel, card: card,
    panel: panel, panels: panels, svc: svc, screen: screen, playerActive: playerActive,
    isTyping: isTyping, sendKey: sendKey, adultOk: adultOk, isAdult: isAdult
  };
})();
