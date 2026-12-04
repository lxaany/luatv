# LuaTV (PC) — contexto del proyecto

App de streaming de escritorio para Windows (TV en vivo + catálogo de películas/series).
Nombre del producto: **LuaTV** (antes "XuperTV" / "Super TV"). Los identificadores internos
(`XUPER_*`, `XUPERTV_API`, `window.__xuper`, `X-Xuper-Token`) se mantienen a propósito.
Es un port de una app web para Smart TV (LG webOS) empaquetada con **Electron 45.3.2**.
El código JS está sin compilar dentro de `data/resources/app/` (no hay `.asar`).

Idioma del proyecto: español (UI, comentarios, mensajes).
Commits: no agregar "Co-authored-by" ni menciones a herramientas de IA.

## Estructura

```
INICIAR LUATV.bat              lanzador (define variables de entorno y abre el .exe)
LEEME.txt / README.md
data/
  LuaTV.exe, LuaTV_wer.dll     electron.exe renombrado (sin cambios)
  ffmpeg.dll, *.pak, locales/  runtime de Electron/Chromium
  resources/app/
    package.json               "main": "main.js"
    main.js                    proceso principal de Electron
    image-cache.js             (NUEVO) caché de imágenes: protocolo luaimg://, achica y guarda en disco
    build/icon.ico             ícono de ventana (mascota de LuaTV)
    preload.js                 puente seguro → window.xuperDesktopInfo
    desktop-dlna.js            descubrir televisores y transmitir por DLNA
    service/                   servicio Node (corre dentro del proceso principal)
      index.js                 servidor HTTP de la API local + registro de métodos
      compat/webos-service.js  emula el bus de servicios de webOS
      magis.js                 cliente del portal de catálogo/canales principal
      upstream.js, tvplus.js, tigre-argentina.js, moviezone.js, live-fallback.js
                               otras fuentes de canales/VOD y fallbacks
      proxy.js                 proxy de medios (HLS/TS) en puerto aleatorio
      ffmpeg-relay.js          relay ffmpeg → TS/MP4 en 127.0.0.1:8795
      ts-indexer.js, catalog-backup/   índice de TS y catálogo de respaldo local
      dnsx.js                  resolución DNS-over-HTTPS propia
      netdiag.js               diagnóstico de red
      updater.js               chequeo de versión contra releases de GitHub
      epg.js                   (NUEVO) guía XMLTV: descarga (gzip), cruza nombres de canales, método `epg`
    node_modules/ffmpeg-static/ffmpeg.exe   FFmpeg 9.0.2 (build de gyan.dev)
    ui/
      index.html               una sola página; carga CSS y JS en orden
      config/api.js            window.XUPERTV_API (modo, serviceUrl, timeouts)
      js/app.js                lógica principal de la UI — MINIFICADO, 1 línea, ~274 KB
      js/desktop-controls.js   barra del reproductor para PC, atajos del reproductor
      js/desktop-compat.js     shims (PalmSystem.platformBack → Escape, etc.)
      js/desktop-window.js     tamaño/pantalla completa de la ventana
      js/desktop-media.js, js/desktop-video-intercept.js, js/webOSTV.js   soporte de video/compat
      js/desktop-ui.js         (NUEVO) mejoras de interfaz para PC
      js/luatv-keys.js         (NUEVO) atajos configurables + mando (Gamepad API); se carga antes de desktop-controls.js
      js/luatv-kit.js          (NUEVO) window.LuaKit: controles, registro de paneles de Ajustes, svc() a la API local
      js/luatv-art.js          (NUEVO) TMDB (portadas, sinopsis, puntajes, tráileres) + OMDb + window.LuaSettings
      js/luatv-watch.js        (NUEVO) Seguir viendo, siguiente episodio con cuenta regresiva, Saltar intro
      js/luatv-live.js         (NUEVO) guía de programación en la TV en vivo (window.LuaGuide)
      js/luatv-profiles.js     (NUEVO) perfiles (infantil, PIN, "¿Quién está viendo?")
      js/luatv-search.js       (NUEVO) buscador: recientes, filtros por tipo/género/año
      js/luatv-extras.js       (NUEVO) accesibilidad, mini reproductor, tráileres del banner, panel Escritorio
      js/pc-theme.js           (NUEVO) tema estilo streaming: navbar, hero, PiP, OSD del reproductor
      css/style.css, clean.css, ui-refresh.css, settings-3196.css, desktop-patches.css
      css/desktop-ui.css       (NUEVO) estilos de las mejoras para PC
      css/pc-theme.css         (NUEVO) tema visual completo
      css/luatv-features.css   (NUEVO) estilos de todas las funciones luatv-*.js
```

