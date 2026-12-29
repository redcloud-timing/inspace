"""SpeakHub-owned loopback service. No project files are served."""
import importlib.util
import json
import os
import secrets
import shutil
import socket
import threading
import sys

import uvicorn
from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
import engine

# Initialize native DLLs on the main thread before the stdin watcher / worker pool.
# NumPy's first import can hang in a Windows worker while another thread reads stdin.
import faster_whisper
import torch
import torchaudio

token = os.environ["SPEAKHUB_TRAINER_TOKEN"]

engine.AZURE_ENV_KEY = None  # Credentials are owned by Electron, not a user-locked environment setting.

@engine.app.middleware("http")
async def authenticate(request: Request, call_next):
    if not secrets.compare_digest(request.headers.get("x-speakhub-token", ""), token):
        return JSONResponse(status_code=401, content={"message": "Unauthorized"})
    return await call_next(request)

@engine.app.get('/api/capabilities')
async def capabilities():
    return {"ok": True, "azure": bool(engine.AZURE_KEY), "region": engine.AZURE_REGION,
            "ffmpeg": bool(shutil.which('ffmpeg')),
            "demucs": importlib.util.find_spec('demucs') is not None,
            "whisper": importlib.util.find_spec('faster_whisper') is not None}

engine.app.mount('/media', StaticFiles(directory=str(engine.MEDIA)), name='media')

if __name__ == '__main__':
    # A pipe closes even when Electron crashes, preventing orphan services.
    def parent_pipe():
        try:
            sys.stdin.buffer.read()
        finally:
            os._exit(0)
    threading.Thread(target=parent_pipe, daemon=True).start()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    print(json.dumps({"port": port}), flush=True)
    sock.listen(128)
    server = uvicorn.Server(uvicorn.Config(engine.app, access_log=False, log_level='error'))
    server.run(sockets=[sock])
