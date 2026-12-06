/* =========================================================================
   LuaTV — Mejora de video.

   1) Escalado y nitidez por GPU propio (funciona con cualquier tarjeta):
      un <canvas> WebGL2 encima de #player-video dibuja cada cuadro en dos pasadas:
        - Lanczos-2 con antiringing (escala el cuadro al tamaño real de la pantalla)
        - nitidez adaptativa al contraste, estilo RCAS de AMD FSR 1
      El video sigue reproduciéndose debajo (sonido, PiP, subtítulos no cambian).
      Si el cuadro no se puede leer (video de otro origen sin CORS) se apaga solo.
   2) Panel de Ajustes "Mejora de video": detecta la tarjeta gráfica y explica cómo
      activar la mejora del driver (NVIDIA RTX Video, AMD, Intel), con un botón que
      abre el panel del fabricante (IPC luatv:gpu:*).

   Ajustes en localStorage["luatv.upscale.v1"] = { mode: "off"|"soft"|"normal"|"strong", always: bool }.
   window.LuaUpscale: { mode(), setMode(m), cycle(), state() }.
   ========================================================================= */
(function () {
  "use strict";

  var STORE = "luatv.upscale.v1";
  var MODES = ["off", "soft", "normal", "strong"];
  var MODE_LABEL = { off: "Apagado", soft: "Suave", normal: "Normal", strong: "Fuerte" };
  // "stops" de RCAS: 0 = máxima nitidez, cada +1 la reduce a la mitad
  var SHARP = { soft: 1.3, normal: 0.7, strong: 0.2 };

  function readCfg() {
    try { var c = JSON.parse(localStorage.getItem(STORE) || "{}") || {}; return { mode: MODES.indexOf(c.mode) >= 0 ? c.mode : "off", always: !!c.always }; }
    catch (_) { return { mode: "off", always: false }; }
  }
  var cfg = readCfg();
  function saveCfg() { try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (_) {} }

  // desktop-video-intercept.js pide los videos locales en modo CORS solo si esto está activo
  window.__luaUpscaleCors = cfg.mode !== "off";

  // ---------------------------------------------------------------- WebGL
  var VS = "#version 300 es\n" +
    "in vec2 p; out vec2 uv;\n" +
    "void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }";

  // Pasada 1: Lanczos-2 (4x4) con recorte al mínimo/máximo de los 4 vecinos (sin halos)
  var FS_SCALE = "#version 300 es\n" +
    "precision highp float;\n" +
    "uniform sampler2D tex; uniform vec2 srcSize; uniform int lanczos;\n" +
    "in vec2 uv; out vec4 o;\n" +
    "float L(float x){ x = abs(x); if (x < 1e-4) return 1.0; if (x >= 2.0) return 0.0;\n" +
    "  float px = 3.14159265 * x; return 2.0 * sin(px) * sin(px * 0.5) / (px * px); }\n" +
    "vec3 T(vec2 c){ ivec2 q = clamp(ivec2(c), ivec2(0), ivec2(srcSize) - 1); return texelFetch(tex, q, 0).rgb; }\n" +
    "void main(){\n" +
    "  if (lanczos == 0) { o = vec4(texture(tex, uv).rgb, 1.0); return; }\n" +
    "  vec2 pos = uv * srcSize - 0.5; vec2 b = floor(pos); vec2 f = pos - b;\n" +
    "  vec3 c = vec3(0.0); float ws = 0.0; vec3 mn = vec3(1.0); vec3 mx = vec3(0.0);\n" +
    "  for (int j = -1; j <= 2; j++) { float wy = L(float(j) - f.y);\n" +
    "    for (int i = -1; i <= 2; i++) {\n" +
    "      vec3 s = T(b + vec2(float(i), float(j)));\n" +
    "      float w = L(float(i) - f.x) * wy; c += s * w; ws += w;\n" +
    "      if (i >= 0 && i <= 1 && j >= 0 && j <= 1) { mn = min(mn, s); mx = max(mx, s); }\n" +
    "    } }\n" +
    "  o = vec4(clamp(c / ws, mn, mx), 1.0);\n" +
    "}";

  // Pasada 2: nitidez adaptativa (RCAS de FSR 1): refuerza bordes sin pasarse del rango local
  var FS_SHARP = "#version 300 es\n" +
    "precision highp float;\n" +
    "uniform sampler2D tex; uniform vec2 off; uniform vec2 size; uniform float sharp;\n" +
    "out vec4 o;\n" +
    "vec3 T(ivec2 q){ return texelFetch(tex, clamp(q, ivec2(0), ivec2(size) - 1), 0).rgb; }\n" +
    "void main(){\n" +
    "  ivec2 p = ivec2(gl_FragCoord.xy - off);\n" +
    "  vec3 b = T(p + ivec2(0, 1)), d = T(p + ivec2(-1, 0)), e = T(p), f = T(p + ivec2(1, 0)), h = T(p + ivec2(0, -1));\n" +
    "  vec3 mn4 = min(min(b, d), min(f, h)); vec3 mx4 = max(max(b, d), max(f, h));\n" +
    "  vec3 hitMin = min(mn4, e) / (4.0 * mx4 + 1e-5);\n" +
    "  vec3 hitMax = (1.0 - max(mx4, e)) / (4.0 * mn4 - 4.0 - 1e-5);\n" +
    "  vec3 l = max(-hitMin, hitMax);\n" +
    "  float lobe = max(-0.1875, min(max(l.r, max(l.g, l.b)), 0.0)) * exp2(-sharp);\n" +
    "  o = vec4(clamp((lobe * (b + d + f + h) + e) / (4.0 * lobe + 1.0), 0.0, 1.0), 1.0);\n" +
    "}";

  var R = null; // estado del renderizador

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
    return s;
  }
  function program(gl, fs) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, "p");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
    return p;
  }
  function makeTex(gl, filter) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  function createRenderer() {
    var canvas = document.createElement("canvas");
    canvas.className = "lua-upscale-canvas";
    canvas.setAttribute("aria-hidden", "true");
    var gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, desynchronized: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 no disponible");
    var r = { canvas: canvas, gl: gl };
    r.pScale = program(gl, FS_SCALE);
    r.pSharp = program(gl, FS_SHARP);
    r.u = {
      tex1: gl.getUniformLocation(r.pScale, "tex"), src: gl.getUniformLocation(r.pScale, "srcSize"), lz: gl.getUniformLocation(r.pScale, "lanczos"),
      tex2: gl.getUniformLocation(r.pSharp, "tex"), off: gl.getUniformLocation(r.pSharp, "off"), size: gl.getUniformLocation(r.pSharp, "size"), sharp: gl.getUniformLocation(r.pSharp, "sharp")
    };
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    r.vidTex = makeTex(gl, gl.LINEAR);
    r.midTex = makeTex(gl, gl.NEAREST);
    r.fbo = gl.createFramebuffer();
    r.midW = 0; r.midH = 0;
    canvas.addEventListener("webglcontextlost", function (ev) { ev.preventDefault(); disable("se perdió el contexto de la GPU"); });
    return r;
  }

  // ---------------------------------------------------------------- bucle
  var video = null, raf = 0, lastT = -1, lastKey = "", blockedSrc = "", lastErr = "", running = false, frames = 0;
  // requestVideoFrameCallback avisa cada cuadro nuevo: así se dibuja a los fps del video (24–60)
  // y no a los de la pantalla. Si nunca llega (o no existe), se compara currentTime.
  var newFrame = true, rvfcSeen = false, rvfcFor = null;
  function watchFrames(v) {
    if (rvfcFor === v || typeof v.requestVideoFrameCallback !== "function") return;
    rvfcFor = v;
    var onFrame = function () {
      newFrame = true; rvfcSeen = true;
      if (cfg.mode !== "off" && rvfcFor === v) v.requestVideoFrameCallback(onFrame); else rvfcFor = null;
    };
    v.requestVideoFrameCallback(onFrame);
  }

  function playerVisible() {
    var p = document.getElementById("screen-player");
    return !!(p && p.classList.contains("is-active") && !p.classList.contains("is-mini"));
  }
  function srcOf(v) { return v.__xtRawSrc || v.currentSrc || ""; }

  // Rectángulo donde el navegador dibuja el cuadro dentro del <video> (object-fit)
  function contentRect(v, w, h) {
    var vw = v.videoWidth, vh = v.videoHeight;
    var fit = "contain";
    try { fit = getComputedStyle(v).objectFit || "contain"; } catch (_) {}
    if (fit === "fill" || !vw || !vh) return { x: 0, y: 0, w: w, h: h };
    var s = fit === "cover" ? Math.max(w / vw, h / vh) : Math.min(w / vw, h / vh);
    if (fit === "none") s = 1;
    if (fit === "scale-down") s = Math.min(1, Math.min(w / vw, h / vh));
    var dw = Math.round(vw * s), dh = Math.round(vh * s);
    return { x: Math.round((w - dw) / 2), y: Math.round((h - dh) / 2), w: dw, h: dh };
  }

  function hideCanvas() {
    if (R && R.canvas.parentNode) R.canvas.style.display = "none";
    running = false;
  }

  function disable(why) {
    lastErr = why || "";
    hideCanvas();
    try { console.warn("[upscale] " + why); } catch (_) {}
  }

  function tick() {
    raf = requestAnimationFrame(tick);
    var v = video || (video = document.getElementById("player-video"));
    if (!v || cfg.mode === "off" || !playerVisible() || document.hidden) return hideCanvas();
    var src = srcOf(v);
    if (!src || src === blockedSrc || v.readyState < 2 || !v.videoWidth) return hideCanvas();
    // Solo hace falta si el video es más chico que la pantalla (salvo "siempre")
    var rect = v.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var W = Math.max(2, Math.min(3840, Math.round(rect.width * dpr)));
    var H = Math.max(2, Math.min(2160, Math.round(rect.height * dpr)));
    if (rect.width < 40 || rect.height < 40) return hideCanvas();
    var cr = contentRect(v, W, H);
    if (!cfg.always && cr.w <= v.videoWidth * 1.02) return hideCanvas();

    if (!R) {
      try { R = createRenderer(); } catch (e) { cfg.mode = "off"; window.__luaUpscaleCors = false; return disable("no se pudo iniciar WebGL2: " + (e && e.message)); }
    }
    var c = R.canvas, gl = R.gl;
    if (c.parentNode !== v.parentNode || c.previousSibling !== v) v.parentNode.insertBefore(c, v.nextSibling);
    // mismo lugar y tamaño que el <video> (en unidades del lienzo de 1920×1080 de app.js)
    var st = c.style;
    var pos = v.offsetLeft + "," + v.offsetTop + "," + v.offsetWidth + "," + v.offsetHeight;
    if (st.display === "none" || c._pos !== pos) {
      c._pos = pos;
      st.display = "block";
      st.left = v.offsetLeft + "px"; st.top = v.offsetTop + "px";
      st.width = v.offsetWidth + "px"; st.height = v.offsetHeight + "px";
    }
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }

    watchFrames(v);
    var t = v.currentTime;
    var key = W + "x" + H + ":" + v.videoWidth + "x" + v.videoHeight + ":" + cfg.mode;
    if (key === lastKey && running && (rvfcSeen ? !newFrame : t === lastT)) return; // mismo cuadro
    lastT = t; lastKey = key; newFrame = false;

    // pasada 0: subir el cuadro actual
    gl.bindTexture(gl.TEXTURE_2D, R.vidTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
    } catch (e) {
      blockedSrc = src;
      return disable("este video no deja leer sus cuadros (" + (e && e.name) + "); se muestra sin mejora");
    }
    // pasada 1: escalar a la resolución de pantalla
    if (R.midW !== cr.w || R.midH !== cr.h) {
      gl.bindTexture(gl.TEXTURE_2D, R.midTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cr.w, cr.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, R.midTex, 0);
      R.midW = cr.w; R.midH = cr.h;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.fbo);
    gl.viewport(0, 0, cr.w, cr.h);
    gl.useProgram(R.pScale);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, R.vidTex);
    gl.uniform1i(R.u.tex1, 0);
    gl.uniform2f(R.u.src, v.videoWidth, v.videoHeight);
    gl.uniform1i(R.u.lz, cr.w > v.videoWidth * 1.02 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // pasada 2: nitidez, al canvas (con bandas negras alrededor)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    var oy = H - cr.y - cr.h; // WebGL cuenta desde abajo
    gl.viewport(cr.x, oy, cr.w, cr.h);
    gl.useProgram(R.pSharp);
    gl.bindTexture(gl.TEXTURE_2D, R.midTex);
    gl.uniform1i(R.u.tex2, 0);
    gl.uniform2f(R.u.off, cr.x, oy);
    gl.uniform2f(R.u.size, cr.w, cr.h);
    gl.uniform1f(R.u.sharp, SHARP[cfg.mode] != null ? SHARP[cfg.mode] : 0.7);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    running = true; lastErr = ""; frames++;
  }

  function start() { if (!raf) raf = requestAnimationFrame(tick); }
  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; hideCanvas(); }

  function setMode(m) {
    if (MODES.indexOf(m) < 0) m = "off";
    var was = cfg.mode;
    cfg.mode = m; saveCfg();
    window.__luaUpscaleCors = m !== "off";
    lastKey = ""; blockedSrc = ""; lastErr = "";
    if (m === "off") stopLoop(); else start();
    // al encender con un video local ya cargado sin CORS, hay que volver a pedirlo
    if (was === "off" && m !== "off") reloadForCors();
  }

  function reloadForCors() {
    var v = document.getElementById("player-video");
    if (!v || !playerVisible()) return;
    var raw = v.__xtRawSrc || "";
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(raw) || /^blob:/.test(v.currentSrc || "")) return;
    if (v.crossOrigin === "anonymous") return;
    var x = window.__xuper;
    // Película o serie: se reanuda en la posición real (mismo camino que tras un corte del relay)
    if (x && x.relayResume && /:8795\/s\//.test(raw) && x.relayResume()) return;
    blockedSrc = srcOf(v); // en vivo o proxy: se aplica desde el próximo canal o video
    lastErr = "Se aplica desde el próximo video o canal.";
  }

  function cycle() {
    var i = MODES.indexOf(cfg.mode);
    var next = MODES[(i + 1) % MODES.length];
    setMode(next);
    if (window.pcPlayerOsd) window.pcPlayerOsd("", "Mejora de imagen: " + MODE_LABEL[next]);
    return true;
  }

  window.LuaUpscale = {
    mode: function () { return cfg.mode; },
    setMode: setMode,
    cycle: cycle,
    always: function () { return cfg.always; },
    setAlways: function (v) { cfg.always = !!v; saveCfg(); lastKey = ""; },
    state: function () { return { mode: cfg.mode, running: running, error: lastErr, frames: frames, blocked: !!blockedSrc }; }
  };
  if (cfg.mode !== "off") start();

  // ---------------------------------------------------------------- Ajustes
  var K = window.LuaKit;
  if (!K) return;
  var el = K.el;

  var VENDOR_NAME = { nvidia: "NVIDIA", amd: "AMD Radeon", intel: "Intel", other: "otra marca" };
  var DRIVER_HELP = {
    nvidia: {
      title: "NVIDIA RTX Video (Super Resolution y HDR)",
      text: "El driver de NVIDIA mejora con IA el video que muestra LuaTV: quita bloques de compresión, escala a la resolución de tu pantalla y puede convertir a HDR. Necesita una RTX serie 20 o más nueva.",
      steps: [
        "Abre la NVIDIA App (o el Panel de control de NVIDIA).",
        "NVIDIA App: Sistema → Video → \"Mejora de video RTX\". Panel de control: Video → Ajustar la configuración de imagen de video → \"Mejora de video RTX\".",
        "Activa Super Resolution (calidad 1 a 4; 4 es la mejor) y, si tu pantalla es HDR, también RTX Video HDR.",
        "Vuelve a LuaTV: se aplica sin reiniciar al reproducir el próximo video."
      ],
      button: "Abrir panel de NVIDIA"
    },
    amd: {
      title: "AMD Video Upscale / Fluid Motion",
      text: "El software de AMD tiene escalado y mejora de nitidez para el video del navegador en tarjetas Radeon recientes.",
      steps: [
        "Abre AMD Software: Adrenalin Edition.",
        "Gráficos (o Pantalla) → busca \"Video Upscale\" y actívalo; ajusta la nitidez a gusto.",
        "Vuelve a LuaTV y reproduce un video."
      ],
      button: "Abrir AMD Software"
    },
    intel: {
      title: "Intel: mejora de video del driver",
      text: "Las gráficas Intel (Arc y las integradas recientes) traen mejoras de video en su centro de control (escalado, nitidez y reducción de ruido).",
      steps: [
        "Abre Intel Graphics Software (o el Centro de comando de gráficos Intel).",
        "Busca la sección Video y activa las mejoras (escalado / Super Resolution, nitidez).",
        "Vuelve a LuaTV y reproduce un video."
      ],
      button: "Abrir panel de Intel"
    }
  };

  K.panel("videoenh",
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 8.5l1.1 2.4 2.4 1.1-2.4 1.1L12 15.5l-1.1-2.4L8.5 12l2.4-1.1z"/></svg>',
    function () {
      var info = window.xuperDesktopInfo || {};
      var panel = K.basePanel("Mejora de video", "Más nitidez y menos bloques, sobre todo en videos de baja resolución en pantallas grandes.");

      // --- 1) escalado propio
      var c1 = K.card("Escalado y nitidez por GPU (LuaTV)",
        "Funciona con cualquier tarjeta gráfica. Escala cada cuadro a la resolución de tu pantalla (Lanczos) y aplica nitidez adaptativa al contraste, estilo AMD FSR. Atajo en el reproductor: U.");
      c1.appendChild(K.choice("Intensidad", "Si ya activaste la mejora del driver (abajo), déjalo apagado o en Suave para no sobreafilar.",
        MODES.map(function (m) { return { v: m, label: MODE_LABEL[m] }; }),
        function () { return cfg.mode; }, function (v) { setMode(v); paintState(); }));
      c1.appendChild(K.toggle("Aplicar también a videos en alta resolución", "Normalmente solo se usa si el video es más chico que la pantalla (por ejemplo, 720p en una pantalla 1080p o 4K)",
        function () { return cfg.always; }, function (v) { window.LuaUpscale.setAlways(v); }));
      var st1 = K.status();
      c1.appendChild(st1);
      panel.appendChild(c1);
      function paintState() {
        var s = window.LuaUpscale.state();
        if (s.mode === "off") st1.set("");
        else if (s.error) st1.set(s.error, "error");
        else st1.set("Activo. Se nota al reproducir un video en pantalla completa.", "ok");
      }

      // --- Ahorro de datos (calidad máxima). Lo aplican el relay (q=) y hls.js (desktop-media.js).
      var cData = K.card("Ahorro de datos",
        "Para conexiones lentas o con datos limitados. Las películas y series se recodifican a esa altura como máximo (usa más el procesador) y en la TV en vivo se elige una calidad que no la supere. Nunca sube la calidad: un video de 720p sigue en 720p.");
      cData.appendChild(K.choice("Calidad máxima", "Se aplica desde el próximo video o canal.",
        [{ v: 0, label: "Original" }, { v: 720, label: "720p" }, { v: 480, label: "480p" }, { v: 360, label: "360p" }],
        function () { var n = 0; try { n = Number(localStorage.getItem("luatv.datasaver")) || 0; } catch (_) {} return n; },
        function (v) { try { if (v) localStorage.setItem("luatv.datasaver", String(v)); else localStorage.removeItem("luatv.datasaver"); } catch (_) {} }));
      panel.appendChild(cData);

      // --- 2) mejora del driver
      var c2 = K.card("Mejora con IA de tu tarjeta gráfica");
      var gpuLine = el("p", "lua-sub", "Detectando tarjeta gráfica…");
      c2.appendChild(gpuLine);
      var warn = el("p", "lua-help lua-upscale-warn");
      warn.style.display = "none";
      c2.appendChild(warn);
      var fixBtn = K.button("Usar perfil Automático y reiniciar", "", function () {
        if (!info.setVideoProfile) return;
        info.setVideoProfile({ profile: "auto" }).then(function () { if (info.relaunchApp) info.relaunchApp(); }, function () {});
      });
      fixBtn.style.display = "none";
      c2.appendChild(fixBtn);
      c2.appendChild(K.toggle("Decodificar HEVC (H.265) con la tarjeta gráfica",
        "Arranca más rápido y usa menos CPU, pero en algunos videos se ven bloques de colores (pasa con varios drivers). Apagado, los HEVC se convierten a H.264 como siempre. Requiere el perfil Automático.",
        function () { try { return localStorage.getItem("luatv.hevcHw") === "1"; } catch (_) { return false; } },
        function (v) { try { if (v) localStorage.setItem("luatv.hevcHw", "1"); else localStorage.removeItem("luatv.hevcHw"); } catch (_) {} }));
      var vendorsBox = el("div", "lua-upscale-vendors");
      c2.appendChild(vendorsBox);
      var st2 = K.status();
      c2.appendChild(st2);
      panel.appendChild(c2);

      function vendorBlock(vendor, primary, hasPanel) {
        var h = DRIVER_HELP[vendor];
        var box = el("div", "lua-upscale-vendor" + (primary ? " is-primary" : ""));
        box.appendChild(el("div", "lua-opt-label", h.title));
        box.appendChild(el("p", "lua-opt-desc", h.text));
        var ol = el("ol", "lua-upscale-steps");
        h.steps.forEach(function (s) { ol.appendChild(el("li", "", s)); });
        box.appendChild(ol);
        if (info.openGpuPanel && info.platform === "windows") {
          var b = K.button(h.button, "", function () {
            st2.set("Abriendo…");
            info.openGpuPanel(vendor).then(function (r) {
              st2.set(r && r.ok ? "Listo: se abrió en otra ventana." : "No se encontró el panel. Ábrelo desde el menú Inicio.", r && r.ok ? "ok" : "error");
            }, function () { st2.set("No se pudo abrir el panel.", "error"); });
          });
          if (!hasPanel) b.title = "No se encontró instalado; se intentará igual";
          box.appendChild(b);
        }
        return box;
      }

      function render(gi) {
        vendorsBox.innerHTML = "";
        var gpus = ((gi && gi.gpus) || []).filter(function (g) { return g.vendor !== "other"; }); // fuera el adaptador básico de Microsoft
        var found = [];
        gpus.forEach(function (g) { if (g.vendor !== "other" && found.indexOf(g.vendor) < 0) found[g.active ? "unshift" : "push"](g.vendor); });
        if (gpus.length) {
          gpuLine.textContent = "Tarjeta" + (gpus.length > 1 ? "s" : "") + " detectada" + (gpus.length > 1 ? "s" : "") + ": " +
            gpus.map(function (g) { return VENDOR_NAME[g.vendor] + (g.active && gpus.length > 1 ? " (en uso)" : ""); }).join(", ") + ".";
        } else {
          gpuLine.textContent = "No se pudo detectar la tarjeta gráfica.";
        }
        var hwOff = gi && (gi.profile === "nvidia" || gi.profile === "low_end" || /disabled|software/i.test(gi.videoDecode || ""));
        if (hwOff) {
          warn.textContent = "La decodificación de video por hardware está apagada (perfil \"" + (gi.profile || "?") + "\" en Ajustes → Pantalla). Sin ella la mejora del driver no funciona.";
          warn.style.display = "";
          fixBtn.style.display = gi.profile === "nvidia" || gi.profile === "low_end" ? "" : "none";
        } else {
          warn.style.display = "none"; fixBtn.style.display = "none";
        }
        var list = found.length ? found : ["nvidia", "amd", "intel"];
        list.forEach(function (v, i) { vendorsBox.appendChild(vendorBlock(v, i === 0 && found.length > 0, gi && gi.panels && gi.panels[v])); });
      }

      K.onShow(panel, function () {
        paintState();
        if (info.getGpuInfo) info.getGpuInfo().then(render, function () { render(null); });
        else render(null);
      });
      return panel;
    });
})();
