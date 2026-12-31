"""
英语听说训练器 · 后端
第一步：提供自然 TTS（Edge TTS 神经网络嗓音），并返回每个词的时间点用于高亮。
跑法：  .venv\Scripts\python -m uvicorn app:app --port 8000
然后浏览器打开 http://localhost:8000
"""
import base64
import glob
import ipaddress
import io
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import urllib.request
from functools import lru_cache
from urllib.parse import urlsplit
from pathlib import Path
from typing import Optional

import edge_tts
from fastapi import FastAPI, File, Form, UploadFile, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from yt_dlp import YoutubeDL
from yt_dlp.networking import Request as MediaRequest
from yt_dlp.networking.exceptions import HTTPError, RequestError
from yt_dlp.postprocessor.common import PostProcessor
from yt_dlp.utils import DownloadError, download_range_func
from speech_segments import AlignmentUnavailable, process_audio
from task_progress import current_task, task_scope, report, ffmpeg_progress

BASE = Path(__file__).parent
DATA = Path(os.environ.get("SPEAKHUB_TRAINER_DATA", str(BASE)))
DATA.mkdir(parents=True, exist_ok=True)
MEDIA = DATA / "media"
MEDIA.mkdir(exist_ok=True)
app = FastAPI(title="英语听说训练器")

# 口音 + 性别 → 默认嗓音（用对话级新嗓音，比老的 Aria/Guy 自然很多）
VOICES = {
    ("en-US", "female"): "en-US-AvaNeural",
    ("en-US", "male"):   "en-US-AndrewNeural",
    ("en-GB", "female"): "en-GB-SoniaNeural",
    ("en-GB", "male"):   "en-GB-RyanNeural",
}

# 给前端选的精选自然嗓音
VOICE_LIST = {
    "en-US": [
        {"id": "en-US-AvaNeural",     "label": "Ava（女·自然）"},
        {"id": "en-US-EmmaNeural",    "label": "Emma（女·亲切）"},
        {"id": "en-US-AndrewNeural",  "label": "Andrew（男·自然）"},
        {"id": "en-US-BrianNeural",   "label": "Brian（男·随和）"},
    ],
    "en-GB": [
        {"id": "en-GB-SoniaNeural",   "label": "Sonia（女·自然）"},
        {"id": "en-GB-LibbyNeural",   "label": "Libby（女·年轻）"},
        {"id": "en-GB-RyanNeural",    "label": "Ryan（男·自然）"},
        {"id": "en-GB-ThomasNeural",  "label": "Thomas（男·沉稳）"},
    ],
}

class TTSReq(BaseModel):
    text: str
    accent: str = "en-US"        # en-US / en-GB
    gender: str = "female"        # female / male（无指定 voice 时的兜底）
    voice: Optional[str] = None   # 指定具体嗓音，优先于 accent/gender
    rate: float = 1.0             # 0.5 ~ 2.0

def rate_to_str(rate: float) -> str:
    # edge-tts 的语速是百分比字符串： 1.0->+0%  1.2->+20%  0.5->-50%
    pct = int(round((rate - 1.0) * 100))
    return f"{pct:+d}%"

async def synth(text: str, voice: str, rate: float):
    """合成音频，同时收集每个词的时间点（WordBoundary）。"""
    communicate = edge_tts.Communicate(text, voice, rate=rate_to_str(rate), boundary="WordBoundary")
    audio = bytearray()
    marks = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
        elif chunk["type"] == "WordBoundary":
            # offset / duration 单位是 100 纳秒（tick），换算成秒
            marks.append({
                "t": chunk["offset"] / 1e7,
                "d": chunk["duration"] / 1e7,
                "w": chunk["text"],
            })
    return bytes(audio), marks

_cache: dict = {}   # (text, voice, rate) -> (audio, marks)，避免重复合成

@app.get("/api/voices")
async def api_voices():
    return VOICE_LIST

@app.post("/api/tts")
async def api_tts(req: TTSReq):
    voice = req.voice or VOICES.get((req.accent, req.gender), VOICES[("en-US", "female")])
    key = (req.text, voice, round(req.rate, 2))
    if key in _cache:
        audio, marks = _cache[key]
    else:
        try:
            audio, marks = await synth(req.text, voice, req.rate)
        except Exception:
            return JSONResponse(status_code=503, content={"message": "在线标准发音服务暂不可用，请使用系统语音或稍后重试。"})
        if len(_cache) > 40:
            _cache.pop(next(iter(_cache)))
        _cache[key] = (audio, marks)
    return {
        "audio_b64": base64.b64encode(audio).decode("ascii"),
        "mime": "audio/mpeg",
        "marks": marks,
    }

# ===================== 视频提取 =====================
def _vtt_to_sec(t: str) -> float:
    t = t.replace(",", ".")
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)

def parse_vtt(path: str):
    """解析 VTT 字幕为 [(start, end, text)]，清掉内联标签。
    YouTube 自动字幕是滚动格式：每个 cue 块里既有重复上一条尾巴的纯文本占位行，
    也有带内联时间戳(<00:00:..><c>)的真·新内容行。只取带标签的行，避免相邻 cue 叠词重复。"""
    inline_ts = re.compile(r"<\d+:\d+:\d+[.,]\d+>")
    text = Path(path).read_text(encoding="utf-8", errors="ignore")
    ts = re.compile(r"(\d+:\d+:\d+[.,]\d+)\s*-->\s*(\d+:\d+:\d+[.,]\d+)")
    cues = []
    for block in re.split(r"\n\n+", text):
        m = None
        tagged, plain = [], []   # 带内联时间戳的新内容行 / 纯文本行
        for ln in block.splitlines():
            hit = ts.search(ln)
            if hit:
                m = hit
            elif ln.strip() and "WEBVTT" not in ln and not ln.strip().isdigit() \
                    and not ln.startswith(("Kind:", "Language:", "NOTE")):
                has_tag = bool(inline_ts.search(ln))
                clean = re.sub(r"<[^>]+>", "", ln).strip()
                if clean:
                    (tagged if has_tag else plain).append(clean)
        lines = tagged if tagged else plain   # 自动字幕：块内有带标签行时只保留它，丢掉占位重复行
        if m and lines:
            cues.append((_vtt_to_sec(m.group(1)), _vtt_to_sec(m.group(2)), " ".join(lines)))
    return cues

