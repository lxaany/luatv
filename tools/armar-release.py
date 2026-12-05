#!/usr/bin/env python3
"""LuaTV — arma los archivos de un release en dist/.

    python tools/armar-release.py 1.3.0

Genera:
  LuaTV-<v>-windows-x64.zip   app completa para Windows (carpeta data/ del repo)
  LuaTV-<v>-linux-x64.zip     app completa para Linux. El runtime de Electron y el
                              ffmpeg de Linux se toman del zip de Linux del release
                              anterior en dist/ (no se descarga nada)
  luatv-app-<v>.tar.gz        solo resources/app, para actualizar desde la app
  luatv-update.json           datos de la actualización firmados (Ed25519)

Antes de armar: poner la versión en data/resources/app/package.json ("luatvVersion")
y escribir dist/release-<v>.md (la sección "## Novedades" se muestra en el aviso de
actualización de la app). Al final se actualiza el bloque "## SHA-256" de ese archivo.

Subir al release v<v> de GitHub los cuatro archivos (con ese nombre exacto de tag).
"""
import gzip, hashlib, io, json, os, re, stat, subprocess, sys, tarfile, time, zipfile

ELECTRON = "45.3.2"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
APP = os.path.join(ROOT, "data", "resources", "app")
TOP = "LuaTV/"
# Binarios que dependen del sistema: no van en el paquete de actualización.
KEEP = {"node_modules/ffmpeg-static/ffmpeg.exe", "node_modules/ffmpeg-static/ffmpeg",
        "node_modules/ffmpeg-static/ffmpeg.LICENSE"}
SKIP_NAMES = {"Thumbs.db", "desktop.ini", ".DS_Store", ".luatv-update.json"}


def vtuple(v):
    return tuple(int(x) for x in v.split("."))


def skip(name):
    return os.path.basename(name) in SKIP_NAMES or name.endswith((".log", ".tmp"))


def add_bytes(z, name, data, mode=0o644, unix=True):
    zi = zipfile.ZipInfo(name, time.localtime()[:6])
    zi.compress_type = zipfile.ZIP_DEFLATED
    if unix:
        zi.create_system = 3
        zi.external_attr = (stat.S_IFREG | mode) << 16
    z.writestr(zi, data, compresslevel=9)


def add_file(z, name, path, mode=0o644, unix=True):
    with open(path, "rb") as f:
        add_bytes(z, name, f.read(), mode, unix)


def app_files():
    for d, dirs, files in os.walk(APP):
        dirs.sort(); files.sort()
        for fn in files:
            p = os.path.join(d, fn)
            rel = os.path.relpath(p, APP).replace("\\", "/")
            if not skip(rel):
                yield rel, p


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def linux_base(ver):
    """Zip de Linux del release más nuevo anterior a ver."""
    best = None
    for fn in os.listdir(DIST):
        m = re.fullmatch(r"LuaTV-(\d+\.\d+\.\d+)-linux-x64\.zip", fn)
        if m and vtuple(m.group(1)) < vtuple(ver) and (best is None or vtuple(m.group(1)) > vtuple(best[0])):
            best = (m.group(1), os.path.join(DIST, fn))
    if not best:
        sys.exit("No hay un zip de Linux anterior en dist/ para tomar Electron y ffmpeg.")
    return best[1]


def build_linux(ver):
    base = linux_base(ver)
    out = os.path.join(DIST, f"LuaTV-{ver}-linux-x64.zip")
    ff = TOP + "data/resources/app/node_modules/ffmpeg-static/"
    with zipfile.ZipFile(out + ".tmp", "w") as z, zipfile.ZipFile(base) as bz:
        add_file(z, TOP + "iniciar-luatv.sh", os.path.join(ROOT, "iniciar-luatv.sh"), 0o755)
        add_file(z, TOP + "LEEME.txt", os.path.join(ROOT, "LEEME.txt"))
        for info in bz.infolist():
            n = info.filename
            if n.endswith("/") or n in (TOP + "iniciar-luatv.sh", TOP + "LEEME.txt"):
                continue
            if n.startswith(TOP + "data/resources/app/") and n not in (ff + "ffmpeg", ff + "ffmpeg.LICENSE"):
                continue
            mode = (info.external_attr >> 16) & 0o7777 or 0o644
            add_bytes(z, n, bz.read(info), mode)
        for rel, p in app_files():
            if rel == "node_modules/ffmpeg-static/ffmpeg.exe":
                continue
            add_file(z, TOP + "data/resources/app/" + rel, p, 0o755 if rel.endswith(".sh") else 0o644)
    os.replace(out + ".tmp", out)
    print("linux  ", os.path.getsize(out), "bytes (base: " + os.path.basename(base) + ")")
    return out


