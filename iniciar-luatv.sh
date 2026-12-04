#!/bin/sh
# LuaTV - lanzador para Linux
#   ./iniciar-luatv.sh             abre LuaTV
#   ./iniciar-luatv.sh --instalar  agrega LuaTV al menú de aplicaciones
#   ./iniciar-luatv.sh --quitar    lo saca del menú de aplicaciones

RAIZ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
DATA="$RAIZ/data"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONO="$DATA/resources/app/ui/images/brand/luatv-icon-256.png"

avisar() {
  echo "$1" >&2
  if [ ! -t 2 ] && command -v zenity >/dev/null 2>&1; then
    zenity --error --title="LuaTV" --no-wrap --text="$1" 2>/dev/null
  elif [ ! -t 2 ] && command -v kdialog >/dev/null 2>&1; then
    kdialog --title "LuaTV" --error "$1" 2>/dev/null
  fi
}

case "$1" in
  --instalar)
    mkdir -p "$APPS" || exit 1
    cat > "$APPS/luatv.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=LuaTV
Comment=TV en vivo, películas y series
Exec="$RAIZ/iniciar-luatv.sh"
Icon=$ICONO
Terminal=false
Categories=AudioVideo;Video;Player;TV;
StartupWMClass=LuaTV
EOF
    echo "Listo: LuaTV aparece en el menú de aplicaciones."
    exit 0 ;;
  --quitar)
    rm -f "$APPS/luatv.desktop"
    echo "LuaTV ya no aparece en el menú de aplicaciones."
    exit 0 ;;
esac

cd "$DATA" || { avisar "No se encontró la carpeta data junto al lanzador."; exit 1; }

export XUPER_SERVICE_PORT=8915
export XUPER_RELAY_PORT=8795

# FFmpeg: el incluido con LuaTV o, si falta, el del sistema.
FF="$DATA/resources/app/node_modules/ffmpeg-static/ffmpeg"
[ -x "$FF" ] || FF="$(command -v ffmpeg 2>/dev/null)"
if [ -n "$FF" ]; then
  export XUPER_FFMPEG_PATH="$FF"
  export FFMPEG_BIN="$FF"
fi

# Verificación de certificados HTTPS activada (recomendado).
# Si algún canal o servidor deja de cargar por certificados inválidos,
# quita "# " al inicio de la línea siguiente (menos seguro):
# export XUPER_INSECURE_TLS=1

# Sandbox de Chromium. Algunas distribuciones (Ubuntu 23.10 o más nuevo) no dejan usar
# el sandbox sin permisos; en ese caso chrome-sandbox tiene que ser de root con setuid.
EXTRA=""
if [ "$LUATV_NO_SANDBOX" = "1" ]; then
  EXTRA="--no-sandbox"
else
  DUENO="$(stat -c %u chrome-sandbox 2>/dev/null)"
  MODO="$(stat -c %a chrome-sandbox 2>/dev/null)"
  if [ "$DUENO" != "0" ] || [ "$MODO" != "4755" ]; then
    RESTRINGIDO="$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)"
    USERNS="$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)"
    if [ "$RESTRINGIDO" = "1" ] || [ "$USERNS" = "0" ]; then
      avisar "Tu sistema no deja usar el sandbox de LuaTV sin permisos.
Abre una terminal en la carpeta de LuaTV y ejecuta una sola vez:

  sudo chown root:root data/chrome-sandbox
  sudo chmod 4755 data/chrome-sandbox

Después vuelve a abrir LuaTV."
      exit 1
    fi
  fi
fi

exec ./LuaTV $EXTRA "$@"