def cues_to_sentences(cues, offset: float = 0.0):
    """去重 + 按标点合并成句，时间减去 offset（用于时间段裁剪对齐）。"""
    dedup = []
    prev = None
    for s, e, t in cues:
        t = t.strip()
        if not t or t == prev:
            continue
        prev = t
        dedup.append((s, e, t))
    sents, cur = [], None
    for s, e, t in dedup:
        if cur is None:
            cur = [s, e, t]
        else:
            cur[1] = e
            cur[2] = (cur[2] + " " + t).strip()
        if re.search(r'[.!?]["\')]?\s*$', cur[2]) or len(cur[2]) > 160:
            sents.append({"text": cur[2], "start": round(max(0, cur[0] - offset), 2),
                          "end": round(max(0, cur[1] - offset), 2)})
            cur = None
    if cur:
        sents.append({"text": cur[2], "start": round(max(0, cur[0] - offset), 2),
                      "end": round(max(0, cur[1] - offset), 2)})
    return sents

# 英文专用模型 base.en 比通用 base 又快又准；要再快设环境变量 WHISPER_MODEL=tiny.en
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "base.en")
_whisper = None

def _get_whisper():
    global _whisper
    if _whisper is None:
        report('models', detail='recognition')
        from faster_whisper import WhisperModel
        from faster_whisper.utils import download_model
        model = WHISPER_MODEL
        if not Path(model).is_dir():
            # Loading an already prepared model must not wait for an online metadata check.
            try:
                model = download_model(model, local_files_only=True)
            except Exception:
                try:
                    model = download_model(model)
                except Exception as error:
                    raise RuntimeError('无法准备英语识别模型，请检查模型下载网络和本地可用空间。') from error
        _whisper = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=6)
        report('aligning', detail='recognition')
    return _whisper
def whisper_transcribe(path: str):
    _whisper = _get_whisper()
    # beam_size=1（贪心）+ 不依赖上文，比默认 beam5 快约 2.4 倍，质量对清晰人声几乎无损
    # word_timestamps=True：拿到词级时间戳，再按句末标点重新断句（Whisper 原始段是按音频切的，会跨句）
    segments, _ = _whisper.transcribe(path, language="en", beam_size=1,
                                      condition_on_previous_text=False, word_timestamps=True)
    sents, words, marks, cur_start, last_end = [], [], [], None, 0.0
    for seg in segments:
        for w in (seg.words or []):
            if cur_start is None:
                cur_start = w.start
            words.append(w.word)
            marks.append({"w": w.word.strip(), "t": w.start, "d": max(0, w.end - w.start)})
            last_end = w.end
            text = "".join(words).strip()
            if re.search(r'[.!?]["\')]?$', w.word.strip()) or len(text) > 160:   # 句末标点 或 过长 → 断句
                if text:
                    sents.append({"text": text, "start": round(cur_start, 2), "end": round(w.end, 2), "words": marks})
                words, marks, cur_start = [], [], None
    if words:
        text = "".join(words).strip()
        if text:
            sents.append({"text": text, "start": round(cur_start or 0.0, 2), "end": round(last_end, 2), "words": marks})
    if sents:
        return sents
    # 兜底：万一没拿到词级时间戳，退回按段返回（重跑一次）
    segs, _ = _whisper.transcribe(path, language="en", beam_size=1, condition_on_previous_text=False)
    return [{"text": s.text.strip(), "start": round(s.start, 2), "end": round(s.end, 2)}
            for s in segs if s.text.strip()]


def _recognize_words(samples):
    segments, _ = _get_whisper().transcribe(samples, language='en', beam_size=3,
        condition_on_previous_text=False, word_timestamps=True, vad_filter=True)
    words = []
    for segment in segments:
        if segment.no_speech_prob > .8:
            continue
        for word in segment.words or []:
            if word.word.strip() and word.end > word.start:
                words.append({'w': word.word.strip(), 't': word.start, 'd': word.end-word.start,
                              'score': word.probability})
    return words

# 正常浏览器请求头：绕过 B 站等站点对 yt-dlp 默认 UA 的风控（412 Precondition Failed）
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")

def separate_vocals(audio_path: str) -> str:
    """用 Demucs 分离出人声(去背景音乐)，返回新的人声 mp3 路径。失败抛异常。CPU 慢，几分钟。"""
    outdir = MEDIA / ("_demucs_" + uuid.uuid4().hex)
    subprocess.run(
        [sys.executable, "-c", "import socket; socket.setdefaulttimeout(60); from demucs.separate import main; main()", "--two-stems=vocals", "--mp3", "-o", str(outdir), audio_path],
        check=True, capture_output=True, timeout=1800,
    )
    base = os.path.splitext(os.path.basename(audio_path))[0]
    found = glob.glob(str(outdir / "*" / base / "vocals.mp3"))   # outdir/<model>/<base>/vocals.mp3
    if not found:
        raise RuntimeError("Demucs 未产出人声文件")
    dest = MEDIA / (base + ".vocals.mp3")
    if dest.exists():
        dest.unlink()
    shutil.move(found[0], dest)
    shutil.rmtree(outdir, ignore_errors=True)   # 清掉 demucs 临时产物
    return str(dest)


def _http_forbidden(error: Exception) -> bool:
    # AVERROR_HTTP_FORBIDDEN = FFERRTAG(0xf8, '4', '0', '3'); Windows reports uint32.
    message = str(error)
    return bool(re.search(r"(?:HTTP(?:\s+Error)?[^\n]{0,30}\b403\b|403\s+Forbidden)", message, re.I)
                or re.search(r"ffmpeg exited with code (?:3436169992|-858797304)\b", message, re.I))