## Arquitectura

- `main.js` crea la ventana (sandbox, `contextIsolation`, sin `nodeIntegration`, IPC validado),
  fija variables de entorno y hace `require("./service/index.js")`: el servicio corre en el
  mismo proceso que Electron.
- La UI (`file://.../ui/index.html`) habla con el servicio por HTTP:
  `GET http://127.0.0.1:8915/<metodo>?q=<json>` (XHR en `app.js`, función que arma la URL con
  `devServiceUrl`). Respuestas JSON con `returnValue` / `errorText`.
- Video: hls.js / mpegts.js en el renderer. Los streams pasan por `proxy.js` (puerto aleatorio,
  rutas `/media/<id>`) o por el relay ffmpeg (`127.0.0.1:8795`, rutas `/s/`, `/t/`).
- DLNA: `desktop-dlna.js` levanta un bridge en `0.0.0.0:<aleatorio>` que solo re-sirve streams
  del motor local (`/media/`, `/hls/`, `/s/`, `/t/`).
- La UI está diseñada sobre un lienzo de **1920×1080** que `app.js` escala a la ventana.
  Todas las medidas CSS dentro de `#app` son en esas unidades.
- Navegación estilo TV: elementos `.focusable`, clase `.is-focused`, `el._activate()`.
  El mouse ya está soportado en `app.js` (mouseover = foco, click = activar, rueda = scroll).
- Pantallas: `<section id="screen-...">` con clase `is-active`
  (`screen-home`, `screen-search`, `screen-detail`, `screen-player`, `screen-settings`, ...).
- Home: menú lateral `#home-tabs` (`.is-expanded` / `.is-collapsed`), páginas en
  `#home-pages > .home-page` (`.is-current`). La página 0 es TV en vivo (`.live-list`).
- Teclado: `app.js` escucha `keydown` en `document` (burbuja); `desktop-controls.js` y
  `desktop-ui.js` escuchan en `window` en fase de captura (corren antes).

## Variables de entorno

| Variable | Uso |
|---|---|
| `XUPER_SERVICE_PORT` | puerto de la API local (8915) |
| `XUPER_RELAY_PORT` | puerto del relay ffmpeg (8795) |
| `XUPER_USERDATA_DIR` | carpeta de datos del usuario |
| `XUPER_FFMPEG_PATH` | ruta a ffmpeg (por defecto ffmpeg-static) |
| `XUPER_API_TOKEN` | token de la API local (lo genera `main.js`, no setear a mano) |
| `XUPER_INSECURE_TLS=1` | desactiva la verificación de certificados (opción de escape en el .bat) |

## Cambios ya hechos sobre la versión original

1. **Verificación TLS reactivada** en todo `service/` (antes `rejectUnauthorized:false`).
   Ahora es `rejectUnauthorized: process.env.XUPER_INSECURE_TLS !== "1"`.
2. **API local con token**: `main.js` genera un token aleatorio por sesión, lo pone en
   `XUPER_API_TOKEN` e inyecta el header `X-Xuper-Token` con
   `session.defaultSession.webRequest.onBeforeSendHeaders` en los pedidos de la app a
   `127.0.0.1:<XUPER_SERVICE_PORT>`. `service/index.js` responde 403 si falta o no coincide
   (comparación con `crypto.timingSafeEqual`, después del manejo de `OPTIONS`).
   `waitForService` en `main.js` también manda el header.
3. **Eliminado**: `service/devmode.js` (función específica de TVs LG), el instalador de
   actualizaciones de webOS en `updater.js` (`applyUpdate` ahora devuelve error) y el
   override que bloqueaba `process.exit`. `devModeStatus`/`devModeRenew` quedan como stubs.
   El botón "Actualizar ahora" abre `pageUrl` (página del release en github.com) en el navegador.
