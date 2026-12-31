"""Bounded, structured task events. Never forward downloader logs, URLs or tokens."""
from contextlib import contextmanager
from contextvars import ContextVar
import json
import math
import threading
import time
import uuid

current_task = ContextVar('trainer_task', default=None)


class TaskProgress:
    def __init__(self, task_id, proxy=None, sink=None):
        self.task_id = str(uuid.UUID(task_id))
        self.proxy = proxy
        self.sink = sink or (lambda event: print(json.dumps(event), flush=True))
        self.lock = threading.Lock()
        self.phase = self.sequence = 0
        self.last_emit = 0
        self.data = {}
        self.alignment = {}
        self.closed = False

    def update(self, stage=None, reset=False, **values):
        with self.lock:
            if self.closed:
                return
            changed = stage is not None and stage != self.data.get('stage')
            if changed or reset:
                download_detail = self.data.get('detail') if stage in ('downloading', 'converting') and self.data.get('detail') in ('range', 'full', 'retry-full') else None
                if self.data.get('stage') == 'aligning' and 'totalWindows' in self.data:
                    self.alignment = {key: self.data[key] for key in ('completedWindows', 'totalWindows', 'percent') if key in self.data}
                self.phase += 1
                self.data = {'stage': stage or self.data.get('stage', 'starting')}
                if download_detail:
                    self.data['detail'] = download_detail
                if stage == 'aligning':
                    self.data.update(self.alignment)
            for key, value in values.items():
                if key == 'detail' and value in ('range', 'full', 'retry-full', 'recognition', 'alignment'):
                    self.data[key] = value
                elif key in ('percent', 'downloadedBytes', 'totalBytes', 'speedBytesPerSecond', 'etaSeconds',
                             'processedSeconds', 'totalSeconds', 'completedWindows', 'totalWindows'):
                    if isinstance(value, (int, float)) and math.isfinite(value) and value >= 0:
                        self.data[key] = min(100., float(value)) if key == 'percent' else float(value)
                elif key == 'totalBytesEstimated' and isinstance(value, bool):
                    self.data[key] = value
            now = time.monotonic()
            if not changed and not reset and now-self.last_emit < .25 and self.data.get('percent') != 100:
                return
            self.sequence += 1
            self.last_emit = now
            self.sink({'event': 'trainer-progress', 'taskId': self.task_id, 'sequence': self.sequence,
                       'phase': self.phase, **self.data})


@contextmanager
def task_scope(task_id=None, proxy=None, sink=None):
    task = TaskProgress(task_id, proxy, sink) if task_id else None
    token = current_task.set(task)
    try:
        if task:
            task.update('resolving')
        yield task
    finally:
        if task:
            task.closed = True
        current_task.reset(token)


def report(stage=None, **values):
    task = current_task.get()
    if task:
        task.update(stage, **values)


@contextmanager
def ffmpeg_progress(path, seconds=None):
    """Read FFmpeg's machine progress file without parsing human stderr.

    FFmpeg writes its output audio faster than playing; total_size is the bytes
    already written. For re-encoded range downloads the selected range has a
    known media duration, so bytes/duration gives an estimated final size. The
    estimate is only reported during a real download stage, never while the
    same progress file is reused by the MP3 conversion or a local crop.
    """
    task = current_task.get()
    stopped = threading.Event()
    def watch():
        last_out = last_bytes = None
        sampled_bytes = None
        sampled_at = None
        while not stopped.wait(.25):
            try:
                with open(path, 'rb') as stream:
                    stream.seek(0, 2)
                    stream.seek(max(0, stream.tell()-8192))
                    raw = stream.read().decode('ascii', errors='ignore')
                values = dict(line.split('=', 1) for line in raw.splitlines() if '=' in line)
                out = float(values.get('out_time_us', 'nan'))/1000000
                if not math.isfinite(out):
                    continue
                out = max(0., out)
                try:
                    size = int(values.get('total_size', ''))
                    if size < 0:
                        size = None
                except ValueError:
                    size = None
                if out == last_out and (size is None or size == last_bytes):
                    continue
                last_out = out
                downloading = bool(task and task.data.get('stage') in ('starting', 'resolving', 'downloading'))
                metrics = {'processedSeconds': out}
                if seconds and seconds > 0:
                    metrics.update(totalSeconds=seconds, percent=min(99.9, out/seconds*100))
                if downloading and size is not None:
                    now = time.monotonic()
                    speed = None
                    if last_bytes is not None and size > last_bytes:
                        if sampled_bytes is not None and sampled_at is not None and now > sampled_at:
                            speed = (size - sampled_bytes)/(now - sampled_at)
                        sampled_bytes, sampled_at = size, now
                    elif last_bytes is None:
                        sampled_bytes, sampled_at = size, now
                    last_bytes = size
                    metrics['downloadedBytes'] = size
                    if speed is not None and math.isfinite(speed) and speed >= 0:
                        metrics['speedBytesPerSecond'] = speed
                    # Ignore the first unstable sample; a re-encoded audio stream
                    # reaches its steady bitrate quickly and then estimates well.
                    if size > 0 and seconds and seconds > 0 and out >= min(1., seconds * .1):
                        total = max(size, size * seconds / out)
                        metrics.update(totalBytes=total, totalBytesEstimated=True)
                        if speed and total > size:
                            metrics['etaSeconds'] = (total - size)/speed
                if task:
                    task.update('downloading' if task.data.get('stage') in ('starting', 'resolving') else None, **metrics)
            except (OSError, ValueError):
                pass
    thread = threading.Thread(target=watch, daemon=True)
    if task:
        thread.start()
    try:
        yield
    finally:
        stopped.set()
        if task:
            thread.join(timeout=1)
