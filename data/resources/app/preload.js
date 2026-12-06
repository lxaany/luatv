"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const portArg = (process.argv || []).find(a => /^--luatv-service-port=\d+$/.test(a));
const servicePort = portArg ? Number(portArg.split("=")[1]) : 8915;
const verArg = (process.argv || []).find(a => /^--luatv-version=\d+\.\d+\.\d+$/.test(a));
const luatvVersion = verArg ? verArg.split("=")[1] : "";

contextBridge.exposeInMainWorld("xuperDesktopInfo", Object.freeze({
  platform: process.platform === "win32" ? "windows" : process.platform,
  servicePort,
  luatvVersion,
  appVersion: "3.1.96",
  baseXuperVersion: "3.1.96",
  discoverDlnaDevices: () => ipcRenderer.invoke("xuper:dlna:discover"),
  castToDlnaDevice: payload => ipcRenderer.invoke("xuper:dlna:cast", payload),
  stopDlnaCasting: () => ipcRenderer.invoke("xuper:dlna:stop"),
  toggleFullscreen: () => ipcRenderer.invoke("xuper:window:toggle-fullscreen"),
  getFullscreenState: () => ipcRenderer.invoke("xuper:window:is-fullscreen"),
  getWindowInfo: () => ipcRenderer.invoke("xuper:window:get-info"),
  setWindowSize: payload => ipcRenderer.invoke("xuper:window:set-size", payload),
  maximizeWindow: () => ipcRenderer.invoke("xuper:window:maximize"),
  getVideoProfile: () => ipcRenderer.invoke("xuper:video-profile:get"),
  setVideoProfile: payload => ipcRenderer.invoke("xuper:video-profile:set", payload),
  relaunchApp: () => ipcRenderer.invoke("xuper:app:relaunch"),
  setPipActive: on => ipcRenderer.invoke("luatv:pip:active", !!on),
  getImageCacheStats: () => ipcRenderer.invoke("luatv:image-cache:stats"),
  clearImageCache: () => ipcRenderer.invoke("luatv:image-cache:clear"),
  getGpuInfo: () => ipcRenderer.invoke("luatv:gpu:info"),
  openGpuPanel: vendor => ipcRenderer.invoke("luatv:gpu:open-panel", String(vendor || "")),
  getDesktopOptions: () => ipcRenderer.invoke("luatv:desktop:get"),
  setDesktopOptions: payload => ipcRenderer.invoke("luatv:desktop:set", payload),
  sources: Object.freeze({
    list: () => ipcRenderer.invoke("luatv:sources:list"),
    save: payload => ipcRenderer.invoke("luatv:sources:save", payload),
    remove: id => ipcRenderer.invoke("luatv:sources:remove", { id: String(id || "") }),
    move: (id, delta) => ipcRenderer.invoke("luatv:sources:move", { id: String(id || ""), delta: Number(delta) || 0 })
  }),
  updates: Object.freeze({
    check: () => ipcRenderer.invoke("luatv:update:check"),
    download: () => ipcRenderer.invoke("luatv:update:download"),
    status: () => ipcRenderer.invoke("luatv:update:status"),
    restart: () => ipcRenderer.invoke("luatv:update:restart")
  }),
  onHiddenToTray: fn => {
    if (typeof fn !== "function") return;
    ipcRenderer.on("luatv:hidden-to-tray", () => { try { fn(); } catch (_) {} });
  }
}));
