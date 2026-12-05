"use strict";
/* LuaTV — aplica una actualización ya descargada (ver app-update.js).
   Corre con ELECTRON_RUN_AS_NODE=1, desde la carpeta de datos, después de que
   LuaTV se cierra: app → app.old, app.update → app. Si algo falla vuelve a dejar
   la carpeta original. La copia app.old la borra la versión nueva al arrancar. */
const fs = require("fs");
const { spawn } = require("child_process");

const job = JSON.parse(Buffer.from(process.argv[2] || "", "base64").toString("utf8"));
function log(msg) {
  try { fs.appendFileSync(job.log, new Date().toISOString() + " " + msg + "\n"); } catch (_) {}
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function retry(what, fn, tries) {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= tries) throw new Error(what + ": " + e.message);
      await sleep(500);
    }
  }
}
function relaunch() {
  if (!job.relaunch) return;
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    spawn(job.relaunch.exe, job.relaunch.args || [], { cwd: job.relaunch.cwd, env, detached: true, stdio: "ignore" }).unref();
  } catch (e) { log("no se pudo abrir LuaTV: " + e.message); }
}

(async () => {
  log("actualizando a " + job.version);
  // Esperar a que LuaTV termine (hasta 60 s).
  for (let i = 0; i < 300 && alive(job.pid); i++) await sleep(200);
  if (alive(job.pid)) { log("LuaTV sigue abierto: se intenta en el próximo inicio"); return; }
  await sleep(300);
  let moved = false;
  try {
    if (fs.existsSync(job.oldDir)) await retry("borrar copia anterior", () => fs.rmSync(job.oldDir, { recursive: true, force: true }), 10);
    // ffmpeg o el antivirus pueden tener archivos abiertos un momento: se reintenta ~30 s.
    await retry("mover la versión actual", () => fs.renameSync(job.appDir, job.oldDir), 60);
    moved = true;
    await retry("poner la versión nueva", () => fs.renameSync(job.newDir, job.appDir), 20);
    log("listo: " + job.version);
  } catch (e) {
    log("error: " + e.message);
    if (moved && !fs.existsSync(job.appDir)) {
      try { fs.renameSync(job.oldDir, job.appDir); log("se restauró la versión anterior"); }
      catch (e2) { log("no se pudo restaurar: " + e2.message + " (la versión anterior está en " + job.oldDir + ")"); }
    }
  }
  relaunch();
})();
