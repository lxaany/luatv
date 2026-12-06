"use strict";
const { app, BrowserWindow, dialog, shell, ipcMain, screen, session, Tray, Menu, nativeImage } = require("electron");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const IS_WIN = process.platform === "win32";
// Ícono de la ventana y la bandeja: .ico en Windows, PNG en Linux.
const APP_ICON = IS_WIN ? path.join(__dirname, "build", "icon.ico") : path.join(__dirname, "ui", "images", "brand", "luatv-icon-256.png");

// Carpeta de datos del usuario: %APPDATA%LuaTV. La primera vez se copian los datos de la
// versión anterior ("Super TV") para conservar favoritos, historial y ajustes.
(function migrateUserData() {
  try {
    const appData = app.getPath("appData");
    const target = path.join(appData, "LuaTV");
    const legacy = path.join(appData, "Super TV");
    if (fs.existsSync(legacy) && !fs.existsSync(path.join(target, "Local Storage"))) {
      const skip = /^(Cache|Code Cache|GPUCache|DawnCache|DawnGraphiteCache|DawnWebGPUCache|GrShaderCache|ShaderCache|Crashpad|image-cache)$/i;
      fs.cpSync(legacy, target, { recursive: true, force: false, errorOnExist: false, filter: (src) => !skip.test(path.basename(src)) });
    }
    app.setPath("userData", target);
  } catch (_) {}
})();

const imageCache = require("./image-cache");
const appUpdate = require("./app-update");
const LUATV_VERSION = appUpdate.currentVersion();
imageCache.registerScheme();

const VALID_VIDEO_PROFILES = ["auto", "nvidia", "amd_intel", "opengl", "low_end"];
const gpuProfilePath = path.join(app.getPath("userData"), "gpu-profile.json");
function readVideoProfile() {
  try {
    const raw = JSON.parse(fs.readFileSync(gpuProfilePath, "utf8"));
    const p = String(raw && raw.profile || "auto").trim();
    if (VALID_VIDEO_PROFILES.includes(p)) return p;
  } catch (_) {}
  // antes el predeterminado en Windows era "nvidia" (sin decodificación por hardware, ni siquiera
  // para H.264, y sin la mejora de imagen del driver). Los HEVC se siguen recodificando a H.264
  // salvo que se active "luatv.hevcHw" (desktop-controls.js).
  return "auto";
}
function writeVideoProfile(profile) {
  const safe = VALID_VIDEO_PROFILES.includes(profile) ? profile : "auto";
  try {
    fs.mkdirSync(path.dirname(gpuProfilePath), { recursive: true });
    fs.writeFileSync(gpuProfilePath, JSON.stringify({ profile: safe, updatedAt: Date.now() }, null, 2), "utf8");
  } catch (_) {}
  return safe;
}

