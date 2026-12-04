@echo off
rem LuaTV - lanzador
setlocal EnableExtensions
cd /d "%~dp0data"
set "XUPER_SERVICE_PORT=8915"
set "XUPER_RELAY_PORT=8795"
set "XUPER_FFMPEG=%ProgramFiles%\Xuper TV PC\Tools\FFmpeg\bin\ffmpeg.exe"
if not exist "%XUPER_FFMPEG%" set "XUPER_FFMPEG="
if not defined XUPER_FFMPEG if exist "%~dp0data\resources\app\node_modules\ffmpeg-static\ffmpeg.exe" set "XUPER_FFMPEG=%~dp0data\resources\app\node_modules\ffmpeg-static\ffmpeg.exe"
if not defined XUPER_FFMPEG for /f "delims=" %%F in ('where ffmpeg.exe 2^>nul') do if not defined XUPER_FFMPEG set "XUPER_FFMPEG=%%F"
if defined XUPER_FFMPEG (
  set "XUPER_FFMPEG_PATH=%XUPER_FFMPEG%"
  set "FFMPEG_BIN=%XUPER_FFMPEG%"
  for %%D in ("%XUPER_FFMPEG%") do set "PATH=%%~dpD;%PATH%"
)
rem Verificacion de certificados HTTPS activada (recomendado).
rem Si algun canal o servidor deja de cargar por certificados invalidos,
rem quita "rem " al inicio de la linea siguiente (menos seguro):
rem set "XUPER_INSECURE_TLS=1"
start "" "LuaTV.exe"
endlocal
exit /b 0