4. **Interfaz para PC** (`ui/js/desktop-ui.js` + `ui/css/desktop-ui.css`, cargados al final de
   `index.html`):
   - Menú lateral colapsado como franja de 140px; las páginas de catálogo se corren con
     `translate: 140px 0; scale: .927` (clase `.pc-vod` en `#home-pages`). La TV en vivo no se toca.
   - Tooltips automáticos desde `aria-label` y títulos de pestañas (MutationObserver).
   - Buscador: foco real en `#kb-edit-input` al entrar; las letras sin foco van al campo;
     flecha abajo desde el campo vuelve a la navegación de la UI.
   - `Ctrl+F` y `/` abren la búsqueda; `F1` / `?` abren un panel de atajos; botón atrás del
     mouse = volver (`PalmSystem.platformBack`).
   - Hover/cursor en botones, ellipsis en nombres de canales, texto de ayuda del menú para PC.

5. **Tema estilo streaming de PC** (`ui/js/pc-theme.js` + `ui/css/pc-theme.css`, cargados al final):
   - Fondo #141414, acento rojo, Segoe UI. Título de ventana "LuaTV".
   - Navbar superior horizontal (`#home-tabs`) con logo; pestañas renombradas por JS
     (el texto original queda en `data-pc-raw`) y una extra "Explorar todo" que abre el catálogo completo.
   - Páginas de catálogo (`.pc-vod`): hero rotativo (`.pc-hero`, toma los `_item` de los `.bento`,
     que quedan ocultos) con Reproducir / Más información, filas horizontales de pósters, flechas de mouse.
   - TV en vivo: video grande a la izquierda y lista de canales a la derecha.
   - Detalle, buscador (barra superior + grilla de 7 columnas), Ajustes y "Explorar todo" restilizados.
   - Ajustes: textos de TV reemplazados por textos de PC (`syncSettings`), badge "LG webOS" oculto.
   - Reproductor: barra con íconos SVG (`ICON` en desktop-controls.js), se oculta a los 3,2 s sin
     movimiento (`.pc-idle`), OSD central (`window.pcPlayerOsd`), botón Volver arriba a la izquierda.
     `window.__pcPlayer` expone isVod/togglePlay/seekBy/setSpeed.
   - **PiP**: botón en la barra, tecla P, y "Mini reproductor" en vivo (`window.pcTogglePip`).
     Usa `requestPictureInPicture()`; se cierra al salir del reproductor porque app.js detiene el video.
6. **updater.js**: `package.json` tiene BOM y `JSON.parse` fallaba, así que la versión caía en "1.0.1"
   y el aviso de actualización salía en cada arranque. Ahora se quita el BOM antes de parsear.

7. **Renombre a LuaTV**: textos visibles, título, splash y navbar con la mascota
   (`ui/images/brand/luatv-logo.svg`; la versión con borde blanco es `luatv-logo-outline.svg` → `luatv-logo-512.png`, `luatv-icon-256.png` y `build/icon.ico`; sin círculo),
   `package.json` (`productName: "LuaTV"`), exe, .bat, README/LEEME, ícono.
   La carpeta de datos pasa a `%APPDATA%LuaTV`; `main.js` copia una vez la de "Super TV" (sin cachés)
   si la nueva no tiene `Local Storage`.
8. **Caché de imágenes** (`image-cache.js`, se instala en `main.js` antes de crear la ventana):
   `webRequest.onBeforeRequest` redirige toda imagen remota a `luaimg://cache/?u=<url>`; el handler descarga
   con una sesión aparte (`luatv-image-fetch`, sin la redirección), achica con `nativeImage`
   (retratos ≤520 px de alto, apaisadas ≤1600 px de ancho; PNG conserva transparencia) y guarda en
   `<userData>/image-cache` (límite 600 MB, poda por antigüedad). Si falla, redirige al original.
   `CACHE_VERSION` invalida lo guardado al cambiar tamaños. Los fondos del catálogo pesaban hasta 2,6 MB (4K).
9. **Salir del reproductor**: app.js escucha el teclado en `document`; los "Escape" sintéticos se mandaban a
   `window` y no llegaban (botón Volver, `PalmSystem.platformBack`, botón atrás del mouse). Ahora van a `document`.
   Al salir, app.js deja `#screen-player.is-mini` (vista previa pausada sobre el detalle): el tema la oculta,
   y `desktop-controls.js`, `desktop-ui.js` y `pc-theme.js` no tratan el modo mini como reproductor activo.

10. **Actualizaciones desactivadas**: `checkUpdate` en `updater.js` responde siempre "sin actualización" y app.js ya no
   llama a `on(!0)` al arrancar (los releases del proyecto original reemplazarían LuaTV).