def _media_connection_failed(error: Exception) -> bool:
    # FFmpeg AVERROR(-138) is reported as an unsigned Windows exit status.
    return bool(re.search(r'ffmpeg exited with code (?:4294967158|-138|4294967291|-5)\b', str(error), re.I))


def _video_proxy(url):
    """Pass the effective OS proxy explicitly: FFmpeg cannot read Windows settings."""
    task = current_task.get()
    if task and task.proxy is not None:
        return task.proxy
    parsed = urlsplit(url)
    host = parsed.hostname
    if not host:
        return None
    # Keep loopback imports local even when a system-wide proxy is enabled.
    try:
        loopback = ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = host.rstrip('.').lower() == 'localhost'
    if loopback or urllib.request.proxy_bypass(host):
        return ''
    proxies = urllib.request.getproxies()
    proxy = proxies.get(parsed.scheme) or proxies.get('all')
    if proxy is None and parsed.scheme == 'https':
        proxy = proxies.get('http')  # Same compatibility rule as yt-dlp.
    return '' if proxy == '__noproxy__' else proxy


def _reject_live_fallback(info, *, incomplete=False):
    if info.get('is_live'):
        return '直播无法使用完整下载后的本地裁剪，请选择已结束的视频。'
    return None


def _download_video_audio(url, options, start, end, directory):
    # Optional captions can have a separate quota / access policy from the media.
    # Do not ignore audio failures or retry authentication and rate limits on audio.
    try:
        return _download_attempt(url, options, start, end, directory)
    except DownloadError as error:
        if not re.search(r'unable to download video subtitles|unable to download subtitles', str(error), re.I):
            raise
        retry = directory / 'audio-only'
        retry.mkdir()
        return _download_attempt(url, {**options, 'writesubtitles': False, 'writeautomaticsub': False},
                                 start, end, retry)


def _downloader(options):
    # yt-dlp reads and rewrites cookiefile on close. Every attempt gets a fresh
    # in-memory stream so cancellation cannot leave a plaintext login in media.
    if isinstance(options.get('cookiefile'), io.StringIO):
        options = {**options, 'cookiefile': io.StringIO(options['cookiefile'].getvalue())}
    return YoutubeDL(options)


@lru_cache(maxsize=1)
def _supports_http_chunks():
    # The packaged FFmpeg has this option. Older development installations may not.
    try:
        help_text = subprocess.run(['ffmpeg', '-hide_banner', '-h', 'protocol=http'],
                                   capture_output=True, timeout=5, check=True).stdout
        return b'-request_size ' in help_text
    except (OSError, subprocess.SubprocessError):
        return False


def _hls_window(manifest, start, end):
    """Select whole overlapping segments of a simple VOD, retaining its init map."""
    if not manifest.strip().endswith('#EXT-X-ENDLIST') or re.search(
            r'#EXT-X-(?:KEY|SESSION-KEY|BYTERANGE|DISCONTINUITY|GAP|STREAM-INF|PART:|SKIP:)', manifest):
        return None
    lines = ['#EXTM3U']
    offset = duration = None
    cursor = 0.
    for line in map(str.strip, manifest.splitlines()):
        if line.startswith('#EXT-X-MAP:'):
            if cursor or len(lines) > 1:
                return None
            lines.append(line)
        elif line.startswith('#EXTINF:'):
            if duration is not None:
                return None
            try:
                duration = float(line[8:].split(',')[0])
            except ValueError:
                return None
            if not math.isfinite(duration) or duration <= 0:
                return None
        elif line and not line.startswith('#'):
            if duration is None:
                return None
            if cursor < end and cursor + duration > start:
                if offset is None:
                    offset = start - cursor
                lines.extend([f'#EXTINF:{duration},', line])
            cursor += duration
            duration = None
    if offset is None or duration is not None:
        return None
    return '\n'.join([*lines, '#EXT-X-ENDLIST']), offset


class YoutubeRangePP(PostProcessor):
    """Choose transport after yt-dlp selects the track, before it starts FFmpeg."""
    def run(self, info):
        start, end = info.get('section_start'), info.get('section_end')
        if (info.get('extractor_key') != 'Youtube' or info.get('is_live') or info.get('has_drm')
                or info.get('vcodec') != 'none' or start is None or end is None or end <= start):
            return [], info
        protocol = info.get('protocol')
        if protocol in ('http', 'https') and _supports_http_chunks():
            # The native downloader's http_chunk_size is ignored for FFmpeg sections.
            options = info.setdefault('downloader_options', {})
            options.setdefault('ffmpeg_args', ['-request_size', str(1 << 20), '-multiple_requests', '1'])
        elif protocol in ('m3u8', 'm3u8_native') and info.get('ext') in ('m4a', 'mp4'):
            self._prepare_hls(info, start, end)
        return [], info

    def _prepare_hls(self, info, start, end):
        url = info['url']
        manifest = info.get('hls_media_playlist_data')
        if not manifest:
            try:
                with self._downloader.urlopen(MediaRequest(url, headers=info.get('http_headers'))) as response:
                    url = response.url
                    manifest = response.read(4 << 20).decode('utf-8')
            except HTTPError as error:
                error.close()
                if error.status in (401, 429):
                    raise DownloadError(f'HTTP Error {error.status}') from error
                return
            except (RequestError, OSError, UnicodeError):
                return  # Keep the normal FFmpeg range path.
        window = _hls_window(manifest, start, end)
        if not window:
            return
        playlist, offset = window
        # Section fields force serial FFmpeg even with concurrent_fragment_downloads.
        # Feed only the selected segments to native HLS, then trim during MP3 encoding.
        info.pop('section_start')
        info.pop('section_end')
        info.update(protocol='m3u8_native', url=url, hls_media_playlist_data=playlist)
        params = self._downloader.params
        params['skip_unavailable_fragments'] = False
        args = params.setdefault('postprocessor_args', {})
        args['extractaudio+ffmpeg_o'] = [
            *args.get('ffmpeg_o', []), '-ss', str(offset), '-t', str(end-start), '-abort_on', 'empty_output']


