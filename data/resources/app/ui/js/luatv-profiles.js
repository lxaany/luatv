/* =========================================================================
   LuaTV — Perfiles.

   Cada perfil tiene su propia lista, historial, avance de reproducción y
   búsquedas recientes. Al cambiar de perfil se guardan esas claves de
   localStorage en el perfil actual, se cargan las del nuevo y se recarga la UI
   (app.js las lee al arrancar).
   - Perfil infantil: el contenido para adultos queda siempre desactivado.
   - PIN opcional (4 dígitos) para entrar a un perfil.
   - "¿Quién está viendo?" al abrir la app si hay más de un perfil, y desde el
     ícono de cuenta de la barra superior.
   ========================================================================= */
(function () {
  "use strict";
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;

  var META = "luatv.profiles";
  var DATA_PREFIX = "luatv.pdata.";
  // Claves que pertenecen a cada perfil
  var KEYS = ["xuper_local_profile_v1", "luatv.progress.v1", "luatv.search.recent"];
  var SHADES = ["#f2f2f2", "#bdbdbd", "#8a8a8a", "#5c5c5c", "#d9d9d9", "#a3a3a3"];

  function meta() {
    var m = K.get(META, null);
    if (!m || !m.list || !m.list.length) {
      m = { active: "p1", list: [{ id: "p1", name: "Principal", shade: 0, kids: false, pin: "" }] };
      K.set(META, m);
    }
    return m;
  }
  function saveMeta(m) { K.set(META, m); }
  function active() { var m = meta(); return m.list.filter(function (p) { return p.id === m.active; })[0] || m.list[0]; }

  function snapshot(id) {
    var d = {};
    KEYS.forEach(function (k) { try { var v = localStorage.getItem(k); if (v != null) d[k] = v; } catch (_) {} });
    try { localStorage.setItem(DATA_PREFIX + id, JSON.stringify(d)); } catch (e) { console.error("[LuaTV] perfil", e); }
  }
  function restore(id) {
    var d = {};
    try { d = JSON.parse(localStorage.getItem(DATA_PREFIX + id) || "{}") || {}; } catch (_) {}
    KEYS.forEach(function (k) {
      try { if (d[k] != null) localStorage.setItem(k, d[k]); else localStorage.removeItem(k); } catch (_) {}
    });
  }

  function switchTo(id) {
    var m = meta();
    if (id === m.active) { closePicker(); return; }
    snapshot(m.active);
    restore(id);
    m.active = id;
    saveMeta(m);
    try { sessionStorage.setItem("luatv.profileChosen", "1"); } catch (_) {}
    location.reload();
  }

  // Perfil infantil: sin contenido para adultos (app.js lo lee de su perfil local)
  function enforceKids() {
    var p = active();
    document.documentElement.classList.toggle("lua-kids", !!(p && p.kids));
    if (!p || !p.kids) return;
    try {
      var raw = JSON.parse(localStorage.getItem("xuper_local_profile_v1") || "null");
      if (raw && raw.adultEnabled) { raw.adultEnabled = false; localStorage.setItem("xuper_local_profile_v1", JSON.stringify(raw)); }
    } catch (_) {}
    var st = window.X;
    if (st && st.adultEnabled) st.adultEnabled = false;
  }
  enforceKids();
  setInterval(enforceKids, 3000);

  function newId() { return "p" + Date.now().toString(36); }
  function initial(name) { return (String(name || "?").trim()[0] || "?").toUpperCase(); }
  function avatar(p, cls) {
    var a = el("div", "lua-avatar " + (cls || ""), initial(p.name));
    a.style.background = SHADES[(p.shade | 0) % SHADES.length];
    var dark = (p.shade | 0) % SHADES.length >= 2 && (p.shade | 0) % SHADES.length <= 3;
    a.style.setProperty("color", dark ? "#fff" : "#0a0a0a", "important");
    a.style.setProperty("-webkit-text-fill-color", dark ? "#fff" : "#0a0a0a", "important");
    if (p.kids) a.appendChild(el("span", "lua-avatar-kids", "Niños"));
    return a;
  }

  /* ---------------------------------------------------------------------
     "¿Quién está viendo?"
     --------------------------------------------------------------------- */
  var picker = null, pinFor = null, pinBuf = "", mutedByPicker = [];
  function openPicker(fromStart) {
    closePicker();
    var m = meta();
    picker = el("div", "lua-picker");
    picker.setAttribute("role", "dialog");
    picker.setAttribute("aria-label", "¿Quién está viendo?");
    picker.appendChild(el("div", "lua-picker-title", "¿Quién está viendo?"));
    var grid = el("div", "lua-picker-grid");
    m.list.forEach(function (p) {
      var card = el("div", "lua-picker-card focusable" + (p.id === m.active ? " is-current" : ""));
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", "Perfil " + p.name + (p.kids ? " (infantil)" : "") + (p.pin ? ", con PIN" : ""));
      card.appendChild(avatar(p, "is-big"));
      var nm = el("div", "lua-picker-name", p.name);
      if (p.pin) { var lk = el("span", "lua-lock"); lk.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'; lk.setAttribute("aria-hidden", "true"); nm.appendChild(lk); }
      card.appendChild(nm);
      card._activate = function () { choose(p); };
      card.addEventListener("click", function (ev) { ev.stopPropagation(); choose(p); });
      grid.appendChild(card);
    });
    picker.appendChild(grid);
    var pin = el("div", "lua-pin");
    pin.innerHTML = '<div class="lua-pin-label"></div><div class="lua-pin-dots"><i></i><i></i><i></i><i></i></div><div class="lua-pin-hint">Escribe el PIN con el teclado · Esc para cancelar</div>';
    picker.appendChild(pin);
    var actions = el("div", "lua-picker-actions");
    actions.appendChild(K.button("Administrar perfiles", "lua-picker-manage", function () {
      closePicker();
      openSettingsPanel();
    }));
    if (!fromStart) actions.appendChild(K.button("Cerrar", "lua-picker-manage", closePicker));
    picker.appendChild(actions);
    (document.getElementById("app") || document.body).appendChild(picker);
    document.body.classList.add("lua-picker-open");
    // Silenciar lo que esté sonando mientras se elige
    mutedByPicker = [];
    Array.prototype.forEach.call(document.querySelectorAll("video"), function (v) { if (!v.muted) { v.muted = true; mutedByPicker.push(v); } });
    var cur = picker.querySelector(".lua-picker-card.is-current") || picker.querySelector(".lua-picker-card");
    focus(cur);
  }
  function closePicker() {
    if (picker) picker.remove();
    picker = null; pinFor = null; pinBuf = "";
    document.body.classList.remove("lua-picker-open");
    mutedByPicker.forEach(function (v) { v.muted = false; });
    mutedByPicker = [];
  }
  function focus(n) {
    if (!n || !picker) return;
    var c = picker.querySelectorAll(".is-focused");
    for (var i = 0; i < c.length; i++) c[i].classList.remove("is-focused");
    n.classList.add("is-focused");
  }
  function choose(p) {
    if (p.pin && p.id !== meta().active) {
      pinFor = p; pinBuf = "";
      picker.classList.add("is-pin");
      picker.querySelector(".lua-pin-label").textContent = "PIN de " + p.name;
      paintPin();
      return;
    }
    try { sessionStorage.setItem("luatv.profileChosen", "1"); } catch (_) {}
    switchTo(p.id);
  }
  function paintPin(bad) {
    var dots = picker.querySelectorAll(".lua-pin-dots i");
    for (var i = 0; i < dots.length; i++) dots[i].classList.toggle("is-on", i < pinBuf.length);
    picker.classList.toggle("is-bad", !!bad);
  }

  window.addEventListener("keydown", function (ev) {
    if (!picker) return;
    if (pinFor) {
      if (/^[0-9]$/.test(ev.key)) {
        pinBuf += ev.key; paintPin();
        if (pinBuf.length === 4) {
          if (pinBuf === pinFor.pin) { var id = pinFor.id; pinFor = null; switchTo(id); }
          else { pinBuf = ""; setTimeout(function () { if (picker) paintPin(true); }, 120); }
        }
      } else if (ev.key === "Backspace") { pinBuf = pinBuf.slice(0, -1); paintPin(); }
      else if (ev.key === "Escape") { pinFor = null; pinBuf = ""; picker.classList.remove("is-pin", "is-bad"); }
      ev.preventDefault(); ev.stopImmediatePropagation();
      return;
    }
    var items = Array.prototype.slice.call(picker.querySelectorAll(".lua-picker-card, .lua-picker-manage"));
    var cur = picker.querySelector(".is-focused");
    var i = items.indexOf(cur);
    var cards = picker.querySelectorAll(".lua-picker-card").length;
    if (ev.key === "ArrowRight") focus(items[Math.min(items.length - 1, i + 1)]);
    else if (ev.key === "ArrowLeft") focus(items[Math.max(0, i - 1)]);
    else if (ev.key === "ArrowDown") focus(items[i < cards ? cards : Math.min(items.length - 1, i + 1)]);
    else if (ev.key === "ArrowUp") focus(items[i >= cards ? 0 : i]);
    else if (ev.key === "Enter" || ev.key === " ") { if (cur && cur._activate) cur._activate(); }
    else if (ev.key === "Escape") { if (sessionStorage.getItem("luatv.profileChosen") || meta().list.length < 2) closePicker(); else { try { sessionStorage.setItem("luatv.profileChosen", "1"); } catch (_) {} closePicker(); } }
    else return;
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  document.addEventListener("mouseover", function (ev) {
    if (!picker || pinFor) return;
    var c = ev.target.closest && ev.target.closest(".lua-picker-card, .lua-picker-manage");
    if (c && picker.contains(c)) focus(c);
  }, true);

  function openSettingsPanel() {
    // "Mi cuenta" abre Ajustes (app.js); después se elige el panel de perfiles
    var pick = function () {
      var items = document.querySelectorAll("#settings-menu .focusable");
      for (var i = 0; i < items.length; i++) if (/Perfiles/.test(items[i].textContent)) { (items[i]._activate || items[i].click).call(items[i]); return true; }
      return false;
    };
    var scr = document.getElementById("screen-settings");
    if (scr && scr.classList.contains("is-active")) { pick(); return; }
    var acc = document.querySelector(".notify-item.personal");
    if (acc && acc._activate) acc._activate();
    var n = 0;
    (function retry() { if (!pick() && n++ < 10) setTimeout(retry, 150); })();
  }

  // Avatar del perfil activo en la barra superior (al lado de "Mi cuenta", que abre Ajustes)
  function hookNavbar() {
    var acc = document.querySelector(".notify-item.personal");
    if (!acc || document.querySelector(".lua-profile-switch")) return;
    var p = active();
    var b = el("div", "lua-profile-switch focusable");
    b.setAttribute("role", "button");
    b.setAttribute("aria-label", "Cambiar de perfil (" + p.name + ")");
    b.appendChild(avatar(p, "is-nav"));
    b._activate = function () { openPicker(false); };
    b.addEventListener("click", function (ev) { ev.stopPropagation(); openPicker(false); });
    acc.parentNode.insertBefore(b, acc.nextSibling);
  }

  /* ---------------------------------------------------------------------
     Panel de Ajustes
     --------------------------------------------------------------------- */
  K.panel("profiles",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c.5-4 2.8-6 6-6s5.5 2 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14c2.6 0 4.4 1.6 5 5"/></svg>',
    function () {
      var panel = K.basePanel("Perfiles",
        "Cada perfil tiene su propia lista, historial, avance de “Seguir viendo” y búsquedas recientes. " +
        "Los perfiles infantiles no muestran contenido para adultos.");
      var listCard = K.card("Perfiles de esta PC");
      var listBox = el("div", "lua-prof-list");
      listCard.appendChild(listBox);
      panel.appendChild(listCard);

      var addCard = K.card("Nuevo perfil");
      var row = el("div", "lua-row");
      var nameIn = K.input("Nombre del perfil", "", { onEnter: function () { add(); } });
      var kidsNew = false;
      var kidsRow = K.toggle("Perfil infantil", "Sin contenido para adultos", function () { return kidsNew; }, function (v) { kidsNew = v; });
      var st = K.status();
      function add() {
        var n = (nameIn.value || "").trim().slice(0, 24);
        if (!n) { st.set("Escribe un nombre para el perfil.", "error"); return; }
        var m = meta();
        if (m.list.length >= 8) { st.set("Se pueden tener hasta 8 perfiles.", "error"); return; }
        m.list.push({ id: newId(), name: n, shade: m.list.length % SHADES.length, kids: kidsNew, pin: "" });
        saveMeta(m);
        nameIn.value = ""; kidsNew = false; kidsRow._paint();
        st.set("Perfil “" + n + "” creado. Elígelo en la lista para usarlo.", "ok");
        paint();
      }
      row.appendChild(nameIn);
      row.appendChild(K.button("Crear perfil", "lua-btn-primary", add));
      addCard.appendChild(row);
      addCard.appendChild(kidsRow);
      addCard.appendChild(st);
      panel.appendChild(addCard);

      var optCard = K.card("Al abrir LuaTV");
      optCard.appendChild(K.toggle("Preguntar quién está viendo", "Si hay más de un perfil", function () { return K.get("luatv.profiles.ask", true) !== false; }, function (v) { K.set("luatv.profiles.ask", v); }));
      panel.appendChild(optCard);

      function paint() {
        var m = meta();
        listBox.innerHTML = "";
        m.list.forEach(function (p) {
          var r = el("div", "lua-prof-row" + (p.id === m.active ? " is-active" : ""));
          r.appendChild(avatar(p));
          var info = el("div", "lua-prof-info");
          info.appendChild(el("div", "lua-prof-name", p.name));
          info.appendChild(el("div", "lua-prof-desc", [p.id === m.active ? "En uso" : "", p.kids ? "Infantil" : "", p.pin ? "Con PIN" : ""].filter(Boolean).join(" · ") || "—"));
          r.appendChild(info);
          var acts = el("div", "lua-row lua-prof-acts");
          if (p.id !== m.active) acts.appendChild(K.button("Usar", "lua-btn-primary", function () { choose2(p); }));
          acts.appendChild(K.button("Renombrar", "", function () {
            // Se usa el campo de "Nuevo perfil" para escribir el nombre
            nameIn.value = p.name; st.set("Escribe el nombre nuevo y toca “Guardar nombre”.", "");
            renameTarget = p.id; pinTarget = null; savePin.style.display = "none"; saveName.style.display = "";
            try { nameIn.focus(); } catch (_) {}
          }));
          acts.appendChild(K.button(p.kids ? "Quitar infantil" : "Hacer infantil", "", function () {
            var mm = meta(); mm.list.forEach(function (x) { if (x.id === p.id) x.kids = !x.kids; }); saveMeta(mm); enforceKids(); paint();
          }));
          acts.appendChild(K.button(p.pin ? "Quitar PIN" : "Poner PIN", "", function () {
            if (p.pin) { var mm = meta(); mm.list.forEach(function (x) { if (x.id === p.id) x.pin = ""; }); saveMeta(mm); paint(); return; }
            pinTarget = p.id; renameTarget = null; saveName.style.display = "none"; nameIn.value = ""; nameIn.placeholder = "PIN de 4 números para " + p.name;
            st.set("Escribe 4 números en el campo y toca “Guardar PIN”.", ""); savePin.style.display = "";
            try { nameIn.focus(); } catch (_) {}
          }));
          if (m.list.length > 1 && p.id !== m.active) acts.appendChild(K.button("Eliminar", "lua-btn-ghost", function (b) {
            if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "¿Seguro? Tocá de nuevo"; return; }
            var mm = meta(); mm.list = mm.list.filter(function (x) { return x.id !== p.id; }); saveMeta(mm);
            try { localStorage.removeItem(DATA_PREFIX + p.id); } catch (_) {}
            st.set("Perfil “" + p.name + "” eliminado.", "ok"); paint();
          }));
          r.appendChild(acts);
          listBox.appendChild(r);
        });
      }
      var renameTarget = null, pinTarget = null;
      var saveName = K.button("Guardar nombre", "", function () {
        var n = (nameIn.value || "").trim().slice(0, 24);
        if (!n || !renameTarget) return;
        var mm = meta(); mm.list.forEach(function (x) { if (x.id === renameTarget) x.name = n; }); saveMeta(mm);
        renameTarget = null; nameIn.value = ""; saveName.style.display = "none"; st.set("Nombre guardado.", "ok"); paint();
      });
      var savePin = K.button("Guardar PIN", "", function () {
        var v = (nameIn.value || "").trim();
        if (!/^\d{4}$/.test(v)) { st.set("El PIN tiene que tener 4 números.", "error"); return; }
        var mm = meta(); mm.list.forEach(function (x) { if (x.id === pinTarget) x.pin = v; }); saveMeta(mm);
        pinTarget = null; nameIn.value = ""; nameIn.placeholder = "Nombre del perfil"; savePin.style.display = "none"; st.set("PIN guardado.", "ok"); paint();
      });
      saveName.style.display = "none"; savePin.style.display = "none";
      row.appendChild(saveName); row.appendChild(savePin);
      function choose2(p) {
        if (p.pin) { openPicker(false); choose(p); return; }
        switchTo(p.id);
      }
      paint();
      K.onShow(panel, paint);
      return panel;
    });

  /* ---------------------------------------------------------------------
     Arranque
     --------------------------------------------------------------------- */
  function start() {
    hookNavbar();
    var m = meta();
    var chosen = false;
    try { chosen = !!sessionStorage.getItem("luatv.profileChosen"); } catch (_) {}
    if (m.list.length > 1 && !chosen && K.get("luatv.profiles.ask", true) !== false) {
      setTimeout(function () { openPicker(true); }, 600);
    }
  }
  var tries = 0;
  (function wait() {
    if (document.querySelector(".notify-item.personal") || tries++ > 40) start();
    else setTimeout(wait, 250);
  })();

  window.LuaProfiles = { active: active, list: function () { return meta().list.slice(); }, open: function () { openPicker(false); }, switchTo: switchTo };
})();