11. **Barra de scroll** vertical estilizada (pc-theme.css). Chromium ignora `::-webkit-scrollbar` si hay
   `scrollbar-width`/`scrollbar-color`, por eso se fuerzan a `auto`.
12. **Ajustes reorganizados**: el arreglo `Y` de app.js define el menú (Preferencias / Tu contenido / Sistema); se quitaron
   VIP, cuenta, compartir y otros. app.js llama `window.LuaSettings.extend(nt)` antes de agregar los paneles e
   `icon(id)` como respaldo de íconos: así `luatv-art.js` agrega los paneles `covers` y `about` sin tocar app.js.
   `Cr("history",!0)` abre Mi lista (antes por índice).
13. **Portadas de TMDB** (opcional): el usuario pega su clave v3 o token v4 en Ajustes → Portadas e imágenes
   (`localStorage["luatv.tmdbKey"]`, se valida contra `/configuration`). Con clave, pósters (w342), hero y detalle
   (w1280) salen de TMDB, con caché de búsquedas en `luatv.tmdb.v1:*`; sin clave se usan las del servidor.
   IPC `luatv:image-cache:stats`/`clear` (preload: `getImageCacheStats`, `clearImageCache`).
14. **Integrado de la v2.1.0 del proyecto original** (release zip; el tag apunta al mismo commit que v2.0.0):
   - `ffmpeg-relay.js` completo (baja latencia, `?h264=1`, endpoint `/fix?src=`, origen restringido).
   - `dnsx.js` (caché más larga, carrera DNS del sistema vs DoH) **con** la verificación TLS de LuaTV.
   - `desktop-video-intercept.js` (agrega `h264=1` con `window.__xtFixVideoActive`, guarda `__xtRawSrc`).
     Agregado nuestro: si quedan varios `start=` se deja el último (si no, al adelantar volvía atrás).
   - app.js: `Yl()` calcula la posición real en URLs del relay; watchdog del Modo Fluido 15→25 s.
   - Botón "Reparar video" (`#desktop-fix-video`, clase `.is-on` activo) en desktop-controls.js: pasa a H.264 a mano
     o solo si a los 6,5 s no hay imagen (videos HEVC).
   - Perfil NVIDIA en main.js: `disable-accelerated-video-decode` (corrupción en HEVC).
   - **No** integrado: devmode.js, `rejectUnauthorized:!1`, disney-theme.css y el layout nuevo.

