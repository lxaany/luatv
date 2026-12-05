/* =========================================================================
   LuaTV — versión y actualizaciones (interfaz).

   - Muestra la versión de LuaTV (package.json → luatvVersion) en la pantalla
     de inicio y en Ajustes.
   - Al abrir la app y cada 6 h consulta si hay un release nuevo en GitHub
     (xuperDesktopInfo.updates → app-update.js en el proceso principal).
       · Sin actualización automática: aviso con las novedades y tres opciones:
         Actualizar ahora (se descarga y se instala al reiniciar), Ir a GitHub o
         Más tarde (no vuelve a avisar hasta el próximo inicio).
       · Con actualización automática (luatv.autoUpdate): no avisa; descarga en
         segundo plano y la versión nueva se instala al cerrar o reiniciar LuaTV.
     Si la versión nueva no se puede instalar desde la app (cambia el motor o no
     hay permiso de escritura), se avisa siempre y se manda a GitHub.
   - Panel de Ajustes "updates" (grupo Sistema).
   ========================================================================= */
(function () {
  "use strict";
  var info = window.xuperDesktopInfo || {};
  var api = info.updates;
  var VERSION = info.luatvVersion || "";
  var AUTO_KEY = "luatv.autoUpdate";
  var RELEASES = "https://github.com/lxaany/luatv/releases";
  var CHECK_EVERY = 6 * 3600e3;

  function K() { return window.LuaKit; }
  function auto() { try { return localStorage.getItem(AUTO_KEY) === "1"; } catch (_) { return false; } }
  function setAuto(on) { try { localStorage.setItem(AUTO_KEY, on ? "1" : "0"); } catch (_) {} }

  // ---------- versión en la pantalla de bienvenida ----------
  function paintVersion() {
    var v = document.querySelector(".welcome-version");
    if (v && VERSION) v.textContent = "PC EDITION · v" + VERSION;
  }
  paintVersion();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", paintVersion);
  window.LuaVersion = VERSION;

  if (!api) return;

  var last = null;          // último resultado de check()
  var dismissed = "";       // versión para la que se eligió "Más tarde" en esta sesión
  var listeners = [];
  function emit() { listeners.forEach(function (fn) { try { fn(); } catch (_) {} }); }

  function check() {
    return api.check().then(function (r) { last = r; emit(); return r; }, function (e) {
      last = { ok: false, error: e && e.message || String(e), currentVersion: VERSION };
      emit();
      return last;
    });
  }
  function download() { return api.download().then(function (s) { emit(); watch(); return s; }); }

  var watchTimer = 0;
  function watch() {
    clearTimeout(watchTimer);
    api.status().then(function (s) {
      emit();
      if (s && (s.state === "downloading" || s.state === "installing")) watchTimer = setTimeout(watch, 400);
    }, function () {});
  }

  /** Decide qué hacer con un resultado: descargar en silencio, avisar o nada. */
  function handle(r, fromUser) {
    if (!r || !r.ok || !r.updateAvailable) return;
    if (r.pending === r.latestVersion) return;                 // ya está descargada
    if (r.canAuto && auto()) { download(); return; }             // automática: sin avisos
    if (!fromUser && dismissed === r.latestVersion) return;
    showDialog(r);
  }

  // ---------- aviso (usa el diálogo de actualización de app.js) ----------
  function notesInto(box, md) {
    box.textContent = "";
    var lines = String(md || "").replace(/\r/g, "").split("\n");
    var any = false;
    lines.forEach(function (raw, i) {
      var l = raw.replace(/<[^>]+>/g, "").replace(/\*\*|`/g, "").trim();
      // encabezado de una tabla (la línea siguiente es |---|---|): no se muestra
      if (/^\|/.test(l) && /^\|?\s*:?-{3,}/.test(String(lines[i + 1] || "").trim())) return;
      if (!l || /^\|?\s*-{3,}/.test(l) || /^>/.test(l)) return;
      var div = document.createElement("div");
      if (/^#{1,4}\s/.test(l)) { div.className = "lua-upd-h"; div.textContent = l.replace(/^#+\s*/, ""); }
      else if (/^\|/.test(l)) {
        var c = l.split("|").map(function (x) { return x.trim(); }).filter(Boolean);
        if (c.length < 2) return;
        div.className = "lua-upd-li";
        div.textContent = c[0] + ": " + c.slice(1).join(" → ");
      } else if (/^[-*]\s/.test(l)) { div.className = "lua-upd-li"; div.textContent = l.replace(/^[-*]\s*/, ""); }
      else { div.className = "lua-upd-p"; div.textContent = l; }
      box.appendChild(div); any = true;
    });
    if (!any) box.textContent = "Mejoras y correcciones.";
  }

  var dlgPoll = 0;
  function showDialog(r) {
    var dlg = document.getElementById("dialog-update");
    if (!dlg) return;
    // No interrumpir una película o un canal en pantalla completa: se espera a que salga.
    if (K() && K().playerActive()) { setTimeout(function () { showDialog(r); }, 5000); return; }
    var $ = function (id) { return document.getElementById(id); };
    dlg.classList.add("lua-upd");
    var badge = dlg.querySelector(".du-badge");
    if (badge) badge.textContent = "ACTUALIZACIÓN DISPONIBLE";
    $("du-title").textContent = "LuaTV " + r.latestVersion;
    $("du-version-subtitle").textContent = "Tienes la versión " + (r.currentVersion || VERSION);
    var sec = dlg.querySelector(".du-section-title");
    if (sec) sec.textContent = "Novedades";
    notesInto($("du-changelog"), r.notes);
    var stBox = $("du-status-container"), bar = $("du-progress-bar"), stText = $("du-status-text"), stSub = $("du-status-subtext");
    var foot = $("du-footer-actions");

    function btn(label, primary, fn) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "du-btn focusable " + (primary ? "du-btn-primary" : "du-btn-secondary");
      b.textContent = label;
      b._activate = fn;
      b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
      return b;
    }
    function buttons(list) {
      foot.textContent = "";
      list.forEach(function (b) { foot.appendChild(b); });
      var first = list[0];
      if (first && window.DialogManager && window.DialogManager.isOpen("luaUpdate")) {
        window.DialogManager.open("luaUpdate", dlg, { initialFocus: first });
      }
      return first;
    }
    function close() {
      clearTimeout(dlgPoll);
      if (window.DialogManager && window.DialogManager.isOpen("luaUpdate")) window.DialogManager.close("luaUpdate");
      else dlg.classList.remove("is-active");
    }
    function github() { window.open(r.pageUrl || RELEASES, "_blank"); close(); }
    function later() { dismissed = r.latestVersion; close(); }
    function message(text, sub, pct) {
      stBox.style.display = "block";
      stText.textContent = text;
      stSub.textContent = sub || "";
      bar.parentNode.style.display = pct == null ? "none" : "";
      if (pct != null) bar.style.width = Math.max(3, pct) + "%";
    }
    function ready(v) {
      message("Listo: LuaTV " + v + " se instalará al reiniciar.", "Si prefieres seguir ahora, se instala sola la próxima vez que cierres LuaTV.", 100);
      buttons([btn("Reiniciar ahora", true, function () { api.restart(); }), btn("Después", false, close)]);
    }
    function failed(err) {
      message("No se pudo actualizar desde la app.", (err || "") + ". Puedes descargarla desde GitHub.", null);
      buttons([btn("Ir a GitHub", true, github), btn("Cerrar", false, close)]);
    }
    function poll() {
      api.status().then(function (s) {
        emit();
        if (s.state === "ready") return ready(s.version || r.latestVersion);
        if (s.state === "error") return failed(s.error);
        message(s.state === "installing" ? "Preparando la versión nueva…" : "Descargando LuaTV " + r.latestVersion + "…",
          "Puedes cerrar este aviso y seguir usando LuaTV mientras tanto.", s.percent || 0);
        dlgPoll = setTimeout(poll, 400);
      }, function (e) { failed(e && e.message); });
    }
    function start() {
      message("Descargando LuaTV " + r.latestVersion + "…", "Puedes cerrar este aviso y seguir usando LuaTV mientras tanto.", 0);
      buttons([btn("Seguir usando LuaTV", true, close)]);
      api.download().then(poll, function (e) { failed(e && e.message); });
    }

    stBox.style.display = "none";
    var list;
    if (r.pending === r.latestVersion) { list = null; }
    else if (r.canAuto) list = [btn("Actualizar ahora", true, start), btn("Ir a GitHub", false, github), btn("Más tarde", false, later)];
    else {
      message(r.autoBlockedReason === "runtime"
        ? "Esta versión cambia el motor de LuaTV y hay que descargarla completa."
        : "LuaTV no tiene permiso para escribir en su carpeta.", "Descárgala desde GitHub y reemplaza la carpeta de LuaTV: tus datos se conservan.", null);
      list = [btn("Ir a GitHub", true, github), btn("Más tarde", false, later)];
    }
    foot.textContent = "";
    if (list) list.forEach(function (b) { foot.appendChild(b); });
    var focus = list ? list[0] : null;
    if (window.DialogManager) {
      window.DialogManager.open("luaUpdate", dlg, {
        initialFocus: focus,
        onClose: function () { clearTimeout(dlgPoll); dlg.classList.remove("is-active"); }
      });
    } else dlg.classList.add("is-active");
    if (!list) ready(r.pending);
  }

  // ---------- consultas automáticas ----------
  function scheduled() { check().then(function (r) { handle(r, false); }); }
  setTimeout(scheduled, 12000);
  setInterval(scheduled, CHECK_EVERY);

  // ---------- panel de Ajustes ----------
  function registerPanel() {
    if (!K()) return setTimeout(registerPanel, 50);
    K().panel("updates",
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/><path d="M12 8v5l3 2"/></svg>',
      function () {
        var kit = K(), el = kit.el;
        var panel = kit.basePanel("Actualizaciones", "Versiones nuevas de LuaTV publicadas en GitHub.");

        var c1 = kit.card("Versión instalada");
        var ver = el("div", "lua-upd-ver", "LuaTV " + (VERSION || "?"));
        c1.appendChild(ver);
        var st = kit.status();
        c1.appendChild(st);
        var row = el("div", "lua-row");
        var bCheck = kit.button("Buscar actualizaciones", "lua-btn-primary", function () {
          st.set("Consultando GitHub…");
          check().then(function (r) { paint(); handle(r, true); });
        });
        var bRestart = kit.button("Reiniciar e instalar", "lua-btn-primary", function () { api.restart(); });
        var bGit = kit.button("Ver versiones en GitHub", "", function () { window.open(RELEASES, "_blank"); });
        row.appendChild(bCheck); row.appendChild(bRestart); row.appendChild(bGit);
        c1.appendChild(row);
        panel.appendChild(c1);

        var c2 = kit.card("Automática");
        c2.appendChild(kit.toggle("Actualización automática",
          "Descarga las versiones nuevas en segundo plano, sin avisos, y las instala la próxima vez que se cierre o reinicie LuaTV.",
          auto, function (v) {
            setAuto(v);
            if (v && last && last.ok && last.updateAvailable && last.canAuto && last.pending !== last.latestVersion) download();
            paint();
          }));
        panel.appendChild(c2);

        var stPoll = 0;
        function paint() {
          bRestart.style.display = "none";
          api.status().then(function (s) {
            clearTimeout(stPoll);
            if (s.state === "ready") {
              st.set("LuaTV " + s.version + " está lista: se instalará al reiniciar.", "ok");
              bRestart.style.display = "";
              return;
            }
            if (s.state === "downloading" || s.state === "installing") {
              st.set((s.state === "installing" ? "Preparando " : "Descargando ") + "LuaTV " + s.version + "… " + (s.percent || 0) + " %");
              stPoll = setTimeout(paint, 500);
              return;
            }
            if (s.state === "error") { st.set("No se pudo actualizar: " + s.error + ".", "error"); return; }
            var r = last;
            if (!r) st.set("");
            else if (!r.ok) st.set(r.notFound ? "Todavía no hay versiones publicadas que se puedan instalar desde la app." : "No se pudo consultar GitHub: " + r.error + ".", r.notFound ? "" : "error");
            else if (r.updateAvailable) st.set("Hay una versión nueva: LuaTV " + r.latestVersion + (r.canAuto ? "." : " (descárgala desde GitHub)."), "ok");
            else st.set("Tienes la versión más reciente.", "ok");
          }, function () {});
        }
        listeners.push(function () { if (panel.isConnected) paint(); });
        kit.onShow(panel, paint);
        paint();
        return panel;
      });
  }
  registerPanel();

  window.LuaUpdate = { check: check, status: function () { return api.status(); }, version: VERSION };
})();