def _download_attempt(url, options, start, end, directory):
    """Keep fast ranges; retry known network failures once using native download."""
    ranged = start is not None and end is not None and end > start
    attempt = directory / 'range'
    attempt.mkdir()
    opts = {**options, 'outtmpl': str(attempt / 'source.%(ext)s')}
    progress_file = directory / 'ffmpeg-progress.txt'
    if current_task.get():
        opts['external_downloader_args'] = {'ffmpeg': ['-progress', str(progress_file), '-stats_period', '0.5']}
        opts['postprocessor_args'] = {'ffmpeg_o': ['-progress', str(progress_file), '-stats_period', '0.5']}
    native_first = ranged and str(options.get('proxy', '')).lower().startswith('socks')
    if native_first:
        opts.update(external_downloader='native', match_filter=_reject_live_fallback, break_on_reject=True)
    elif ranged:
        opts['download_ranges'] = download_range_func(None, [(start, end)])
        opts['force_keyframes_at_cuts'] = True
    local_cut = native_first
    try:
        with ffmpeg_progress(progress_file, end-start if ranged and not native_first else None), _downloader(opts) as ydl:
            host = urlsplit(url).hostname or ''
            if ranged and not native_first and (host in ('youtube.com', 'youtu.be', 'www.youtu.be') or host.endswith('.youtube.com')):
                ydl.add_post_processor(YoutubeRangePP(), when='before_dl')
            report('resolving', detail='full' if native_first or not ranged else 'range')
            info = ydl.extract_info(url, download=True)
    except DownloadError as error:
        if (not ranged or native_first or 'subtitles' in str(error).lower() or 'ffmpeg' not in str(error).lower()
                or not (_http_forbidden(error) or _media_connection_failed(error))):
            raise
        # A fresh extraction refreshes signed URLs. Separate paths prevent partial range
        # files from being resumed as a full download. Preserve all headers/cookies.
        attempt = directory / 'full'
        attempt.mkdir()
        opts = {**options, 'outtmpl': str(attempt / 'source.%(ext)s'),
                'external_downloader': 'native', 'match_filter': _reject_live_fallback,
                'break_on_reject': True}
        if current_task.get():
            opts['postprocessor_args'] = {'ffmpeg_o': ['-progress', str(progress_file), '-stats_period', '0.5']}
        progress_file.unlink(missing_ok=True)
        report('resolving', reset=True, detail='retry-full')
        with ffmpeg_progress(progress_file), _downloader(opts) as ydl:
            info = ydl.extract_info(url, download=True)
        local_cut = True
    files = sorted(attempt.glob('source*.mp3'))
    if not files:
        raise RuntimeError('视频下载未生成音频，请检查视频链接和所选时间段。')
    audio = files[0]
    if local_cut:
        audio = directory / 'clip.mp3'
        progress_file.unlink(missing_ok=True)
        report('converting', reset=True, totalSeconds=end-start, processedSeconds=0, percent=0)
        try:
            with ffmpeg_progress(progress_file, end-start):
                subprocess.run(
                    ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-abort_on', 'empty_output',
                     *(['-progress', str(progress_file), '-stats_period', '0.5'] if current_task.get() else []),
                     '-i', str(files[0]), '-ss', str(start), '-t', str(end - start),
                     '-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', str(audio)],
                    check=True, capture_output=True, timeout=1800,
                )
        except subprocess.CalledProcessError as error:
            raise RuntimeError('原声已下载，但本地音频裁剪失败，请检查截取时间是否在视频范围内。') from error
        except subprocess.TimeoutExpired as error:
            raise RuntimeError('本地音频裁剪超时，请缩短截取时间后重试。') from error
    languages = ['en', 'en-US', 'en-GB', 'en-orig']
    subtitles = sorted(attempt.glob('source*.vtt'), key=lambda p: (
        p.name[len('source.'):-len('.vtt')] not in (info.get('subtitles') or {}),
        languages.index(p.name[len('source.'):-len('.vtt')]) if p.name[len('source.'):-len('.vtt')] in languages else 99))
    cues = []
    for subtitle in subtitles:
        try:
            cues = parse_vtt(str(subtitle))
        except (OSError, ValueError):
            continue
        if cues:
            break
    return info, audio, cues