15. **Tema monocromo** (blanco y negro, sin rojos ni azules): en `pc-theme.css` el acento es `--pc-accent` (#fff)
   con `--pc-on-accent` (#0a0a0a) para el texto encima. En los CSS originales (style, clean, ui-refresh,
   settings-3196, desktop-patches, desktop-ui) los colores saturados se pasaron a gris de igual luminancia y los
   fondos de acento a blanco con texto negro (conversión por script; el diff está en git).
   - Placeholders `assets/original/common/bg_placehoder_vertical.png` (mascota tenue sobre gris oscuro) e
     `img_thubnail_default.png` (gris oscuro) reemplazan a los de Xuper.
   - Detalle: géneros y países se traducen (`translateDetail`); con títulos largos se agregan
     `.pc-compact`/`.pc-compact2` a `#screen-detail` hasta que el texto no tape los botones (`fitDetail`).
   - Hero: la carga del fondo usa `showSeq` (la última llamada gana) porque la lista se rearma mientras carga.
   - TV en vivo: estrellas discretas (blancas si es favorito), logos sobre #262626.

16. **Funciones nuevas** (archivos `luatv-*.js`, estilos en `luatv-features.css`). Paneles de Ajustes nuevos (arreglo `Y`
   de app.js): `watchopts`, `a11y`, `controls` (Preferencias), `profiles`, `guide` (Tu contenido), `desktop` (Sistema);
   se registran con `LuaKit.panel(id, icono, fábrica)` y `LuaSettings.extend` los agrega.
   - app.js expone en `__xuper`: `playEpisode`, `seekAbs`, `position`, `duration`, `seasonEpisodes(item)`, `openItem(item)`.
     `Ql` (adelantar) usa la posición real (`Yl`) y la duración del relay; `Bo` marca `ee.epSwitchAt` y `ji` no guarda historial
     en los 8 s siguientes (si no, el capítulo nuevo arrancaba en la posición del anterior).
   - **Seguir viendo / siguiente episodio** (luatv-watch.js): progreso en `luatv.progress.v1`; cuenta regresiva al final y
     "Saltar intro" solo con el video realmente reproduciendo (`videoPlaying`). Una película es serie solo si tiene >1 capítulo o temporada.
   - **Guía (EPG)**: URL XMLTV en `luatv.epg.url`; `service/epg.js` cachea 3 h en memoria y en `<userData>/epg-cache`.
     Línea "ahora" en cada canal, barra Ahora/A continuación bajo el video, línea en `#player-infobar`, guía completa con G.
   - **Perfiles**: `luatv.profiles` + copia por perfil en `luatv.pdata.<id>` (historial, progreso, búsquedas); cambiar recarga la app.
   - **Buscador**: `luatv.search.recent`; con filtros se usa una grilla propia (`.lua-sgrid`).
   - **Atajos/mando**: `luatv.keys.v1`, `luatv.gamepad`. Flechas, Enter y Esc no se pueden reasignar.
   - **Accesibilidad** (`luatv.a11y`): clases `lua-text-1/2`, `lua-contrast`, `lua-reduce-motion`, `lua-focus-strong` en `<html>`,
     anuncios por aria-live (`.lua-sr`) y `window.__luaBarMs` (tiempo visible de la barra del reproductor).
   - **Mini reproductor** (`luatv.mini`): `window.__luaMiniKeep` (llamado desde app.js en vez de `Ha()`) mueve el video en vivo a `.lua-mini`.
   - **Tráileres** (`luatv.trailers`): iframe youtube-nocookie en el banner. Mientras espera (`.lua-trailer-wait`) o reproduce
     (`.lua-trailer-on`) el banner no rota ni se rearma con la rotación de bentos de app.js (cada 5 s), y lo mismo con "Reducir
     movimiento". `mute=1` no se respeta: se silencia por postMessage (`ytCmd`, enablejsapi). main.js manda Referer a YouTube.
   - **Metadatos**: sinopsis es-MX y puntaje de TMDB (`luatv.tmdbd.v1:`); con clave de OMDb (`luatv.omdbKey`) también IMDb,
     Rotten Tomatoes y Metacritic.
   - **Bandeja**: `closeToTray` en `window-settings.json` (IPC `luatv:desktop:get/set`), iniciar con Windows (`setLoginItemSettings`).
     Una segunda instancia muestra la ventana. El último canal ya lo recordaba app.js (`liveChannel`).
   - `window.firstFocusable` (luatv-kit.js) arregla el error "firstFocusable is not defined" de app.js.
   - Pruebas: con la ventana tapada Chromium pausa `requestAnimationFrame` y el tema no se aplica; lanzar con
     `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding`.

Respaldo de la app previa al tema: `_respaldo/app-original-20261203-2150.tar` (sin node_modules).

## Cómo probar sin Windows

- Servicio: `node -e 'process.env.XUPER_USERDATA_DIR="/tmp/x";process.env.XUPER_SERVICE_PORT="8915";require("./data/resources/app/service/index.js")'`
  y `curl http://127.0.0.1:8915/ping` (sin `XUPER_API_TOKEN` no se exige token).
- UI: abrir `ui/index.html` en Chrome/Playwright con `--allow-file-access-from-files` y un stub de
  `window.xuperDesktopInfo` (ver `preload.js` para la forma del objeto). Sin red solo se ve el
  catálogo empaquetado y placeholders.
- `node --check` sobre cada archivo JS después de editar.
- Ojo con los finales de línea: `ui/index.html` usa CRLF; mantenerlos.

## Recomendaciones de trabajo

- No editar la lógica profunda de `app.js` (minificado). Preferir archivos nuevos que se carguen
  después y operen sobre el DOM, como `desktop-ui.js`. Para cambios puntuales en `app.js`, reemplazos
  exactos de strings verificando que aparezcan una sola vez.
- No validado todavía en Windows real: la inyección del token vía `webRequest` y qué fuentes fallan
  con TLS estricto. Es lo primero a probar.

## Pendientes / ideas

- Proteger también el relay (`/abort` en 8795) con el mismo token.
- Quitar la consulta de IP pública a `api.ipify.org` en `netdiag.js`.
- Ajustes de UI: tamaño de íconos del header, pantalla de detalle, buscador sin teclado en pantalla.
- Rendimiento: caché de imágenes/catálogo, arranque.
- Importar listas M3U propias / agregar un servidor Jellyfin como fuente.
