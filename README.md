# LuaTV para Windows

App de streaming de escritorio para **Windows**: TV en vivo, películas y series, con una interfaz pensada para PC (mouse y teclado).

## Cómo usarla
Ejecutá **`INICIAR LUATV.bat`** (o `data\LuaTV.exe`).

## Lo principal
- Interfaz estilo streaming: barra superior, banner destacado, filas de pósters y catálogo completo.
- Reproductor con barra de controles, atajos de teclado y **mini reproductor (PiP)** con la tecla `P`.
- Portadas e imágenes con caché local en disco y, opcionalmente, portadas de TMDB (ver `LEEME.txt`).
- `F1` muestra todos los atajos.

## Armar la app desde el código
El repositorio guarda solo el código de la app (`data/resources/app`). Los binarios de Electron y
FFmpeg no se suben porque superan el límite de tamaño de GitHub.

1. Descargá Electron **45.3.2** para Windows x64 (`electron-v45.3.2-win32-x64.zip`) desde los
   releases de `electron/electron` y descomprimilo dentro de `data/` (sin pisar `data/resources/app`).
   Borrá `data/resources/default_app.asar` si existe.
2. Renombrá `data/electron.exe` a `data/LuaTV.exe`.
3. Instalá las dependencias (requiere Node.js; también baja `ffmpeg.exe`):
   ```
   cd data/resources/app
   npm install
   ```
4. Ejecutá `INICIAR LUATV.bat`.
