"""Build a private, relocatable trainer. Never copy a development venv or profile."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

if sys.version_info[:2] != (3, 11) or sys.platform != "win32" or sys.maxsize < 2**32:
    sys.exit("Build with Windows x64 Python 3.11")
root = Path(__file__).resolve().parents[1]
cache = root / "tmp"
dest = cache / "win-trainer"
source = root / "resources/trainer"
lock = root / "scripts/windows-constraints.txt"
stamp = hashlib.sha256(Path(__file__).read_bytes() + lock.read_bytes() +
                       (source / "requirements.txt").read_bytes()).hexdigest()


def archive(name, url, digest):
    path = cache / name
    if not path.exists() or hashlib.file_digest(path.open("rb"), "sha256").hexdigest() != digest:
        subprocess.run(["curl.exe", "-fsSL", "--retry", "3", url, "-o", str(path)], check=True)
        if hashlib.file_digest(path.open("rb"), "sha256").hexdigest() != digest:
            sys.exit(f"Unexpected SHA-256 for {name}")
    return zipfile.ZipFile(path)


def build():
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with archive("python-embed.zip", "https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip",
                 "009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b") as z:
        z.extractall(dest)
    (dest / "python311._pth").write_text("python311.zip\n.\n..\nLib/site-packages\n", encoding="ascii")
    with archive("node.zip", "https://nodejs.org/dist/v24.15.0/node-v24.15.0-win-x64.zip",
                 "cc5149eabd53779ce1e7bdc5401643622d0c7e6800ade18928a767e940bb0e62") as z:
        for name in ("node.exe", "LICENSE"):
            (dest / ("NODE-LICENSE.txt" if name == "LICENSE" else name)).write_bytes(z.read("node-v24.15.0-win-x64/" + name))
    with archive("ffmpeg.zip", "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/"
                 "autobuild-2026-12-28-13-27/ffmpeg-n8.1.4-54-gc9f829d653-win64-lgpl-8.1.zip",
                 "900b7efbe9abc8cb7c78962a7e47759a76eaa1ac8322c2336a0d86fea984d7f6") as z:
        for name in ("bin/ffmpeg.exe", "bin/ffprobe.exe", "LICENSE.txt"):
            (dest / ("FFmpeg-LICENSE.txt" if name == "LICENSE.txt" else Path(name).name)).write_bytes(z.read(z.namelist()[0] + name))
    site = dest / "Lib/site-packages"
    subprocess.run([sys.executable, "-X", "utf8", "-m", "pip", "install", "--no-compile", "--disable-pip-version-check",
                    "--target", str(site), "-r", str(source / "requirements.txt"), "-c", str(lock),
                    "setuptools==80.9.0", "msvc-runtime==14.44.35112", "demucs==4.0.1",
                    *[f"https://download.pytorch.org/whl/cpu/{name}-2.2.2%2Bcpu-cp311-cp311-win_amd64.whl"
                      for name in ("torch", "torchaudio")]], check=True)
    for dll in site.glob("*.dll"):
        dll.replace(dest / dll.name)
    # Console wrappers embed the build host's absolute interpreter path.
    shutil.rmtree(site / "Scripts", ignore_errors=True)
    (dest / "runtime.sha256").write_text(stamp)


if not (dest / "runtime.sha256").exists() or (dest / "runtime.sha256").read_text() != stamp:
    build()
env = dict(os.environ, PATH=str(dest) + os.pathsep + os.environ["SystemRoot"] + r"\System32")
subprocess.run([str(dest / "python.exe"), "-B", "-c",
                "import faster_whisper, torch, torchaudio, demucs, edge_tts, yt_dlp, docx, pypdf, uvicorn, fastapi, azure.cognitiveservices.speech"],
               env=env, check=True)
for name in ("ffmpeg", "ffprobe", "node"):
    subprocess.run([str(dest / (name + ".exe")), "--version" if name == "node" else "-version"],
                   env=env, check=True, stdout=subprocess.DEVNULL)