def run_extract(url: str, start: Optional[float], end: Optional[float], vocals: bool = False, cookie_text: Optional[str] = None):
    vid = uuid.uuid4().hex[:10]
    is_bili = "bilibili.com" in url or "b23.tv" in url
    opts = {
        "format": "bestaudio/best",
        # yt-dlp enables only Deno by default; development already has Node.js.
        # EJS comes from the pinned default dependency group, not remote script fetching.
        "js_runtimes": {"deno": {}, "node": {}},
        "writesubtitles": True,
        "writeautomaticsub": True,
        "subtitleslangs": ["en", "en-US", "en-GB", "en-orig"],
        "subtitlesformat": "vtt",
        "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "128"}],
        "quiet": os.environ.get('SPEAKHUB_TRAINER_DEBUG') != '1', "no_warnings": True,
        "logtostderr": True,  # stdout belongs exclusively to structured task events.
        "noplaylist": True,                      # 推文/合集只取指定的那条视频
        "concurrent_fragment_downloads": 10,     # 原生 HLS 分片并行下载
        "socket_timeout": 20, "retries": 3, "fragment_retries": 5,  # 网络差时快速重试/失败，不无限卡
        "http_headers": {
            "User-Agent": UA,
            "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
            "Referer": "https://www.bilibili.com/" if is_bili else url,
        },
    }
    proxy = _video_proxy(url)
    if proxy is not None:
        opts['proxy'] = proxy
    task = current_task.get()
    if task:
        def download_progress(data):
            if str(data.get('filename', '')).lower().endswith(('.vtt', '.srt', '.ass', '.json')):
                return
            downloaded = data.get('downloaded_bytes')
            total = data.get('total_bytes') or data.get('total_bytes_estimate')
            metrics = {'downloadedBytes': downloaded, 'totalBytes': total,
                       'speedBytesPerSecond': data.get('speed'), 'etaSeconds': data.get('eta')}
            if total:
                metrics['totalBytesEstimated'] = not bool(data.get('total_bytes'))
            if data.get('status') == 'finished':
                metrics['percent'] = 100
            elif downloaded is not None and total:
                metrics['percent'] = min(99.9, downloaded/total*100)
            task.update('downloading', **metrics)
        def post_progress(data):
            if data.get('status') == 'started' and data.get('postprocessor') != 'YoutubeRange':
                task.update('converting', reset=True)
        opts['progress_hooks'] = [download_progress]
        opts['postprocessor_hooks'] = [post_progress]
    # 可选：从浏览器读 cookies（headers 仍被拦时设环境变量 YT_COOKIES_BROWSER=edge/chrome/firefox）
    cb = os.environ.get("YT_COOKIES_BROWSER")
    if cb:
        opts["cookiesfrombrowser"] = (cb,)
    # cookies.txt（B 站 412 等强反爬时最稳；浏览器加密锁库取不出时用这个）。
    # 零配置：项目根放 cookies.txt / bili_cookies.txt 就自动启用；也可用 YT_COOKIES_FILE 指定别处。
    cf = os.environ.get("YT_COOKIES_FILE")
    if not cf:
        for name in ("cookies.txt", "bili_cookies.txt"):
            cand = DATA / name
            if cand.exists():
                cf = str(cand); break
    if cf and os.path.exists(cf):
        opts["cookiefile"] = cf
    with tempfile.TemporaryDirectory(prefix='_extract_', dir=MEDIA) as work:
        if cookie_text:
            opts.pop('cookiesfrombrowser', None)
            opts['cookiefile'] = io.StringIO(cookie_text)
        info, audio, cues = _download_video_audio(url, opts, start, end, Path(work))
        if start is not None and end is not None:
            cues = [(s-start, e-start, t) for s, e, t in cues if e > start and s < end]
        return _finish_audio(audio, info.get("title", ""), cues, vocals, vid)


def _finish_audio(audio, title, cues, vocals, vid):
    audio_file = f'{vid}.mp3'
    original = MEDIA / audio_file
    shutil.move(str(audio), str(original))
    try:
        return _segment_audio(audio_file, title, cues, vocals)
    except Exception:
        original.unlink(missing_ok=True)
        (MEDIA / f'{vid}.vocals.mp3').unlink(missing_ok=True)
        raise


def _segment_audio(audio_file, title, cues, vocals):
    vocals_ok = None
    if vocals and audio_file:                        # 去背景音：Demucs 分离人声，后续转写+播放都用人声
        try:
            report('separating')
            voc = separate_vocals(str(MEDIA / audio_file))
            audio_file = os.path.basename(voc)
            vocals_ok = True
        except Exception:
            vocals_ok = False                        # 分离失败不致命，回退原音

    try:
        result = process_audio(str(MEDIA / audio_file), cues, _recognize_words)
    except AlignmentUnavailable:
        # Missing alignment weights should not block an available local recognizer.
        result = process_audio(str(MEDIA / audio_file), [], _recognize_words)

    return {
        "title": title,
        "audio_url": f"/media/{audio_file}" if audio_file else None,
        **result,
        "vocals": vocals_ok,        # True=已去背景音 / False=分离失败回退原音 / None=没要求
    }

class LocalAudioReq(BaseModel):
    task_id: str = Field(pattern=r'^[0-9a-fA-F-]{36}$')
    path: str
    start: Optional[float] = Field(default=None, ge=0)
    end: Optional[float] = Field(default=None, gt=0)
    vocals: bool = False


@app.post("/api/local-audio")
def api_local_audio(req: LocalAudioReq):
    # Paths come only from the main process file chooser or the registered library.
    source = Path(req.path)
    if not source.is_absolute() or not source.is_file():
        return JSONResponse(status_code=400, content={"error": "找不到所选文件，请重新选择。"})
    if (req.start is None) != (req.end is None) or (req.end is not None and req.end <= req.start):
        return JSONResponse(status_code=400, content={"error": "请检查截取时间。"})
    with task_scope(req.task_id), tempfile.TemporaryDirectory(prefix='_local_', dir=MEDIA) as work:
        clip = Path(work) / 'clip.mp3'
        progress = Path(work) / 'progress.txt'
        length = req.end - req.start if req.end is not None else None
        report('converting')
        try:
            with ffmpeg_progress(progress, length):
                subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-abort_on', 'empty_output',
                                '-protocol_whitelist', 'file', '-progress', str(progress),
                                *(['-ss', str(req.start)] if length else []), '-i', str(source),
                                *(['-t', str(length)] if length else []), '-map', '0:a:0', '-vn',
                                '-c:a', 'libmp3lame', '-b:a', '128k', str(clip)],
                               check=True, capture_output=True, timeout=1800)
            return _finish_audio(clip, source.stem, [], req.vocals, uuid.uuid4().hex[:10])
        except (subprocess.SubprocessError, OSError):
            return JSONResponse(status_code=400, content={"error": "读取原声失败，请检查文件的音轨、截取范围和 FFmpeg。"})
        except Exception as error:
            return _extract_error(error, False)


class ExtractReq(BaseModel):
    task_id: Optional[str] = Field(default=None, pattern=r'^[0-9a-fA-F-]{36}$')
    network_proxy: Optional[str] = Field(default=None, max_length=4000)
    url: str
    start: Optional[float] = None   # 秒
    end: Optional[float] = None
    vocals: bool = False            # 去除背景音（Demucs 人声分离）
    cookie_text: Optional[str] = Field(default=None, max_length=2_000_000)

