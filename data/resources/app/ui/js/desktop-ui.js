/* =========================================================================
   Mejoras de interfaz para PC: menú lateral, tooltips, buscador con teclado
   físico, botón "atrás" del mouse y panel de atajos (F1).
   Se carga después de app.js y no cambia su lógica: solo agrega comodidades.
   ========================================================================= */
(function () {
  "use strict";

  function $(sel, root) { return (root || document).querySelector(sel); }
  function isActive(id) {
    var el = document.getElementById(id);
    return !!(el && el.classList.contains("is-active"));
  }
  function isTextEntry(el) {
    if (!el) return false;
    var tag = String(el.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
  }
  function sendKey(key, code) {
    var ev = new KeyboardEvent("keydown", { key: key, keyCode: code, which: code, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
  }
  function goBack() {
    if (window.PalmSystem && typeof window.PalmSystem.platformBack === "function") window.PalmSystem.platformBack();
    else sendKey("Escape", 27);
  }

  /* (El layout de las páginas de catálogo lo maneja pc-theme.js) */

  /* --- 2. Tooltips para botones que solo muestran un ícono --- */
  function addTooltips(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var withLabel = scope.querySelectorAll(".focusable[aria-label]:not([title]), button[aria-label]:not([title])");
    for (var i = 0; i < withLabel.length; i++) withLabel[i].title = withLabel[i].getAttribute("aria-label");
    var tabs = scope.querySelectorAll(".tab-item:not([title])");
    for (var j = 0; j < tabs.length; j++) {
      var t = tabs[j].querySelector(".tab-title");
      var text = (t ? t.textContent : tabs[j].textContent || "").trim();
      if (text) tabs[j].title = text.charAt(0) + text.slice(1).toLowerCase();
    }
  }

  /* --- 3. Buscador: escribir directo con el teclado físico --- */
  var searchWasActive = false;
  function focusSearchInput() {
    var input = document.getElementById("kb-edit-input");
    if (!input || document.activeElement === input) return;
    try {
      input.focus({ preventScroll: true });
      var len = input.value.length;
      input.setSelectionRange(len, len);
    } catch (_) {}
  }
  function syncSearchFocus() {
    var active = isActive("screen-search");
    if (active && !searchWasActive) setTimeout(focusSearchInput, 120);
    searchWasActive = active;
  }
  function openSearch() {
    if (isActive("screen-search")) { focusSearchInput(); return true; }
    if (!isActive("screen-home")) return false;
    var btn = $(".home-notify .notify-item.search");
    if (!btn) return false;
    if (btn._activate) btn._activate(); else btn.click();
    setTimeout(focusSearchInput, 250);
    return true;
  }

  /* --- 4. Panel de atajos --- */
  var SHORTCUTS = [
    ["General", [
      ["Buscar", ["Ctrl", "F"]],
      ["Buscar", ["/"]],
      ["Volver", ["Esc"]],
      ["Volver", ["Botón atrás del mouse"]],
      ["Pantalla completa", ["F11"]],
      ["Navegar", ["←", "↑", "→", "↓"]],
      ["Abrir / elegir", ["Enter"]],
      ["Ver estos atajos", ["F1"]]
    ]],
    ["Reproductor", [
      ["Pausa / reanudar", ["Espacio"]],
      ["Pausa / reanudar", ["K"]],
      ["Retroceder 10 s", ["J"]],
      ["Adelantar 10 s", ["L"]],
      ["Silenciar", ["M"]],
      ["Pantalla completa", ["F"]],
      ["Mini reproductor (PiP)", ["P"]],
      ["Velocidad − / +", ["[", "]"]],
      ["Transmitir a un televisor", ["Ctrl", "D"]]
    ]]
  ];
  var helpEl = null, helpReturnFocus = null;
  function buildHelp() {
    helpEl = document.createElement("div");
    helpEl.id = "pc-shortcuts";
    helpEl.setAttribute("role", "dialog");
    helpEl.setAttribute("aria-modal", "true");
    var card = document.createElement("div");
    card.className = "pcs-card";
    var h = document.createElement("h2"); h.textContent = "Atajos de teclado";
    var sub = document.createElement("p"); sub.className = "pcs-sub";
    sub.textContent = "También puedes usar el mouse en toda la app: clic para abrir, rueda para desplazarte y doble clic en el video para pantalla completa.";
    card.appendChild(h); card.appendChild(sub);
    SHORTCUTS.forEach(function (group) {
      var gh = document.createElement("h3"); gh.textContent = group[0]; card.appendChild(gh);
      var grid = document.createElement("div"); grid.className = "pcs-grid";
      group[1].forEach(function (row) {
        var r = document.createElement("div"); r.className = "pcs-row";
        var label = document.createElement("span"); label.textContent = row[0];
        var keys = document.createElement("span");
        row[1].forEach(function (k) { var kb = document.createElement("kbd"); kb.textContent = k; keys.appendChild(kb); });
        r.appendChild(label); r.appendChild(keys); grid.appendChild(r);
      });
      card.appendChild(grid);
    });
    var close = document.createElement("button");
    close.type = "button"; close.className = "pcs-close"; close.textContent = "Entendido";
    close.addEventListener("click", function (ev) { ev.stopPropagation(); toggleHelp(false); });
    card.appendChild(close);
    card.addEventListener("click", function (ev) { ev.stopPropagation(); });
    helpEl.appendChild(card);
    helpEl.addEventListener("click", function (ev) { ev.stopPropagation(); toggleHelp(false); });
    document.body.appendChild(helpEl);
  }
  function helpOpen() { return !!(helpEl && helpEl.classList.contains("is-open")); }
  function toggleHelp(force) {
    if (!helpEl) buildHelp();
    var open = typeof force === "boolean" ? force : !helpOpen();
    helpEl.classList.toggle("is-open", open);
    if (open) {
      helpReturnFocus = document.activeElement;
      var btn = helpEl.querySelector(".pcs-close");
      if (btn) btn.focus();
    } else if (helpReturnFocus && helpReturnFocus.focus) {
      try { helpReturnFocus.focus({ preventScroll: true }); } catch (_) {}
      helpReturnFocus = null;
    }
  }

  /* --- Teclado --- */
  window.addEventListener("keydown", function (ev) {
    var key = String(ev.key || "");

    if (helpOpen()) {
      if (key === "Escape" || key === "F1" || key === "?") {
        ev.preventDefault(); ev.stopImmediatePropagation(); toggleHelp(false);
      } else if (key !== "Tab" && key !== "Enter" && key !== " ") {
        ev.preventDefault(); ev.stopImmediatePropagation();
      }
      return;
    }

    if (key === "F1") {
      ev.preventDefault(); ev.stopImmediatePropagation(); toggleHelp(true); return;
    }

    var target = ev.target;
    var inSearchInput = target && target.id === "kb-edit-input";

    // Desde el campo de búsqueda, flecha abajo pasa a los resultados/teclado en pantalla.
    if (inSearchInput && key === "ArrowDown" && !ev.shiftKey) {
      ev.preventDefault(); ev.stopImmediatePropagation();
      try { target.blur(); } catch (_) {}
      // LuaTV: primero la barra de filtros de la búsqueda (luatv-search.js)
      if (window.LuaSearch && window.LuaSearch.focusBar && window.LuaSearch.focusBar()) return;
      setTimeout(function () { sendKey("ArrowDown", 40); }, 0);
      return;
    }

    if (isTextEntry(target)) return;
    var pl = document.getElementById("screen-player");
    if (pl && pl.classList.contains("is-active") && !pl.classList.contains("is-mini")) return; // el reproductor tiene sus propios atajos

    var ctrlF = (ev.ctrlKey || ev.metaKey) && !ev.altKey && key.toLowerCase() === "f";
    var slash = key === "/" && !ev.ctrlKey && !ev.altKey && !ev.metaKey;
    if (ctrlF || slash) {
      if (openSearch()) { ev.preventDefault(); ev.stopImmediatePropagation(); }
      return;
    }
    if (key === "?" && !ev.ctrlKey && !ev.altKey) {
      ev.preventDefault(); ev.stopImmediatePropagation(); toggleHelp(true); return;
    }

    // En el buscador, cualquier letra que se escriba sin foco va directo al campo.
    if (isActive("screen-search") && key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey && key !== " ") {
      var input = document.getElementById("kb-edit-input");
      if (input) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        focusSearchInput();
        input.value += key;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  }, true);

  /* --- Botón "atrás" (y "adelante") del mouse --- */
  function isMouseNav(ev) { return ev.button === 3 || ev.button === 4; }
  window.addEventListener("mousedown", function (ev) { if (isMouseNav(ev)) ev.preventDefault(); }, true);
  window.addEventListener("mouseup", function (ev) {
    if (!isMouseNav(ev)) return;
    ev.preventDefault(); ev.stopPropagation();
    if (helpOpen()) { toggleHelp(false); return; }
    if (ev.button === 3) goBack();
  }, true);
  window.addEventListener("auxclick", function (ev) { if (isMouseNav(ev)) ev.preventDefault(); }, true);

  /* --- Observadores --- */
  // Solo se revisan los nodos nuevos (antes se recorría toda la app en cada cambio de foco).
  var pending = false, added = [];
  function refresh() {
    pending = false;
    syncSearchFocus();
    var nodes = added; added = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n.isConnected) continue;
      if (n.matches && n.matches(".focusable[aria-label]:not([title]), button[aria-label]:not([title])")) n.title = n.getAttribute("aria-label");
      addTooltips(n.classList && n.classList.contains("tab-item") && n.parentNode ? n.parentNode : n);
    }
  }
  function schedule(records) {
    if (records) {
      for (var i = 0; i < records.length; i++) {
        var list = records[i].addedNodes;
        for (var j = 0; j < list.length; j++) if (list[j].nodeType === 1) added.push(list[j]);
      }
    }
    if (pending) return;
    pending = true;
    (window.requestAnimationFrame || setTimeout)(refresh, 16);
  }
  function start() {
    var app = document.getElementById("app") || document.body;
    try {
      new MutationObserver(schedule).observe(app, {
        subtree: true, childList: true, attributes: true, attributeFilter: ["class"]
      });
    } catch (_) {}
    addTooltips();
    refresh();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