def build_windows(ver):
    out = os.path.join(DIST, f"LuaTV-{ver}-windows-x64.zip")
    data = os.path.join(ROOT, "data")
    with zipfile.ZipFile(out + ".tmp", "w") as z:
        add_file(z, TOP + "INICIAR LUATV.bat", os.path.join(ROOT, "INICIAR LUATV.bat"), unix=False)
        add_file(z, TOP + "LEEME.txt", os.path.join(ROOT, "LEEME.txt"), unix=False)
        for d, dirs, files in os.walk(data):
            dirs.sort(); files.sort()
            for fn in files:
                p = os.path.join(d, fn)
                rel = os.path.relpath(p, data).replace("\\", "/")
                if skip(rel):
                    continue
                add_file(z, TOP + "data/" + rel, p, unix=False)
    os.replace(out + ".tmp", out)
    print("windows", os.path.getsize(out), "bytes")
    return out


def build_package(ver):
    out = os.path.join(DIST, f"luatv-app-{ver}.tar.gz")
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as t:
        for rel, p in app_files():
            if rel in KEEP:
                continue
            ti = tarfile.TarInfo(rel)
            ti.size = os.path.getsize(p)
            ti.mtime = int(os.path.getmtime(p))
            ti.mode = 0o755 if rel.endswith(".sh") else 0o644
            with open(p, "rb") as f:
                t.addfile(ti, f)
    with open(out, "wb") as f:
        f.write(gzip.compress(raw.getvalue(), 9, mtime=0))
    print("paquete", os.path.getsize(out), "bytes")
    return out


def notes(ver):
    md = os.path.join(DIST, f"release-{ver}.md")
    if not os.path.exists(md):
        print("aviso: falta " + md + " (el aviso de la app no tendrá novedades)")
        return ""
    s = open(md, encoding="utf8").read()
    m = re.search(r"^## Novedades\s*\n(.*?)(?=^## )", s, re.S | re.M)
    return (m.group(1) if m else "").strip()


def manifest(ver, pkg):
    payload = {
        "app": "luatv",
        "version": ver,
        "date": time.strftime("%Y-%m-%d"),
        "electron": ELECTRON,
        "notes": notes(ver),
        "package": {"name": os.path.basename(pkg), "size": os.path.getsize(pkg), "sha256": sha256(pkg)},
    }
    tmp = os.path.join(DIST, f".payload-{ver}.json")
    with open(tmp, "w", encoding="utf8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    out = os.path.join(DIST, "luatv-update.json")
    try:
        subprocess.run(["node", os.path.join(ROOT, "tools", "firmar-actualizacion.js"), "firmar", tmp, out], check=True)
    finally:
        os.remove(tmp)
    return out


def update_sha_block(ver, files):
    md = os.path.join(DIST, f"release-{ver}.md")
    if not os.path.exists(md):
        return
    s = open(md, encoding="utf8").read()
    block = "## SHA-256\n```\n" + "".join(f"{sha256(p)}  {os.path.basename(p)}\n" for p in files) + "```\n"
    s = re.sub(r"## SHA-256\n```\n.*?```\n", lambda _: block, s, flags=re.S) if "## SHA-256" in s else s.rstrip("\n") + "\n\n" + block
    open(md, "w", encoding="utf8", newline="\n").write(s)
    print("SHA-256 actualizados en " + os.path.basename(md))


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]):
        sys.exit("uso: python tools/armar-release.py <versión, p. ej. 1.3.0>")
    ver = sys.argv[1]
    pj = json.loads(open(os.path.join(APP, "package.json"), encoding="utf-8-sig").read())
    if pj.get("luatvVersion") != ver:
        sys.exit(f'package.json dice luatvVersion "{pj.get("luatvVersion")}": cámbialo a "{ver}" antes de armar.')
    os.makedirs(DIST, exist_ok=True)
    win = build_windows(ver)
    lin = build_linux(ver)
    pkg = build_package(ver)
    man = manifest(ver, pkg)
    update_sha_block(ver, [win, lin, pkg])
    print("\nSubir al release v" + ver + ":")
    for p in (win, lin, pkg, man):
        print("  " + os.path.relpath(p, ROOT))


if __name__ == "__main__":
    main()
