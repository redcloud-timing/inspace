"""Check the installed loopback service without developer tools or a user profile."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.request

trainer = Path(sys.argv[1]).resolve()
runtime = trainer / "runtime"
token = secrets.token_hex(32)
with tempfile.TemporaryDirectory() as data:
    env = dict(os.environ, PATH=str(runtime) + ";" + os.environ["SystemRoot"] + r"\System32",
               SPEAKHUB_TRAINER_DATA=data, SPEAKHUB_TRAINER_TOKEN=token)
    with subprocess.Popen([runtime / "python.exe", "-B", "-u", trainer / "server.py"],
                          cwd=trainer, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            port = json.loads(proc.stdout.readline())["port"]
            http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

            def call(route, payload=None):
                req = urllib.request.Request(f"http://127.0.0.1:{port}/api/{route}",
                    json.dumps(payload).encode() if payload else None,
                    {"x-speakhub-token": token, "Content-Type": "application/json"})
                with http.open(req, timeout=25) as response:
                    return json.load(response)

            for attempt in range(30):
                try:
                    health = call("capabilities")
                    break
                except urllib.error.URLError:
                    if attempt == 29:
                        raise
                    time.sleep(.25)
            assert all(health[k] for k in ("ok", "ffmpeg", "whisper", "demucs")), health
            assert call("voices")["en-US"]
            assert call("segment", {"text": "helloworld", "answer": "hello world"})["words"]
            assert (Path(data) / "media").is_dir()
            print("Packaged trainer ready, English voices and segmentation OK")
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