@app.post("/api/extract")
def api_extract(req: ExtractReq):    # 用同步函数，FastAPI 自动丢线程池（yt-dlp/whisper 是阻塞的）
    try:
        with task_scope(req.task_id, req.network_proxy):
            return run_extract(req.url, req.start, req.end, req.vocals, req.cookie_text)
    except Exception as ex:
        return _extract_error(ex, bool(req.cookie_text))


def _extract_error(ex, has_login):
    reason = str(ex)
    if reason.startswith('无法准备英语识别模型'):
        message = '无法准备英语识别模型，请检查模型下载网络和本地可用空间。'
    elif re.search(r"sign in to confirm|login required|cookies are no longer valid|请登录|登录以确认", reason, re.I):
        message = ("网站未接受已保存的登录信息，仍要求登录验证。请点“重新登录”，确认视频能播放后完成登录，或更新 Cookie 文件。"
                   if has_login else "视频网站要求登录验证。请点“登录视频网站”，确认视频能播放后完成登录，或导入该网站的 Cookie。")
    elif _http_forbidden(ex):
        message = "视频服务器拒绝下载（HTTP 403）。请确认视频可播放，再更新登录信息或 Cookie。"
    elif re.search(r'\b429\b|too many requests|rate.limit', reason, re.I):
        message = "视频网站暂时限制了请求频率（429）。请稍后重试，或导入本地视频。"
    elif re.search(r'private video|members.only|video unavailable|not available in your country', reason, re.I):
        message = "当前账号或地区无法访问该视频。请确认视频可播放，或换一个链接。"
    elif re.search(r'requested format is not available|no video formats|only images|no formats found', reason, re.I):
        message = "网站没有提供可用的原声音轨。请确认登录后能播放，或导入本地视频。"
    elif _media_connection_failed(ex) or re.search(r'timed out|unable to download|connection|proxy error|502|SSL:', reason, re.I):
        message = "无法连接视频的音频服务器。请检查网络设置和系统代理后重试。"
    elif isinstance(ex, RuntimeError) and reason.startswith(('这段音频', '原声已下载', '本地音频', '视频下载未生成', '无法准备英语', '音频过短')):
        message = reason
    elif isinstance(ex, FileNotFoundError) and 'ffmpeg' in reason.lower():
        message = "找不到 FFmpeg，请检查训练环境。"
    elif isinstance(ex, DownloadError):
        message = "无法解析或下载这个视频，请检查单条视频链接、播放权限和网络设置。"
    else:
        message = "音频处理未完成，请检查本地语音模型和可用磁盘空间，或缩短截取范围。"
    return JSONResponse(status_code=400, content={"error": message})


class AlignCue(BaseModel):
    text: str = Field(max_length=10000)
    start: float = Field(ge=0)
    end: float = Field(gt=0)


class RealignReq(BaseModel):
    task_id: Optional[str] = Field(default=None, pattern=r'^[0-9a-fA-F-]{36}$')
    audio: str = Field(pattern=r'^[a-zA-Z0-9_.-]+\.mp3$')
    sentences: list[AlignCue] = Field(max_length=20000)


@app.post('/api/realign')
def api_realign(req: RealignReq):
    path = MEDIA / req.audio
    if path.resolve().parent != MEDIA.resolve() or not path.is_file():
        return JSONResponse(status_code=400, content={'error': '原声音频不存在，请重新导入视频。'})
    try:
        with task_scope(req.task_id):
            return process_audio(str(path), [(s.start, s.end, s.text) for s in req.sentences], _recognize_words)
    except Exception as ex:
        return JSONResponse(status_code=400, content={'error': str(ex)})

# ---------- Azure 发音评测 ----------
AZURE_KEY_FILE = DATA / "azure_key.txt"
AZURE_ENV_KEY = os.environ.get("AZURE_SPEECH_KEY")   # 环境变量优先；设了就锁定，面板不覆盖
AZURE_KEY = AZURE_ENV_KEY
AZURE_REGION = os.environ.get("AZURE_SPEECH_REGION", "eastasia")

def _load_azure_from_file():
    """环境变量没设时，从项目根 azure_key.txt 读 key/region 到全局（第1行=key，可选第2行=region）。
    该文件含密钥，勿外发/提交 git。设置面板保存后会调它即时生效，无需重启。"""
    global AZURE_KEY, AZURE_REGION
    if AZURE_ENV_KEY:
        return
    if AZURE_KEY_FILE.exists():
        lines = [l.strip() for l in AZURE_KEY_FILE.read_text(encoding="utf-8").splitlines() if l.strip()]
        if lines:
            AZURE_KEY = lines[0]
            if len(lines) > 1:
                AZURE_REGION = lines[1]



def _to_wav16k(raw: bytes, suffix: str) -> str:
    """把上传的音频(webm/ogg/wav…)用 ffmpeg 转成 Azure 要的 16k 单声道 16bit PCM wav，返回临时文件路径。"""
    fin = tempfile.NamedTemporaryFile(suffix=suffix or ".bin", delete=False)
    fin.write(raw); fin.close()
    fout = tempfile.NamedTemporaryFile(suffix=".wav", delete=False); fout.close()
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-i", fin.name, "-ar", "16000", "-ac", "1", "-f", "wav", fout.name],
            check=True, capture_output=True,
        )
    finally:
        try: os.unlink(fin.name)
        except OSError: pass
    return fout.name


