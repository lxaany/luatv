<p align="center">
  <img src="data/resources/app/ui/images/brand/luatv-logo-512.png" alt="Logo de LuaTV" width="180">
</p>

<h1 align="center">LuaTV para Windows</h1>

<p align="center">
  App de streaming de escritorio para <b>Windows</b>: TV en vivo, películas y series,<br>
  con una interfaz pensada para PC (mouse, teclado y mando).
</p>

> **Proyecto base:** LuaTV parte de [XuperTV-webOS-Desktop](https://github.com/Jeremy200045/XuperTV-webOS-Desktop),
> el port para PC de la app de Smart TV (LG webOS). Gracias a su autor por el trabajo original.
> Esta versión le cambia la interfaz, agrega funciones nuevas y endurece la seguridad
> (verificación de certificados HTTPS y API local protegida con token).

## Cómo usarla
Ejecuta **`INICIAR LUATV.bat`** (o `data\LuaTV.exe`). Para armarla desde el código, mira
[Armar la app desde el código](#armar-la-app-desde-el-código).

## Funciones
- **Interfaz estilo streaming** en blanco y negro: barra superior, banner destacado, filas de pósters
  y catálogo completo.
- **Seguir viendo**: progreso en las portadas y "Reanudar" en el detalle.
- **Series**: siguiente episodio con cuenta regresiva y botón "Saltar intro".
- **TV en vivo** con guía de programación (XMLTV): qué dan ahora, qué sigue y guía completa con `G`.
- **Perfiles** con modo infantil, PIN y "¿Quién está viendo?".
- **Buscador** con búsquedas recientes y filtros por tipo, género y año.
- **Mini reproductor** del canal en vivo mientras navegas y **PiP** con la tecla `P`.
- **Tráileres** silenciados en el banner.
- **Sinopsis y puntajes** de TMDB en español (y de IMDb, Rotten Tomatoes y Metacritic con una clave
  de OMDb). Las claves son opcionales y se pegan en Ajustes.
- **Accesibilidad**: tamaño de texto, alto contraste, foco más visible, anuncios para lectores de
  pantalla y menos movimiento.
- **Atajos configurables** y soporte de mando de Xbox o PlayStation. `F1` muestra todos los atajos.
- Ícono en la bandeja del sistema, iniciar con Windows y transmisión a televisores por DLNA.

## Armar la app desde el código
El repositorio guarda solo el código de la app (`data/resources/app`). Los binarios de Electron y
FFmpeg no se suben porque superan el límite de tamaño de GitHub.

1. Descarga Electron **45.3.2** para Windows x64 (`electron-v45.3.2-win32-x64.zip`) desde los
   releases de `electron/electron` y descomprímelo dentro de `data/` (sin pisar `data/resources/app`).
   Borra `data/resources/default_app.asar` si existe.
2. Renombra `data/electron.exe` a `data/LuaTV.exe`.
3. Instala las dependencias (requiere Node.js; también baja `ffmpeg.exe`):
   ```
   cd data/resources/app
   npm install
   ```
4. Ejecuta `INICIAR LUATV.bat`.

## Créditos
- Proyecto original: [Jeremy200045/XuperTV-webOS-Desktop](https://github.com/Jeremy200045/XuperTV-webOS-Desktop).
- [Electron](https://www.electronjs.org/), [hls.js](https://github.com/video-dev/hls.js),
  [mpegts.js](https://github.com/xqq/mpegts.js) y [FFmpeg](https://ffmpeg.org/).
- Datos de películas y series: [TMDB](https://www.themoviedb.org/) y [OMDb](https://www.omdbapi.com/).
  LuaTV no está avalada ni certificada por TMDB.