const activeVideoProfile = readVideoProfile();
if (!IS_WIN) {
  // Linux: no hay Direct3D (ANGLE d3d11). Se deja que Chromium elija el backend.
  if (activeVideoProfile === "low_end") {
    app.commandLine.appendSwitch("disable-accelerated-video-decode");
    app.commandLine.appendSwitch("disable-gpu-vsync");
    app.commandLine.appendSwitch("use-angle", "swiftshader");
  } else if (activeVideoProfile === "nvidia") {
    app.commandLine.appendSwitch("disable-accelerated-video-decode");
  } else if (activeVideoProfile === "opengl") {
    app.commandLine.appendSwitch("use-angle", "gl");
  }
} else if (activeVideoProfile === "nvidia") {
  app.commandLine.appendSwitch("use-angle", "d3d11");
  app.commandLine.appendSwitch("enable-gpu-compositing");
  // v2.1.0 del proyecto original: el decodificador por hardware de NVIDIA mostraba
  // bloques y colores corruptos en HEVC/H.265; se decodifica por software.
  app.commandLine.appendSwitch("disable-accelerated-video-decode");
} else if (activeVideoProfile === "amd_intel") {
  app.commandLine.appendSwitch("use-angle", "d3d11");
  app.commandLine.appendSwitch("enable-gpu-compositing");
  app.commandLine.appendSwitch("enable-accelerated-video-decode");
  app.commandLine.appendSwitch("enable-features", "D3D11VideoDecoder");
} else if (activeVideoProfile === "opengl") {
  app.commandLine.appendSwitch("use-angle", "gl");
  app.commandLine.appendSwitch("enable-gpu-compositing");
  app.commandLine.appendSwitch("enable-accelerated-video-decode");
} else if (activeVideoProfile === "low_end") {
  app.commandLine.appendSwitch("disable-accelerated-video-decode");
  app.commandLine.appendSwitch("disable-gpu-vsync");
  app.commandLine.appendSwitch("use-angle", "swiftshader");
} else {
  app.commandLine.appendSwitch("use-angle", "d3d11");
  app.commandLine.appendSwitch("enable-gpu-compositing");
  app.commandLine.appendSwitch("enable-accelerated-video-decode");
  app.commandLine.appendSwitch("enable-features", "D3D11VideoDecoder,MediaFoundationVideoDecoder");
}
app.commandLine.appendSwitch("disk-cache-size", "268435456");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  let mainWindow = null;
  let desktopService = null;
  let quitting = false;
  let dlnaController = null;
  let tray = null;
  const userDataDir = app.getPath("userData");
  fs.mkdirSync(userDataDir, { recursive: true });
  const logPath = path.join(userDataDir, "desktop.log");
  const windowConfigPath = path.join(userDataDir, "window-settings.json");
  let windowSaveTimer = null;

  function readWindowConfig() {
    try {
      const value = JSON.parse(fs.readFileSync(windowConfigPath, "utf8"));
      return {
        width: Number(value.width) || 1600,
        height: Number(value.height) || 900,
        maximized: value.maximized !== false,
        closeToTray: value.closeToTray === true
      };
    } catch (_) {
      return { width: 1600, height: 900, maximized: true };
    }
  }
  let windowConfig = readWindowConfig();
  function saveWindowConfig(patch) {
    windowConfig = Object.assign({}, windowConfig, patch || {});
    try { fs.writeFileSync(windowConfigPath, JSON.stringify(windowConfig, null, 2), "utf8"); }
    catch (e) { log("No se pudo guardar ventana:", e.message); }
  }
  function saveCurrentWindowBounds() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    const bounds = mainWindow.getBounds();
    saveWindowConfig({ width: bounds.width, height: bounds.height, maximized: false });
  }
  function log() {
    const line = "[LuaTV-PC] " + Array.from(arguments).map(x => String(x && x.stack || x)).join(" ") + "\n";
    try { fs.appendFile(logPath, line, "utf8", () => {}); } catch (_) {}
    try { console.log(line.trim()); } catch (_) {}
  }

  process.env.XUPER_USERDATA_DIR = userDataDir;
  process.env.XUPER_SERVICE_PORT = process.env.XUPER_SERVICE_PORT || "8915";
  process.env.XUPER_RELAY_PORT = process.env.XUPER_RELAY_PORT || "8795";
  // Token secreto por sesión: la API local solo acepta pedidos que lo traigan.
  // Electron lo agrega automáticamente a los pedidos de la app; un sitio web abierto
  // en el navegador no lo conoce, así que no puede usar la API.
  const API_TOKEN = crypto.randomBytes(32).toString("hex");
  process.env.XUPER_API_TOKEN = API_TOKEN;
  // Solo la página de LuaTV recibe el token: no los iframes (tráileres de YouTube) ni otras páginas.
  function fromLuaTVPage(details) {
    try { if (details.frame && details.frame.parent) return false; } catch (_) { return false; }
    if (details.referrer && !/^file:/i.test(details.referrer)) return false;
    if (typeof details.webContentsId === "number") {
      if (!mainWindow || mainWindow.isDestroyed() || details.webContentsId !== mainWindow.webContents.id) return false;
    }
    return true;
  }
  // Permisos: LuaTV solo necesita pantalla completa y copiar al portapapeles. Electron concede
  // todo por defecto (cámara, micrófono, ubicación, notificaciones...), así que se rechaza el resto.
  const ALLOWED_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write"]);
  function installPermissionPolicy() {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const ok = ALLOWED_PERMISSIONS.has(permission) && /^file:/i.test(String(details && details.requestingUrl || "")) && !(details && details.isMainFrame === false);
      if (!ok) log("permiso rechazado: " + permission);
      callback(ok);
    });
    ses.setPermissionCheckHandler((_wc, permission, origin, details) => {
      const from = String(origin || (details && details.requestingUrl) || "");
      return ALLOWED_PERMISSIONS.has(permission) && /^file:/i.test(from);
    });
  }
  function installApiTokenHeader() {
    const port = process.env.XUPER_SERVICE_PORT;
    const relayPort = process.env.XUPER_RELAY_PORT;
    const filter = { urls: ["http://127.0.0.1/*", "http://localhost/*", "https://www.youtube-nocookie.com/*", "https://www.youtube.com/*"] };
    session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
      if (/^https:\/\/www\.youtube(-nocookie)?\.com\//.test(details.url)) {
        const h = Object.assign({}, details.requestHeaders);
        if (!h.Referer && !h.referer) h.Referer = "https://www.youtube-nocookie.com/";
        return callback({ requestHeaders: h });
      }
      let samePort = false;
      try { const p = new URL(details.url).port; samePort = p === String(port) || p === String(relayPort); } catch (_) {}
      if (!samePort || !fromLuaTVPage(details)) return callback({ requestHeaders: details.requestHeaders });
      const headers = Object.assign({}, details.requestHeaders, { "X-Xuper-Token": API_TOKEN });
      callback({ requestHeaders: headers });
    });
  }
  if (!process.env.XUPER_FFMPEG_PATH) {
    try {
      const ffmpegPath = require("ffmpeg-static");
      if (ffmpegPath && fs.existsSync(ffmpegPath)) process.env.XUPER_FFMPEG_PATH = ffmpegPath;
    } catch (_) {}
  }
  process.on("uncaughtException", err => log("uncaughtException", err));
  process.on("unhandledRejection", err => log("unhandledRejection", err));

  // Si otro programa (por ejemplo la app original de XuperTV) ya ocupa el puerto de la API,
  // se busca uno libre en vez de fallar. La UI lo recibe por el preload.
  function portIsFree(port) {
    return new Promise(resolve => {
      const srv = net.createServer();
      srv.once("error", () => resolve(false));
      srv.once("listening", () => srv.close(() => resolve(true)));
      srv.listen(port, "127.0.0.1");
    });
  }
  async function pickPort(preferred, avoid) {
    for (let p = preferred; p < preferred + 40; p++) {
      if (avoid.includes(p)) continue;
      if (await portIsFree(p)) return p;
    }
    return 0;
  }
  async function chooseServicePorts() {
    const wanted = Number(process.env.XUPER_SERVICE_PORT) || 8915;
    const port = await pickPort(wanted, []);
    if (!port) throw new Error("No hay ningún puerto libre entre " + wanted + " y " + (wanted + 39) + " para el servicio local.");
    if (port !== wanted) log("puerto " + wanted + " ocupado; se usa " + port);
    process.env.XUPER_SERVICE_PORT = String(port);
    const relayWanted = Number(process.env.XUPER_RELAY_PORT) || 8795;
    const relay = await pickPort(relayWanted, [port]);
    if (relay && relay !== relayWanted) {
      // El relay de ffmpeg tiene el puerto fijo en partes de la UI: solo se avisa en el log.
      log("puerto del relay " + relayWanted + " ocupado; el Modo Fluido puede no funcionar");
    }
  }
  function startupErrorText(err) {
    const msg = String(err && err.message || err);
    if (err && (err.code === "MODULE_NOT_FOUND" || err.code === "ENOENT") || /Cannot find module|no such file/i.test(msg)) {
      return {
        message: "Faltan archivos de LuaTV.",
        detail: "Vuelve a descomprimir el zip completo en una carpeta (no ejecutes LuaTV desde dentro del zip) " +
          "y revisa que el antivirus no haya borrado archivos.\n\nDetalle: " + msg + "\nLog: " + logPath
      };
    }
    if (/puerto/i.test(msg)) {
      return {
        message: msg,
        detail: "Cierra otras copias de LuaTV o XuperTV (también desde la bandeja del sistema, al lado del reloj) " +
          "y vuelve a abrir LuaTV.\nLog: " + logPath
      };
    }
    return { message: msg, detail: "Log: " + logPath };
  }

  function waitForService(timeoutMs) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      function check() {
        const req = http.get("http://127.0.0.1:" + process.env.XUPER_SERVICE_PORT + "/ping?q=%7B%7D", { headers: { "X-Xuper-Token": API_TOKEN } }, res => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", chunk => (body += chunk));
          res.on("end", () => {
            try {
              const value = JSON.parse(body);
              if (value && value.returnValue) return resolve(value);
            } catch (_) {}
            retry();
          });
        });
        req.on("error", retry);
        req.setTimeout(900, () => req.destroy());
      }
      function retry() {
        if (Date.now() - started > timeoutMs) {
          return reject(new Error("El servicio local no inició en el puerto " + process.env.XUPER_SERVICE_PORT));
        }
        setTimeout(check, 250);
      }
      check();
    });
  }

  async function createWindow() {
    const savedWidth = Math.max(960, Math.min(7680, Number(windowConfig.width) || 1600));
    const savedHeight = Math.max(540, Math.min(4320, Number(windowConfig.height) || 900));
    mainWindow = new BrowserWindow({
      width: savedWidth,
      height: savedHeight,
      minWidth: 960,
      minHeight: 540,
      resizable: true,
      maximizable: true,
      show: false,
      backgroundColor: "#000000",
      title: "LuaTV",
      autoHideMenuBar: true,
      icon: APP_ICON,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        additionalArguments: ["--luatv-service-port=" + process.env.XUPER_SERVICE_PORT, "--luatv-version=" + LUATV_VERSION],
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true
      }
    });
    mainWindow.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const ctrlEnter = !!input.control && input.key === "Enter";
      if (input.key === "F11" || ctrlEnter) {
        event.preventDefault();
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
      }
    });
    mainWindow.webContents.setWindowOpenHandler(({ url, frameName, referrer }) => {
      // Ventana flotante de imagen en imagen (ui/js/luatv-media.js): about:blank llamada
      // "luatv-pip", pedida desde la página de LuaTV. La página mueve el <video> allá.
      // (Electron no soporta Document Picture-in-Picture: crea la ventana y la destruye.)
      const ref = referrer && referrer.url ? referrer.url : "";
      if (url === "about:blank" && frameName === "luatv-pip" && (!ref || ref.startsWith("file:"))) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            title: "LuaTV", icon: APP_ICON, backgroundColor: "#000000",
            alwaysOnTop: true, autoHideMenuBar: true, fullscreenable: false, frame: false, maximizable: false, thickFrame: true,
            minWidth: 240, minHeight: 135, useContentSize: true, show: true,
            webPreferences: { backgroundThrottling: false }
          }
        };
      }
      if (/^https?:/i.test(url)) shell.openExternal(url).catch(err => log("openExternal", err));
      return { action: "deny" };
    });
    mainWindow.webContents.on("did-create-window", (child, { frameName }) => {
      if (frameName !== "luatv-pip") return;
      try { child.setAlwaysOnTop(true, "floating"); child.setMenu(null); } catch (_) {}
      child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      child.webContents.on("will-navigate", event => event.preventDefault());
      // sin la ventana principal el espejo no tiene de dónde tomar la imagen
      mainWindow.once("closed", () => { if (!child.isDestroyed()) child.close(); });
    });
    mainWindow.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith("file://")) event.preventDefault();
    });
    let shown = false;
    function revealWindow(reason) {
      if (shown || !mainWindow || mainWindow.isDestroyed()) return;
      shown = true;
      log("mostrando ventana (" + reason + ")");
      if (windowConfig.maximized !== false) mainWindow.maximize();
      else mainWindow.center();
      mainWindow.show();
      mainWindow.focus();
    }
    mainWindow.once("ready-to-show", () => revealWindow("ready-to-show"));
    mainWindow.webContents.once("dom-ready", () => {
      log("dom-ready");
      revealWindow("dom-ready");
    });
    mainWindow.webContents.on("did-finish-load", () => {
      log("did-finish-load");
      revealWindow("did-finish-load");
      // La versión nueva arrancó bien: ya no hace falta la copia de la anterior.
      appUpdate.cleanupOld();
    });
    mainWindow.webContents.on("did-fail-load", (_e, code, desc, url) => {
      log("did-fail-load", code, desc, url);
      revealWindow("did-fail-load");
    });
    mainWindow.webContents.on("render-process-gone", (_e, details) => log("render-process-gone", details && details.reason));
    mainWindow.webContents.on("console-message", (_e, level, message, line, sourceId) => {
      if (level >= 2 && !/passive event listener/i.test(String(message || ""))) {
        log("renderer[" + level + "]", message, sourceId + ":" + line);
      }
    });
    mainWindow.on("resize", () => {
      if (windowSaveTimer) clearTimeout(windowSaveTimer);
      windowSaveTimer = setTimeout(saveCurrentWindowBounds, 350);
    });
    mainWindow.on("maximize", () => saveWindowConfig({ maximized: true }));
    mainWindow.on("unmaximize", () => saveWindowConfig({ maximized: false }));
    mainWindow.on("close", event => {
      saveCurrentWindowBounds();
      if (!quitting && windowConfig.closeToTray && tray) {
        event.preventDefault();
        try { mainWindow.webContents.send("luatv:hidden-to-tray"); } catch (_) {}
        mainWindow.hide();
      }
    });
    mainWindow.on("closed", () => { mainWindow = null; });
    const fallbackReveal = setTimeout(() => revealWindow("timeout-fallback"), 2500);
    mainWindow.once("show", () => clearTimeout(fallbackReveal));
    mainWindow.loadFile(path.join(__dirname, "ui", "index.html")).catch(err => {
      log("loadFile error", err);
      revealWindow("loadFile-error");
    });
  }

  function showMainWindow() {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
  // Ícono en la bandeja del sistema (área de notificación)
  function createTray() {
    if (tray) return;
    try {
      const img = nativeImage.createFromPath(APP_ICON);
      tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 }));
      tray.setToolTip("LuaTV");
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: "Abrir LuaTV", click: showMainWindow },
        { type: "separator" },
        { label: "Salir", click: () => app.quit() }
      ]));
      tray.on("click", showMainWindow);
      tray.on("double-click", showMainWindow);
    } catch (err) { log("tray", err); tray = null; }
  }
  // Linux: Electron no maneja el inicio automático; se usa ~/.config/autostart (estándar de freedesktop).
  function autostartFile() {
    const base = process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config");
    return path.join(base, "autostart", "luatv.desktop");
  }
  function setLinuxAutostart(on) {
    const file = autostartFile();
    if (!on) { try { fs.unlinkSync(file); } catch (_) {} return; }
    const q = s => '"' + String(s).replace(/(["`$\\])/g, "\\\\$1") + '"';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [
      "[Desktop Entry]", "Type=Application", "Name=LuaTV", "Comment=TV en vivo, películas y series",
      "Exec=" + q(process.execPath), "Icon=" + APP_ICON, "Terminal=false", "X-GNOME-Autostart-enabled=true", ""
    ].join("\n"), "utf8");
  }
  function trayState() {
    let login = false;
    if (IS_WIN) { try { login = !!app.getLoginItemSettings({ path: process.execPath }).openAtLogin; } catch (_) {} }
    else login = fs.existsSync(autostartFile());
    return { closeToTray: !!windowConfig.closeToTray, openAtLogin: login };
  }

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });

  appUpdate.setLogger(log);
  app.whenReady().then(async () => {
    // Una versión descargada que no se pudo instalar al cerrar (por ejemplo, si LuaTV se
    // cerró de golpe) se instala ahora: update-helper.js cambia las carpetas y vuelve a abrir.
    if (appUpdate.applyPending(true, true)) { app.exit(0); return; }
    try {
      const ffmpegPath = process.env.XUPER_FFMPEG_PATH || "";
      dlnaController = new (require("./desktop-dlna"))({ log, ffmpegPath });
      ipcMain.handle("xuper:dlna:discover", async event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return dlnaController.discover();
      });
      ipcMain.handle("xuper:dlna:cast", async (event, payload) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return dlnaController.castWithDevice(payload || {});
      });
      ipcMain.handle("xuper:dlna:stop", async event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return dlnaController.stop(true);
      });
      ipcMain.handle("xuper:window:toggle-fullscreen", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
        return mainWindow.isFullScreen();
      });
      ipcMain.handle("xuper:window:is-fullscreen", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return !!mainWindow.isFullScreen();
      });
      ipcMain.handle("xuper:window:get-info", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        const bounds = mainWindow.getBounds();
        const work = screen.getDisplayMatching(bounds).workAreaSize;
        return {
          width: bounds.width, height: bounds.height,
          maximized: mainWindow.isMaximized(), fullscreen: mainWindow.isFullScreen(),
          workAreaWidth: work.width, workAreaHeight: work.height,
          maxWidth: Math.max(960, work.width - 24), maxHeight: Math.max(540, work.height - 32)
        };
      });
      ipcMain.handle("xuper:window:set-size", (event, payload) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        const width = Math.round(Number(payload && payload.width));
        const height = Math.round(Number(payload && payload.height));
        if (!Number.isFinite(width) || !Number.isFinite(height) || width < 960 || height < 540) return { ok: false };
        if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        mainWindow.setSize(width, height);
        mainWindow.center();
        saveWindowConfig({ width, height, maximized: false });
        return { ok: true, width, height };
      });
      ipcMain.handle("xuper:window:maximize", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
        mainWindow.maximize();
        saveWindowConfig({ maximized: true });
        return { ok: true };
      });
      // Mientras la ventana flotante (PiP) está abierta, la ventana principal no se "duerme" al
      // minimizarla: si no, Chromium deja de dibujar su video y el espejo del PiP se congela.
      ipcMain.handle("luatv:pip:active", (event, on) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        mainWindow.webContents.setBackgroundThrottling(!on);
        return { ok: true };
      });
      ipcMain.handle("luatv:image-cache:stats", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return imageCache.cacheStats();
      });
      ipcMain.handle("luatv:image-cache:clear", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return { ok: imageCache.clearCache() };
      });
      ipcMain.handle("xuper:video-profile:get", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return { active: activeVideoProfile, saved: readVideoProfile() };
      });
      ipcMain.handle("xuper:video-profile:set", (event, payload) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        const saved = writeVideoProfile(payload && payload.profile);
        return { ok: true, active: activeVideoProfile, saved, needsRestart: saved !== activeVideoProfile };
      });
      ipcMain.handle("luatv:desktop:get", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        return trayState();
      });
      ipcMain.handle("luatv:desktop:set", (event, payload) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        const p = payload || {};
        if (typeof p.closeToTray === "boolean") saveWindowConfig({ closeToTray: p.closeToTray });
        if (typeof p.openAtLogin === "boolean") {
          try {
            if (IS_WIN) app.setLoginItemSettings({ openAtLogin: p.openAtLogin, path: process.execPath });
            else setLinuxAutostart(p.openAtLogin);
          } catch (err) { log("login-item", err); }
        }
        return trayState();
      });
      // Mejora de video: qué tarjeta gráfica hay y qué panel del driver se puede abrir.
      // Solo rutas fijas; el renderer elige una clave, nunca una ruta.
      function gpuPanelCandidates() {
        const pf = process.env.ProgramFiles || "C:\Program Files";
        const local = process.env.LOCALAPPDATA || "";
        const storeApp = (family, appId) => ({
          exists: () => !!local && fs.existsSync(path.join(local, "Packages", family)),
          open: () => spawnDetached("explorer.exe", ["shell:AppsFolder\\" + family + "!" + appId])
        });
        const exe = file => ({ exists: () => fs.existsSync(file), open: () => shell.openPath(file).then(err => !err) });
        return {
          nvidia: [
            exe(path.join(pf, "NVIDIA Corporation", "NVIDIA App", "CEF", "NVIDIA App.exe")),
            storeApp("NVIDIACorp.NVIDIAControlPanel_56jybvy8sckqj", "NVIDIACorp.NVIDIAControlPanel"),
            exe(path.join(pf, "NVIDIA Corporation", "Control Panel Client", "nvcplui.exe"))
          ],
          amd: [
            exe(path.join(pf, "AMD", "CNext", "CNext", "RadeonSoftware.exe"))
          ],
          intel: [
            exe(path.join(pf, "Intel", "Intel Graphics Software", "IntelGraphicsSoftware.exe"))
          ]
        };
      }
      function spawnDetached(cmd, args) {
        try {
          const child = require("child_process").spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false });
          child.on("error", () => {});
          child.unref();
          return true;
        } catch (_) { return false; }
      }
      ipcMain.handle("luatv:gpu:info", async event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        const out = { gpus: [], videoDecode: "", profile: activeVideoProfile, panels: {} };
        try {
          const info = await app.getGPUInfo("basic");
          const vendors = { 4318: "nvidia", 4098: "amd", 32902: "intel" };
          out.gpus = ((info && info.gpuDevice) || []).map(d => ({
            vendor: vendors[d.vendorId] || "other",
            active: !!d.active,
            deviceId: d.deviceId
          }));
          const aux = info && info.auxAttributes;
          if (aux && aux.glRenderer) out.renderer = String(aux.glRenderer).slice(0, 160);
        } catch (_) {}
        try { out.videoDecode = String((app.getGPUFeatureStatus() || {}).video_decode || ""); } catch (_) {}
        if (IS_WIN) {
          const c = gpuPanelCandidates();
          Object.keys(c).forEach(k => { out.panels[k] = c[k].some(x => { try { return x.exists(); } catch (_) { return false; } }); });
        }
        return out;
      });
      ipcMain.handle("luatv:gpu:open-panel", async (event, vendor) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        if (!IS_WIN) return { ok: false };
        const list = gpuPanelCandidates()[String(vendor || "")];
        if (!list) return { ok: false };
        for (const x of list) {
          try { if (x.exists() && await x.open()) return { ok: true }; } catch (_) {}
        }
        return { ok: false };
      });
      ipcMain.handle("xuper:app:relaunch", event => {
        if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado");
        // Con una actualización lista, el reinicio lo hace update-helper.js después de cambiar
        // las carpetas (app.relaunch abriría la app antes de que termine el cambio).
        if (!appUpdate.applyPending(true)) app.relaunch();
        app.exit(0);
        return { ok: true };
      });

      // Actualizaciones (app-update.js). Solo la página de LuaTV puede pedirlas.
      const fromMain = event => { if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("No autorizado"); };
      ipcMain.handle("luatv:update:check", event => { fromMain(event); return appUpdate.check(); });
      ipcMain.handle("luatv:update:download", event => { fromMain(event); appUpdate.download(); return appUpdate.status(); });
      ipcMain.handle("luatv:update:status", event => { fromMain(event); return appUpdate.status(); });
      ipcMain.handle("luatv:update:restart", event => {
        fromMain(event);
        if (!appUpdate.pendingVersion()) return { ok: false };
        quitting = true;
        try { desktopService && desktopService.shutdown && desktopService.shutdown(); } catch (_) {}
        try { dlnaController && dlnaController.shutdown && dlnaController.shutdown(); } catch (_) {}
        appUpdate.applyPending(true);
        setTimeout(() => app.exit(0), 150);
        return { ok: true };
      });

      await chooseServicePorts();
      installPermissionPolicy();
      installApiTokenHeader();
      try { imageCache.install(userDataDir); } catch (err) { log("image-cache", err); }
      desktopService = require("./service/index.js");
      try {
        require("./sources-store").install({
          ipcMain, userDataDir, log,
          isMainSender: event => !!mainWindow && event.sender === mainWindow.webContents
        });
      } catch (err) { log("sources", err); }
      await waitForService(12000);
      log("LuaTV " + LUATV_VERSION + ": servicio local listo en puerto " + process.env.XUPER_SERVICE_PORT);
      await createWindow();
      createTray();
    } catch (err) {
      log("startup", err);
      const txt = startupErrorText(err);
      await dialog.showMessageBox({
        type: "error",
        title: "LuaTV no pudo iniciar",
        message: txt.message,
        detail: txt.detail,
        buttons: ["Cerrar"]
      });
      app.quit();
    }
  });

  app.on("before-quit", () => {
    if (quitting) return;
    quitting = true;
    // Si hay una versión nueva descargada, se instala apenas LuaTV termine de cerrarse.
    try { appUpdate.applyPending(false); } catch (_) {}
    try { tray && tray.destroy(); tray = null; } catch (_) {}
    try { dlnaController && dlnaController.shutdown && dlnaController.shutdown(); } catch (_) {}
    try { desktopService && desktopService.shutdown && desktopService.shutdown(); } catch (_) {}
  });
  app.on("window-all-closed", () => app.quit());
}