def _assess(wav_path: str, reference_text: str, language: str) -> dict:
    """对 wav 跑 Azure 发音评测（音素粒度 + 漏读多读 + 韵律），返回结构化结果。阻塞调用，放线程池里跑。"""
    import azure.cognitiveservices.speech as speechsdk
    speech_config = speechsdk.SpeechConfig(subscription=AZURE_KEY, region=AZURE_REGION)
    audio_config = speechsdk.audio.AudioConfig(filename=wav_path)
    pa = speechsdk.PronunciationAssessmentConfig(
        reference_text=reference_text,
        grading_system=speechsdk.PronunciationAssessmentGradingSystem.HundredMark,
        granularity=speechsdk.PronunciationAssessmentGranularity.Phoneme,
        enable_miscue=True,
    )
    try:
        pa.enable_prosody_assessment()   # 韵律（语调/重音），个别区域不支持就跳过
    except Exception:
        pass
    recognizer = speechsdk.SpeechRecognizer(
        speech_config=speech_config, language=language, audio_config=audio_config)
    pa.apply_to(recognizer)
    result = recognizer.recognize_once()

    if result.reason == speechsdk.ResultReason.NoMatch:
        return {"ok": False, "error": "no_speech", "message": "没听到清晰的语音，请靠近麦克风重读。"}
    if result.reason == speechsdk.ResultReason.Canceled:
        det = result.cancellation_details
        return {"ok": False, "error": "canceled",
                "message": f"Azure 取消：{det.reason} {det.error_details or ''}".strip()}

    r = speechsdk.PronunciationAssessmentResult(result)
    words = []
    for w in (r.words or []):
        words.append({
            "word": w.word,
            "accuracy": round(w.accuracy_score, 1) if w.accuracy_score is not None else None,
            "error": w.error_type,   # None / Mispronunciation / Omission / Insertion
            "phonemes": [{"p": ph.phoneme, "score": round(ph.accuracy_score, 1)}
                         for ph in (w.phonemes or [])],
        })
    return {
        "ok": True,
        "recognized": result.text,
        "scores": {
            "pronunciation": round(r.pronunciation_score, 1) if r.pronunciation_score is not None else None,
            "accuracy": round(r.accuracy_score, 1) if r.accuracy_score is not None else None,
            "fluency": round(r.fluency_score, 1) if r.fluency_score is not None else None,
            "completeness": round(r.completeness_score, 1) if r.completeness_score is not None else None,
            "prosody": round(r.prosody_score, 1) if getattr(r, "prosody_score", None) is not None else None,
        },
        "words": words,
    }


@app.post("/api/assess")
async def api_assess(audio: UploadFile = File(...),
                     reference_text: str = Form(...),
                     accent: str = Form("en-US")):
    if not AZURE_KEY:
        return JSONResponse(status_code=503, content={
            "ok": False, "error": "not_configured",
            "message": "未配置 Azure 发音评测。设环境变量 AZURE_SPEECH_KEY / AZURE_SPEECH_REGION 后重启即可。"})
    raw = await audio.read()
    if not raw:
        return JSONResponse(status_code=400, content={"ok": False, "error": "empty", "message": "没收到音频。"})
    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    language = accent if accent in ("en-US", "en-GB") else "en-US"
    wav = None
    try:
        wav = await run_in_threadpool(_to_wav16k, raw, suffix)
        return await run_in_threadpool(_assess, wav, reference_text, language)
    except subprocess.CalledProcessError as ex:
        return JSONResponse(status_code=400, content={
            "ok": False, "error": "transcode", "message": "音频转码失败：" + (ex.stderr or b"").decode("utf-8", "ignore")[-300:]})
    except Exception as ex:
        return JSONResponse(status_code=500, content={"ok": False, "error": "assess", "message": str(ex)})
    finally:
        if wav:
            try: os.unlink(wav)
            except OSError: pass


# ---------- Azure key 设置面板（App 内填 key，存了即时生效、无需重启）----------
@app.get("/api/config/azure")
async def get_azure_config():
    tail = AZURE_KEY[-4:] if (AZURE_KEY and len(AZURE_KEY) >= 4) else ""
    return {"configured": bool(AZURE_KEY), "region": AZURE_REGION,
            "key_tail": tail, "locked": bool(AZURE_ENV_KEY)}


@app.post("/api/config/azure")
async def set_azure_config(request: Request):
    """把 key/region 写进 azure_key.txt 并更新全局，立刻生效。环境变量配过的话拒绝覆盖。"""
    global AZURE_KEY, AZURE_REGION
    if AZURE_ENV_KEY:
        return JSONResponse(status_code=409, content={
            "ok": False, "message": "已用环境变量 AZURE_SPEECH_KEY 配置，设置面板不覆盖它。"})
    try:
        data = await request.json()
    except Exception:
        data = {}
    key = (data.get("key") or "").strip()
    region = (data.get("region") or "").strip() or "southeastasia"
    if not key:
        return JSONResponse(status_code=400, content={"ok": False, "message": "key 不能为空。"})
    try:
        pass  # Electron persists credentials using OS encryption.
    except OSError as ex:
        return JSONResponse(status_code=500, content={"ok": False, "message": "写入 azure_key.txt 失败：" + str(ex)})
    AZURE_KEY = key
    AZURE_REGION = region
    return {"ok": True, "configured": True, "region": region, "key_tail": key[-4:] if len(key) >= 4 else ""}


# ---------- 基础识别（本地 Whisper，免费离线；跟读没配 Azure 时的兜底，不依赖 Google）----------
def _transcribe_text(wav_path: str) -> str:
    """对一小段录音做本地转写，返回整段文字（用于跟读"基础"引擎的文字匹配）。"""
    _whisper = _get_whisper()
    segs, _ = _whisper.transcribe(wav_path, language="en", beam_size=1, condition_on_previous_text=False)
    return " ".join(s.text.strip() for s in segs).strip()


@app.post("/api/transcribe")
async def api_transcribe(audio: UploadFile = File(...)):
    raw = await audio.read()
    if not raw:
        return JSONResponse(status_code=400, content={"ok": False, "message": "没收到音频。"})
    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    wav = None
    try:
        wav = await run_in_threadpool(_to_wav16k, raw, suffix)
        text = await run_in_threadpool(_transcribe_text, wav)
        return {"ok": True, "text": text}
    except subprocess.CalledProcessError as ex:
        return JSONResponse(status_code=400, content={
            "ok": False, "message": "音频转码失败：" + (ex.stderr or b"").decode("utf-8", "ignore")[-300:]})
    except Exception as ex:
        return JSONResponse(status_code=500, content={"ok": False, "message": "本地识别失败：" + str(ex)})
    finally:
        if wav:
            try: os.unlink(wav)
            except OSError: pass


