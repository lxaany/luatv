<p align="center">
  <img src="data/resources/app/ui/images/brand/luatv-logo-512.png" alt="Logo de LuaTV" width="180">
</p>

<h1 align="center">LuaTV para Windows y Linux</h1>

<p align="center">
  App de streaming de escritorio para <b>Windows</b> y <b>Linux</b>: TV en vivo, películas y series,<br>
  con una interfaz pensada para PC (mouse, teclado y mando).
</p>

> **Proyecto base:** LuaTV parte de [XuperTV-webOS-Desktop](https://github.com/Jeremy200045/XuperTV-webOS-Desktop),
> el port para PC de la app de Smart TV (LG webOS). Gracias a su autor por el trabajo original.
> Esta versión le cambia la interfaz, agrega funciones nuevas y endurece la seguridad
> (verificación de certificados HTTPS y API local protegida con token).

## Descarga
En [Releases](https://github.com/lxaany/luatv/releases) hay dos zips:

| Sistema | Archivo |
|---|---|
| Windows 10/11 (64 bits) | `LuaTV-<versión>-windows-x64.zip` |
| Linux (64 bits) | `LuaTV-<versión>-linux-x64.zip` |

## Cómo usarla

### Windows
Descomprime el zip y ejecuta **`INICIAR LUATV.bat`** (o `data\LuaTV.exe`). Si aparece
"Windows protegió su PC", toca **Más información → Ejecutar de todas formas**.

### Linux
```sh
unzip LuaTV-<versión>-linux-x64.zip
cd LuaTV
./iniciar-luatv.sh              # abre LuaTV
./iniciar-luatv.sh --instalar   # (opcional) la agrega al menú de aplicaciones
```

En Ubuntu 23.10 o más nuevo el sistema no deja usar el sandbox de Chromium sin permisos. Si el
lanzador lo avisa, ejecuta una sola vez dentro de la carpeta `LuaTV`:

```sh
sudo chown root:root data/chrome-sandbox
sudo chmod 4755 data/chrome-sandbox
```

El ícono de la bandeja funciona en KDE, Cinnamon, XFCE y similares; en GNOME hace falta la
extensión AppIndicator.

Para armarla desde el código, mira [Armar la app desde el código](#armar-la-app-desde-el-código).

## Funciones
- **Interfaz estilo streaming** en blanco y negro: barra superior, banner destacado, filas de pósters
  y catálogo completo.
- **Seguir viendo**: progreso en las portadas y "Reanudar" en el detalle.
- **Series**: siguiente episodio con cuenta regresiva y botón "Saltar intro".
- **TV en vivo** con guía de programación (XMLTV): qué dan ahora, qué sigue y guía completa con `G`.
- **Radio en vivo**: miles de emisoras por país (directorio de radio-browser.info), búsqueda por nombre
  y "Mis radios". Pestaña Radio o tecla `R`.
- **Servidores propios**: agrega tu servidor Xtream, listas M3U (enlace o archivo) o un catálogo en JSON
  (Ajustes → Servidores propios). Cada uno es una pestaña con canales, películas y series; la contraseña
  se guarda cifrada.
- **TV Mundial**: canales abiertos de IPTV-Org y Free-TV por país y categoría.
- **Sonido**: amplificador hasta 200 % y perfiles Voces, Cine y Nocturno (teclas `A` y `O`).
- **Ahorro de datos**: limita la calidad a 720p, 480p o 360p (Ajustes → Mejora de video).
- **Carátulas de respaldo** sin clave (TVMaze, Jikan, iTunes) para títulos sin imagen.
- **Perfiles** con modo infantil, PIN y "¿Quién está viendo?".
- **Buscador** con búsquedas recientes y filtros por tipo, género y año.
- **Mini reproductor** del canal en vivo mientras navegas y **PiP** con la tecla `P`.
- **Tráileres** silenciados en el banner.
- **Sinopsis y puntajes** de TMDB en español (y de IMDb, Rotten Tomatoes y Metacritic con una clave
  de OMDb). Las claves son opcionales y se pegan en Ajustes.
- **Accesibilidad**: tamaño de texto, alto contraste, foco más visible, anuncios para lectores de
  pantalla y menos movimiento.
- **Atajos configurables** y soporte de mando de Xbox o PlayStation. `F1` muestra todos los atajos.
- Ícono en la bandeja del sistema, abrir al iniciar sesión y transmisión a televisores por DLNA.
- **Actualizaciones desde la app**: avisa cuando hay una versión nueva (Actualizar ahora o ir a GitHub)
  y, con la actualización automática activada en Ajustes, la descarga sin avisos y la instala al
  reiniciar. Cada paquete va firmado y la app rechaza los que no tienen una firma válida.

## Armar la app desde el código
El repositorio guarda solo el código de la app (`data/resources/app`). Los binarios de Electron y
FFmpeg no se suben porque superan el límite de tamaño de GitHub.

1. Descarga Electron **45.3.2** desde los releases de `electron/electron`:
   `electron-v45.3.2-win32-x64.zip` para Windows o `electron-v45.3.2-linux-x64.zip` para Linux.
   Descomprímelo dentro de `data/` (sin pisar `data/resources/app`) y borra
   `data/resources/default_app.asar`.
2. Renombra el ejecutable: `data/electron.exe` → `data/LuaTV.exe` en Windows, o
   `data/electron` → `data/LuaTV` en Linux.
3. Instala las dependencias en el mismo sistema donde la vas a usar (requiere Node.js; también
   baja FFmpeg para ese sistema):
   ```
   cd data/resources/app
   npm install
   ```
4. Ejecuta `INICIAR LUATV.bat` en Windows o `./iniciar-luatv.sh` en Linux.

### Publicar una versión
1. Cambia `luatvVersion` en `data/resources/app/package.json` y escribe `dist/release-<versión>.md`
   (la sección `## Novedades` es la que muestra el aviso de la app).
2. `python tools/armar-release.py <versión>` arma en `dist/` los zips de Windows y Linux, el paquete
   `luatv-app-<versión>.tar.gz` y `luatv-update.json`, firmado con la clave de
   `~/.luatv/clave-actualizaciones.pem` (se crea una sola vez con
   `node tools/firmar-actualizacion.js clave`).
3. Sube los cuatro archivos a un release con el tag `v<versión>`.

## Créditos
- Proyecto original: [Jeremy200045/XuperTV-webOS-Desktop](https://github.com/Jeremy200045/XuperTV-webOS-Desktop).
- [Electron](https://www.electronjs.org/), [hls.js](https://github.com/video-dev/hls.js),
  [mpegts.js](https://github.com/xqq/mpegts.js) y [FFmpeg](https://ffmpeg.org/).
- Datos de películas y series: [TMDB](https://www.themoviedb.org/) y [OMDb](https://www.omdbapi.com/).
  LuaTV no está avalada ni certificada por TMDB.
