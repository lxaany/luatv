#!/usr/bin/env node
"use strict";
/* LuaTV — firma de las actualizaciones (ver data/resources/app/app-update.js).

   node tools/firmar-actualizacion.js clave
       Crea la clave Ed25519 en ~/.luatv/clave-actualizaciones.pem (si no existe) y
       escribe la clave pública en app-update.js. Hazlo UNA sola vez y guarda una copia
       de la clave privada fuera de la PC: sin ella, las versiones instaladas no aceptan
       actualizaciones nuevas (habría que descargar una versión completa a mano).

   node tools/firmar-actualizacion.js firmar <payload.json> <luatv-update.json>
       Firma el payload y escribe el archivo que se sube al release.

   La clave privada nunca va al repositorio. Otra ubicación: LUATV_UPDATE_KEY=<ruta>. */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const KEY = process.env.LUATV_UPDATE_KEY || path.join(os.homedir(), ".luatv", "clave-actualizaciones.pem");
const APP_UPDATE = path.join(__dirname, "..", "data", "resources", "app", "app-update.js");

function publicBody(pub) {
  return pub.export({ type: "spki", format: "pem" }).toString().replace(/-----[^-]+-----|\s/g, "");
}

function writePublicKey(body) {
  let s = fs.readFileSync(APP_UPDATE, "utf8");
  const re = /("-----BEGIN PUBLIC KEY-----",\s*\n\s*")([^"]*)(")/;
  if (!re.test(s)) throw new Error("no encontré la clave pública en app-update.js");
  s = s.replace(re, (_, a, _b, c) => a + body + c);
  fs.writeFileSync(APP_UPDATE, s);
}

const cmd = process.argv[2];
if (cmd === "clave") {
  let priv;
  if (fs.existsSync(KEY)) {
    priv = crypto.createPrivateKey(fs.readFileSync(KEY));
    console.log("La clave ya existe: " + KEY);
  } else {
    const kp = crypto.generateKeyPairSync("ed25519");
    fs.mkdirSync(path.dirname(KEY), { recursive: true });
    fs.writeFileSync(KEY, kp.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    priv = kp.privateKey;
    console.log("Clave nueva: " + KEY + "  (guarda una copia de respaldo)");
  }
  const body = publicBody(crypto.createPublicKey(priv));
  writePublicKey(body);
  console.log("Clave pública en app-update.js: " + body);
} else if (cmd === "firmar") {
  const [src, out] = process.argv.slice(3);
  if (!src || !out) throw new Error("uso: firmar <payload.json> <luatv-update.json>");
  if (!fs.existsSync(KEY)) throw new Error("falta la clave privada (" + KEY + "): corre primero «clave»");
  const priv = crypto.createPrivateKey(fs.readFileSync(KEY));
  const payload = fs.readFileSync(src);
  JSON.parse(payload.toString("utf8"));
  // Que la clave coincida con la que trae la app (si no, la app rechazaría la firma).
  const inApp = /"-----BEGIN PUBLIC KEY-----",\s*\n\s*"([^"]*)"/.exec(fs.readFileSync(APP_UPDATE, "utf8"));
  if (!inApp || inApp[1] !== publicBody(crypto.createPublicKey(priv))) throw new Error("la clave privada no corresponde a la pública de app-update.js");
  const sig = crypto.sign(null, payload, priv);
  fs.writeFileSync(out, JSON.stringify({ payload: payload.toString("base64"), sig: sig.toString("base64") }) + "\n");
  console.log("Firmado: " + out);
} else {
  console.log("uso: node tools/firmar-actualizacion.js clave | firmar <payload.json> <luatv-update.json>");
  process.exit(1);
}