# ---------- 上传 PDF / Word 提取文字 ----------
def _clean_doc_text(t: str) -> str:
    """整理提取出的文本：去 PDF 断词换行、段内换行合成空格、保留段落分隔（每段一行）。
    这样前端 splitSentences 只按句末标点切句，不会被 PDF 的行内换行错切。"""
    t = t.replace("\r", "\n")
    t = re.sub(r"-\n(\w)", r"\1", t)                 # 修 PDF 常见的断词换行 exam-\nple -> example
    out = []
    for para in re.split(r"\n\s*\n+", t):            # 空行分段
        line = " ".join(s.strip() for s in para.split("\n") if s.strip())
        line = re.sub(r"[ \t]{2,}", " ", line).strip()
        if line:
            out.append(line)
    return "\n".join(out)


def _extract_doc_text(raw: bytes, filename: str) -> str:
    import io
    ext = os.path.splitext(filename or "")[1].lower()
    if ext == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(raw))
        return "\n\n".join((p.extract_text() or "") for p in reader.pages).strip()
    if ext == ".docx":
        import docx
        d = docx.Document(io.BytesIO(raw))
        return "\n".join(p.text for p in d.paragraphs if p.text.strip()).strip()
    if ext == ".doc":
        raise ValueError("doc_old")
    raise ValueError("unsupported")


@app.post("/api/extract-doc")
async def api_extract_doc(doc: UploadFile = File(...)):
    raw = await doc.read()
    if not raw:
        return JSONResponse(status_code=400, content={"ok": False, "message": "没收到文件。"})
    name = doc.filename or ""
    ext = os.path.splitext(name)[1].lower()
    try:
        text = await run_in_threadpool(_extract_doc_text, raw, name)
    except ValueError as ve:
        msg = ("旧版 .doc 暂不支持，请用 Word 另存为 .docx 或导出 PDF 再上传。"
               if str(ve) == "doc_old" else "只支持 PDF 和 .docx 文件。")
        return JSONResponse(status_code=400, content={"ok": False, "message": msg})
    except Exception as ex:
        return JSONResponse(status_code=500, content={"ok": False, "message": "解析失败：" + str(ex)})
    text = _clean_doc_text(text)
    if not text:
        msg = ("这个 PDF 没有可提取的文字（多半是扫描/图片版），需要 OCR 才能识别，暂未支持。"
               if ext == ".pdf" else "文档里没提取到文字。")
        return JSONResponse(status_code=400, content={"ok": False, "message": msg})
    return {"ok": True, "text": text, "chars": len(text)}


# ---------- 盲听免空格：按真实英文词切（答案词优先消歧）----------
# 和"把字母对齐到答案"无关：用词频做动态规划断词，歧义处偏向答案里出现过的词，
# 所以打对的能拿全分，听错的也切成可读真词，不会把 long day 毁成 longd ay。
_WS_READY = False
_WS_TOTAL = 1

def _ws_prepare():
    global _WS_READY, _WS_TOTAL
    if not _WS_READY:
        from wordsegment import load as _load, UNIGRAMS
        _load()
        _WS_TOTAL = sum(UNIGRAMS.values()) or 1
        _WS_READY = True


def word_break(text: str, answer: str, maxlen: int = 20):
    from wordsegment import UNIGRAMS
    _ws_prepare()
    s = "".join(c for c in text.lower() if c.isalpha())   # 只留字母：忽略用户打的空格/标点（含手误的空格）
    if not s:
        return []
    ans = {}
    for tok in re.findall(r"[a-z']+", answer.lower()):
        ans[tok.replace("'", "")] = tok                   # 去撇号做键，值=原词（带撇号，回显时还原，如 youre->you're）

    def cost(w: str) -> float:
        if w in ans:
            return 0.5                                    # 答案里的词：强烈偏向，消歧
        c = UNIGRAMS.get(w)
        if c:
            return -math.log10(c / _WS_TOTAL)             # 常见词：词频越高越便宜
        return 12 + len(w)                                # 未知词重罚：逼着切成已知词

    n = len(s)
    best = [0.0] + [float("inf")] * n
    back = [0] * (n + 1)
    for i in range(1, n + 1):
        for j in range(max(0, i - maxlen), i):
            v = best[j] + cost(s[j:i])
            if v < best[i]:
                best[i] = v
                back[i] = j
    out, i = [], n
    while i > 0:
        j = back[i]
        w = s[j:i]
        out.append(ans.get(w, w))
        i = j
    return out[::-1]


class SegReq(BaseModel):
    text: str
    answer: str = ""


@app.post("/api/segment")
async def api_segment(req: SegReq):
    words = await run_in_threadpool(word_break, req.text, req.answer)
    return {"words": words}


# ---------- 音标：本地 CMU 词典→IPA（离线、覆盖广、不依赖国外词典 API）----------
_e2ipa = None
@app.get("/api/ipa")
async def api_ipa(word: str = ""):
    """查单词音标。本地 eng_to_ipa（含 CMU 词典，规则/不规则/人名/缩写都覆盖）。
    查不到的生僻/合成词返回空串，前端再退到在线词典兜底。"""
    global _e2ipa
    w = (word or "").strip()
    if not w:
        return {"ipa": ""}
    try:
        if _e2ipa is None:
            import eng_to_ipa as _e2ipa
        res = _e2ipa.convert(w)
    except Exception:
        return {"ipa": ""}
    ok = bool(res) and "*" not in res and res.strip().lower() != w.lower()
    return {"ipa": res if ok else ""}


@app.get("/api/health")
async def health():
    return {"ok": True, "azure": bool(AZURE_KEY), "region": AZURE_REGION}

