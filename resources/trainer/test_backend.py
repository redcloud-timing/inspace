"""Offline checks of the real server and extraction boundaries; no account required."""
import io
import array
import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import urllib.error
import uuid
from unittest.mock import patch
from yt_dlp.extractor.youtube import YoutubeIE

os.environ['SPEAKHUB_TRAINER_DATA'] = tempfile.mkdtemp(prefix='speakhub-backend-test-')
import engine

class BackendTests(unittest.TestCase):
    def test_hls_window_rejects_unsupported_or_incomplete_playlists(self):
        playlist = '#EXTM3U\n#EXTINF:5,\na.ts\n#EXTINF:5,\nb.ts\n#EXT-X-ENDLIST'
        self.assertEqual(engine._hls_window(playlist, 0, 5), ('#EXTM3U\n#EXTINF:5.0,\na.ts\n#EXT-X-ENDLIST', 0))
        for tag in ('#EXT-X-KEY:METHOD=AES-128', '#EXT-X-DISCONTINUITY', '#EXT-X-BYTERANGE:100@0',
                    '#EXT-X-GAP', '#EXTINF:nan,', 'missing-duration.ts'):
            with self.subTest(tag=tag):
                self.assertIsNone(engine._hls_window(playlist.replace('#EXTM3U', '#EXTM3U\n' + tag), 0, 5))
        self.assertIsNone(engine._hls_window(playlist.split('#EXT-X-ENDLIST')[0], 0, 5))
        self.assertIsNone(engine._hls_window(playlist, 11, 15))

    def test_youtube_chunk_options_require_supported_ffmpeg_and_non_live_audio(self):
        base = {'extractor_key': 'Youtube', 'protocol': 'https', 'vcodec': 'none',
                'section_start': 0, 'section_end': 300}
        pp = engine.YoutubeRangePP()
        with patch.object(engine, '_supports_http_chunks', return_value=True):
            for change in ({'is_live': True}, {'has_drm': True}, {'extractor_key': 'Generic'}, {'vcodec': 'avc1'}):
                info = {**base, **change}
                self.assertNotIn('downloader_options', pp.run(info)[1])
            info = pp.run({**base, 'downloader_options': {'http_chunk_size': 10 << 20}})[1]
            self.assertEqual(info['downloader_options']['http_chunk_size'], 10 << 20)
            self.assertIn('-request_size', info['downloader_options']['ffmpeg_args'])
        with patch.object(engine, '_supports_http_chunks', return_value=False):
            self.assertNotIn('downloader_options', pp.run(base)[1])

    def test_youtube_hls_range_downloads_only_overlapping_segments_in_parallel(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run([
                'ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
                '-f', 'lavfi', '-i', 'sine=frequency=880:duration=12', '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1',
                '-c:a', 'aac', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0', '-hls_segment_type', 'fmp4',
                'track.m3u8'], cwd=root, check=True, capture_output=True)
            requests, events = [], []
            concurrent = threading.Event()
            lock = threading.Lock()
            active = 0

            class Handler(BaseHTTPRequestHandler):
                def log_message(self, *args): pass
                def do_GET(self):
                    nonlocal active
                    name = Path(self.path).name
                    requests.append(name)
                    if name.endswith('.m4s'):
                        with lock:
                            active += 1
                            if active > 1:
                                concurrent.set()
                        concurrent.wait(2)
                        with lock:
                            active -= 1
                    data = (root / name).read_bytes()
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)

            with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                info = {'id': 'fixture1234', 'title': 'Offline', 'duration': 16, 'formats': [{
                    'url': f'http://127.0.0.1:{server.server_port}/track.m3u8', 'format_id': 'audio',
                    'protocol': 'm3u8_native', 'ext': 'mp4', 'vcodec': 'none', 'acodec': 'mp4a.40.2'}]}
                try:
                    with patch.object(YoutubeIE, '_real_extract', return_value=info), \
                            patch.object(engine, 'process_audio', return_value={'source': 'whisper'}), \
                            engine.task_scope(str(uuid.uuid4()), '', events.append):
                        result = engine.run_extract('https://www.youtube.com/watch?v=fixture1234', 3.5, 9.5)
                finally:
                    server.shutdown()
                    worker.join(timeout=3)
            self.assertTrue(concurrent.is_set())
            self.assertCountEqual(requests, ['track.m3u8', 'init.mp4', *(f'track{i}.m4s' for i in range(1, 5))])
            download = next(e for e in events if e['stage'] == 'downloading')
            self.assertIn('downloadedBytes', download)
            self.assertNotIn('processedSeconds', download)
            self.assertFalse(any(e['stage'] == 'converting' and e['sequence'] < download['sequence'] for e in events))
            audio = engine.MEDIA / Path(result['audio_url']).name
            pcm = subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', str(audio), '-f', 's16le',
                                  '-ac', '1', '-ar', '8000', '-'], check=True, capture_output=True).stdout
            samples = array.array('h', pcm)
            self.assertAlmostEqual(len(samples) / 8000, 6, delta=.08)
            for position, frequency in [(0, 440), (8000, 880)]:
                part = samples[position:position+3200]
                crossings = sum(a <= 0 < b for a, b in zip(part, part[1:]))
                self.assertAlmostEqual(crossings / .4, frequency, delta=10)

    def test_video_proxy_matches_os_settings_and_keeps_bypassed_hosts_local(self):
        proxies = {'https':'http://127.0.0.1:7897','http':'http://127.0.0.1:7898'}
        with patch.object(engine.urllib.request,'getproxies',return_value=proxies), patch.object(engine.urllib.request,'proxy_bypass',return_value=False):
            self.assertEqual(engine._video_proxy('https://www.youtube.com/watch?v=fixture'),proxies['https'])
            self.assertEqual(engine._video_proxy('http://example.test/video'),proxies['http'])
            for url in ['http://127.0.0.1/video','http://127.0.0.2/video','http://[::1]/video','http://localhost/video']:
                self.assertEqual(engine._video_proxy(url),'')
        with patch.object(engine.urllib.request,'getproxies',return_value={'http':proxies['http']}), patch.object(engine.urllib.request,'proxy_bypass',return_value=False):
            self.assertEqual(engine._video_proxy('https://example.test/video'),proxies['http'])
        with patch.object(engine.urllib.request,'getproxies',return_value={}), patch.object(engine.urllib.request,'proxy_bypass',return_value=False):
            self.assertIsNone(engine._video_proxy('https://example.test/video'))
        with patch.object(engine.urllib.request,'proxy_bypass',return_value=True):
            self.assertEqual(engine._video_proxy('https://example.test/video'),'')

    def test_real_ffmpeg_range_uses_the_os_proxy_instead_of_resolving_media_directly(self):
        with tempfile.TemporaryDirectory() as directory:
            audio = Path(directory)/'fixture.mp3'
            subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-y','-f','lavfi','-i','sine=frequency=660:duration=90','-b:a','128k',str(audio)],check=True,capture_output=True)
            content=audio.read_bytes(); requests=[]
            class Proxy(BaseHTTPRequestHandler):
                def log_message(self,*args): pass
                def do_HEAD(self): self.respond(False)
                def do_GET(self): self.respond(True)
                def respond(self,body):
                    requests.append((self.path,self.headers.get('Range')))
                    match=engine.re.match(r'bytes=(\d+)-(\d*)',self.headers.get('Range',''))
                    start=int(match[1]) if match else 0
                    end=min(int(match[2]) if match and match[2] else len(content)-1,len(content)-1)
                    self.send_response(206 if match else 200)
                    self.send_header('Content-Type','audio/mpeg');self.send_header('Content-Length',str(end-start+1))
                    if match:self.send_header('Content-Range',f'bytes {start}-{end}/{len(content)}')
                    self.end_headers()
                    if body:self.wfile.write(content[start:end+1])
            server=ThreadingHTTPServer(('127.0.0.1',0),Proxy)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            proxy=f'http://127.0.0.1:{server.server_port}'
            try:
                with patch.object(engine.urllib.request,'getproxies',return_value={'http':proxy,'https':proxy}), patch.object(engine.urllib.request,'proxy_bypass',return_value=False), patch.object(engine,'process_audio',return_value={'sentences':[{'text':'Proxy audio.','start':0,'end':2}],'source':'whisper'}):
                    result=engine.run_extract('http://media.invalid/speech.mp3',1,3)
                decoded=subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-i',str(engine.MEDIA/Path(result['audio_url']).name),'-f','s16le','-ac','1','-ar','8000','-'],check=True,capture_output=True).stdout
                self.assertAlmostEqual(len(decoded)/2/8000,2,delta=.08)
                self.assertTrue(any(p.startswith('http://media.invalid/') for p,_ in requests))
                self.assertTrue(any(r for _,r in requests))
                if engine._supports_http_chunks():
                    requests.clear()
                    info = {'id': 'fixture1234', 'title': 'Offline', 'duration': 90, 'formats': [{
                        'url': 'http://media.invalid/speech.mp3', 'format_id': 'audio', 'ext': 'mp3',
                        'protocol': 'http', 'vcodec': 'none', 'acodec': 'mp3'}]}
                    with patch.object(YoutubeIE, '_real_extract', return_value=info), \
                            patch.object(engine, 'process_audio', return_value={'source': 'whisper'}), \
                            engine.task_scope(str(uuid.uuid4()), proxy, lambda _: None):
                        result = engine.run_extract('https://www.youtube.com/watch?v=fixture1234', 0, 75)
                    ranges = [r for _, r in requests if r]
                    self.assertIn('bytes=0-1048575', ranges)
                    self.assertTrue(any(r.startswith('bytes=1048576-') for r in ranges))
                    decoded = subprocess.run(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i',
                                              str(engine.MEDIA / Path(result['audio_url']).name), '-f', 's16le',
                                              '-ac', '1', '-ar', '8000', '-'], check=True, capture_output=True).stdout
                    self.assertAlmostEqual(len(decoded) / 16000, 75, delta=.08)
            finally:
                server.shutdown();server.server_close();thread.join(timeout=3)

    def test_connection_failure_native_recovery_preserves_options_and_is_bounded(self):
        attempts=[]
        class Video:
            def __init__(self,options):self.options=options;attempts.append(options)
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def extract_info(self,*args,**kwargs):
                if 'download_ranges' in self.options:raise engine.DownloadError('ffmpeg exited with code 4294967158')
                Path(self.options['outtmpl'].split('.%(ext)s')[0]+'.mp3').write_bytes(b'complete')
                return {'title':'Recovered'}
        def crop(args,**kwargs):
            self.assertEqual(Path(args[args.index('-i')+1]).read_bytes(),b'complete')
            Path(args[-1]).write_bytes(b'cropped')
        options={'proxy':'http://127.0.0.1:7897','cookiefile':'fixture-cookie','http_headers':{'Referer':'https://example.test'}}
        with tempfile.TemporaryDirectory() as directory, patch.object(engine,'YoutubeDL',Video),patch.object(engine.subprocess,'run',side_effect=crop):
            _,audio,_=engine._download_video_audio('https://example.test',options,2,32,Path(directory))
            self.assertEqual(audio.read_bytes(),b'cropped')
        self.assertEqual(len(attempts),2)
        for key in options:self.assertEqual(attempts[0][key],attempts[1][key])
        self.assertNotIn('download_ranges',attempts[1])
        self.assertEqual(attempts[1]['external_downloader'],'native')
        class Denied(Video):
            def extract_info(self,*args,**kwargs):raise engine.DownloadError('ffmpeg exited with code -138')
        attempts.clear()
        with patch.object(engine,'YoutubeDL',Denied):
            response=engine.api_extract(engine.ExtractReq(url='https://example.test',start=2,end=32))
        self.assertEqual(len(attempts),2)
        message=json.loads(response.body)['error']
        self.assertIn('系统代理',message);self.assertNotIn('4294967158',message)
        self.assertFalse(engine._media_connection_failed(Exception('ffmpeg exited with code 1')))

    def test_socks_proxy_uses_native_download_and_local_crop_without_ffmpeg_networking(self):
        seen=[]
        class Video:
            def __init__(self,options):seen.append(options);self.options=options
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def extract_info(self,*args,**kwargs):
                Path(self.options['outtmpl'].split('.%(ext)s')[0]+'.mp3').write_bytes(b'complete')
                return {}
        def crop(args,**kwargs):Path(args[-1]).write_bytes(b'cropped')
        with tempfile.TemporaryDirectory() as directory,patch.object(engine,'YoutubeDL',Video),patch.object(engine.subprocess,'run',side_effect=crop):
            _,audio,_=engine._download_video_audio('https://example.test',{'proxy':'socks5://127.0.0.1:1080'},1,3,Path(directory))
            self.assertEqual(audio.read_bytes(),b'cropped')
        self.assertEqual(len(seen),1);self.assertNotIn('download_ranges',seen[0]);self.assertEqual(seen[0]['external_downloader'],'native')
        self.assertIn('直播',seen[0]['match_filter']({'is_live':True}))

    def test_subtitles(self):
        file = Path(engine.DATA) / 'example.vtt'
        file.write_text('WEBVTT\n\n00:01:01.000 --> 00:01:03.000\nHello there.\n\n00:01:03.000 --> 00:01:05.000\nHow are you?\n', encoding='utf-8')
        sentences = engine.cues_to_sentences(engine.parse_vtt(str(file)), 60)
        self.assertEqual(sentences[0], {'text': 'Hello there.', 'start': 1, 'end': 3})
        self.assertEqual(sentences[1]['end'], 5)

    def test_document_and_no_space_dictation(self):
        import docx
        doc = docx.Document(); doc.add_paragraph('A real conversation.'); data = io.BytesIO(); doc.save(data)
        self.assertIn('A real conversation.', engine._extract_doc_text(data.getvalue(), 'sample.docx'))
        self.assertEqual(engine.word_break('what areyouupto', 'What are you up to?'), ['what', 'are', 'you', 'up', 'to'])

    def test_extraction_keeps_original_audio_and_clips_subtitle_window(self):
        class VideoFixture:
            def __init__(self, options):
                self.options = options
                if options.get('js_runtimes') != {'deno': {}, 'node': {}}:
                    raise AssertionError('Enable the supported Node runtime for YouTube EJS')
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, url, download):
                prefix = self.options['outtmpl'].split('.%(ext)s')[0]
                Path(prefix + '.mp3').write_bytes(b'audio-fixture')
                Path(prefix + '.en.vtt').write_text('WEBVTT\n\n00:00:58.000 --> 00:01:03.000\nHello there.\n\n00:01:03.000 --> 00:01:08.000\nHow are you?\n', encoding='utf-8')
                return {'title': 'Original video'}
        def align(path, cues, recognize):
            self.assertEqual(cues[0][0], -2)  # Keep the cue context; alignment handles cropped speech.
            return {'source': 'subtitles+alignment', 'sentences': engine.cues_to_sentences([(max(0,s),min(5,e),t) for s,e,t in cues])}
        with patch.object(engine, 'YoutubeDL', VideoFixture), patch.object(engine, 'process_audio', side_effect=align):
            result = engine.run_extract('https://example.test/video', 60, 65)
        self.assertEqual(result['source'], 'subtitles+alignment')
        self.assertEqual(result['sentences'][0]['start'], 0)
        self.assertEqual(result['sentences'][-1]['end'], 5)
        self.assertTrue(result['audio_url'].startswith('/media/'))

    def test_prepared_whisper_does_not_require_an_online_metadata_check(self):
        with patch.object(engine, '_whisper', None), patch('faster_whisper.utils.download_model', return_value='cached-model') as download, patch('faster_whisper.WhisperModel') as model:
            first = engine._get_whisper()
            self.assertIs(first, engine._get_whisper())
            download.assert_called_once_with(engine.WHISPER_MODEL, local_files_only=True)
            model.assert_called_once_with('cached-model', device='cpu', compute_type='int8', cpu_threads=6)

    def test_rejected_ffmpeg_range_uses_native_download_and_local_crop(self):
        # Real HTTP + yt-dlp + FFmpeg: server accepts ordinary GET but rejects Range.
        # Different tones verify the crop begins at the selected time, not at zero.
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'speech.mp3'
            subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
                            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
                            '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3',
                            '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', str(source)], check=True, capture_output=True)
            content = source.read_bytes()
            requests = []
            class Handler(BaseHTTPRequestHandler):
                def log_message(self, *args): pass
                def do_HEAD(self): self.respond(False)
                def do_GET(self): self.respond(True)
                def respond(self, body):
                    denied = bool(self.headers.get('Range'))
                    requests.append((self.command, denied))
                    self.send_response(403 if denied else 200)
                    self.send_header('Content-Type', 'audio/mpeg')
                    self.send_header('Content-Length', str(0 if denied else len(content)))
                    self.end_headers()
                    if body and not denied: self.wfile.write(content)
            server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
            worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
            try:
                def transcribe(path, cues, recognize):
                    pcm = subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
                                          '-i', path, '-f', 's16le', '-ac', '1', '-ar', '8000', '-'],
                                         check=True, capture_output=True).stdout
                    samples = array.array('h', pcm)
                    self.assertAlmostEqual(len(samples) / 8000, 2, delta=.08)
                    crossings = sum(a <= 0 < b for a, b in zip(samples, samples[1:]))
                    self.assertAlmostEqual(crossings / (len(samples) / 8000), 880, delta=10)
                    return {'sentences': [{'text': 'Original speech.', 'start': 0, 'end': 2}], 'source': 'whisper'}
                with patch.object(engine, 'process_audio', side_effect=transcribe):
                    result = engine.run_extract(f'http://127.0.0.1:{server.server_port}/speech.mp3', 3, 5)
                self.assertEqual(result['source'], 'whisper')
                self.assertIn(('GET', True), requests)
                self.assertIn(('GET', False), requests)
                self.assertTrue((engine.MEDIA / Path(result['audio_url']).name).is_file())
                self.assertFalse(list(engine.MEDIA.glob('_extract_*')))
                before = set(engine.MEDIA.glob('*.mp3'))
                with self.assertRaisesRegex(RuntimeError, '裁剪失败'):
                    engine.run_extract(f'http://127.0.0.1:{server.server_port}/speech.mp3', 7, 9)
                self.assertEqual(set(engine.MEDIA.glob('*.mp3')), before)
                self.assertFalse(list(engine.MEDIA.glob('_extract_*')))
            finally:
                server.shutdown(); server.server_close(); worker.join(timeout=3)

    def test_fallback_preserves_subtitle_offset_and_does_not_reuse_partial_files(self):
        attempts = []
        class VideoFixture:
            def __init__(self, options): self.options = options; attempts.append(options)
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, url, download):
                prefix = self.options['outtmpl'].split('.%(ext)s')[0]
                if 'download_ranges' in self.options:
                    Path(prefix + '.mp3').write_bytes(b'partial range must not be used')
                    raise engine.DownloadError('ERROR: ffmpeg exited with code 3436169992')
                Path(prefix + '.mp3').write_bytes(b'full audio')
                Path(prefix + '.en.vtt').write_text('WEBVTT\n\n00:00:58.000 --> 00:01:03.000\nHello there.\n', encoding='utf-8')
                return {'title': 'Retry'}
        def crop(args, **kwargs):
            self.assertEqual(Path(args[args.index('-i') + 1]).read_bytes(), b'full audio')
            Path(args[-1]).write_bytes(b'local crop')
        def align(path, cues, recognize):
            return {'source': 'subtitles+alignment', 'sentences': engine.cues_to_sentences([(max(0,s),min(5,e),t) for s,e,t in cues])}
        with patch.object(engine, 'YoutubeDL', VideoFixture), patch.object(engine.subprocess, 'run', side_effect=crop), patch.object(engine, 'process_audio', side_effect=align):
            result = engine.run_extract('https://example.test/video', 60, 65)
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[0]['http_headers'], attempts[1]['http_headers'])
        self.assertEqual(attempts[1]['external_downloader'], 'native')
        self.assertNotIn('download_ranges', attempts[1])
        self.assertEqual(result['sentences'], [{'text': 'Hello there.', 'start': 0, 'end': 3}])
        self.assertEqual((engine.MEDIA / Path(result['audio_url']).name).read_bytes(), b'local crop')

    def test_prefers_manual_subtitles_over_automatic_language_filename(self):
        class VideoFixture:
            def __init__(self, options): self.options=options
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, *args, **kwargs):
                prefix=self.options['outtmpl'].split('.%(ext)s')[0]
                Path(prefix+'.mp3').write_bytes(b'fixture')
                for lang,content in [('en','Manual speech.'),('en-orig','automatic wrong text')]:
                    Path(prefix+'.'+lang+'.vtt').write_text('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n'+content+'\n',encoding='utf-8')
                return {'subtitles':{'en':[{}]}}
        with tempfile.TemporaryDirectory() as directory, patch.object(engine,'YoutubeDL',VideoFixture):
            _,_,cues=engine._download_video_audio('https://example.test',{},None,None,Path(directory))
        self.assertEqual(cues[0][2],'Manual speech.')

    def test_forbidden_error_is_actionable_and_retry_is_bounded(self):
        class Denied:
            calls = 0
            def __init__(self, options): pass
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, *args, **kwargs):
                Denied.calls += 1
                raise engine.DownloadError('ERROR: ffmpeg exited with code 3436169992')
        with patch.object(engine, 'YoutubeDL', Denied):
            response = engine.api_extract(engine.ExtractReq(url='https://example.test/video', start=1, end=3))
            self.assertEqual(Denied.calls, 2)
            self.assertIn('HTTP 403', json.loads(response.body)['error'])
            self.assertIn('Cookie', json.loads(response.body)['error'])
            self.assertFalse(list(engine.MEDIA.glob('_extract_*')))
            Denied.calls = 0
            engine.api_extract(engine.ExtractReq(url='https://example.test/video'))
            self.assertEqual(Denied.calls, 1)
        self.assertTrue(engine._http_forbidden(Exception('ffmpeg exited with code -858797304')))
        self.assertTrue(engine._http_forbidden(Exception('HTTP Error 403: Forbidden')))
        self.assertFalse(engine._http_forbidden(Exception('ffmpeg exited with code 1')))

    def test_login_challenge_has_actionable_guidance_without_repeated_downloads(self):
        for message in ("Sign in to confirm you're not a bot. secret-token https://private.invalid", 'Sign in to confirm your age', 'Login required'):
            with self.subTest(message=message), patch.object(engine, 'YoutubeDL') as ydl:
                extract = ydl.return_value.__enter__.return_value.extract_info
                extract.side_effect = engine.DownloadError(message)
                response = engine.api_extract(engine.ExtractReq(url='https://example.test/video', start=1, end=3))
                self.assertEqual(extract.call_count, 1)
                error = json.loads(response.body)['error']
                self.assertIn('登录验证', error)
                self.assertIn('Cookie', error)
                self.assertNotIn('secret-token', error)
                self.assertNotIn('private.invalid', error)

    def test_other_errors_do_not_trigger_full_download(self):
        for message in ('ffmpeg exited with code 1', 'HTTP Error 404: Not Found', 'HTTP Error 403: Forbidden'):
            with self.subTest(message=message), patch.object(engine, 'YoutubeDL') as ydl:
                extract = ydl.return_value.__enter__.return_value.extract_info
                extract.side_effect = engine.DownloadError(message)
                response = engine.api_extract(engine.ExtractReq(url='https://example.test/video', start=1, end=3))
                self.assertEqual(response.status_code, 400)
                self.assertEqual(extract.call_count, 1)
        self.assertIsNone(engine._reject_live_fallback({'is_live': False}))
        self.assertIn('直播', engine._reject_live_fallback({'is_live': True}))

    def test_optional_subtitle_denial_retries_audio_only_in_clean_directory(self):
        attempts = []
        class Fixture:
            def __init__(self, options):
                self.options = options
                attempts.append(options)
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, url, download):
                prefix = self.options['outtmpl'].split('.%(ext)s')[0]
                if self.options['writesubtitles']:
                    Path(prefix + '.mp3').write_bytes(b'partial')
                    raise engine.DownloadError("ERROR: Unable to download video subtitles for 'en': HTTP Error 429")
                Path(prefix + '.mp3').write_bytes(b'complete')
                return {'title':'Test'}
        with patch.object(engine, 'YoutubeDL', Fixture), patch.object(engine, 'process_audio', return_value={'source':'whisper'}):
            result = engine.run_extract('https://example.test/video', 6, 20, cookie_text='# Netscape HTTP Cookie File\n')
            filename = engine.MEDIA / Path(result['audio_url']).name
            self.assertEqual(filename.read_bytes(), b'complete')
            self.assertEqual(len(attempts), 2)
            self.assertNotEqual(attempts[0]['outtmpl'], attempts[1]['outtmpl'])
            self.assertFalse(attempts[1]['writeautomaticsub'])
            self.assertIn('download_ranges', attempts[1])
            self.assertIsNot(attempts[0]['cookiefile'], attempts[1]['cookiefile'])
            self.assertEqual(attempts[0]['cookiefile'].getvalue(), attempts[1]['cookiefile'].getvalue())

    def test_cookie_stream_is_accepted_by_installed_extractor(self):
        from yt_dlp.extractor.youtube import YoutubeIE
        text = '# Netscape HTTP Cookie File\n' + ''.join(
            f'#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\t{name}\tfixture\n'
            for name in ['LOGIN_INFO', '__Secure-3PAPISID'])
        with engine._downloader({'cookiefile':io.StringIO(text), 'quiet':True}) as ydl:
            self.assertTrue(YoutubeIE(ydl).is_authenticated)
            self.assertFalse(ydl.cookiejar.get_cookie_header('https://example.test/'))

    def test_recognition_failure_cleans_audio_and_reports_the_actual_stage(self):
        before = set(engine.MEDIA.glob('*.mp3'))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'test.mp3'
            path.write_bytes(b'test')
            with patch.object(engine, '_download_video_audio', return_value=({},path,[])), \
                    patch.object(engine, 'process_audio', side_effect=RuntimeError('这段音频未识别到可靠的英语讲话，请调整截取范围。')):
                response = engine.api_extract(engine.ExtractReq(url='https://example.test/video', cookie_text='secret'))
                self.assertIn('未识别', json.loads(response.body)['error'])
        self.assertEqual(set(engine.MEDIA.glob('*.mp3')), before)

    def test_missing_alignment_model_uses_whisper_without_redownloading(self):
        with patch.object(engine, 'process_audio', side_effect=[engine.AlignmentUnavailable(), {'source':'whisper'}]) as process:
            result = engine._segment_audio('fixture.mp3', 'Video', [(0,1,'Text')], False)
        self.assertEqual(result['source'], 'whisper')
        self.assertEqual(process.call_args_list[-1].args[1], [])

    def test_download_failure_is_private_and_specific(self):
        for text, expected in [('HTTP Error 429: Too many requests','429'),
                               ('Requested format is not available','音轨'),
                               ('Private video','无法访问'),
                               ('Login required','重新登录'),
                               ('Unable to download webpage','网络设置')]:
            error = engine._extract_error(engine.DownloadError(text + ' https://secret.invalid/abc'), True)
            message = json.loads(error.body)['error']
            self.assertIn(expected, message)
            self.assertNotIn('secret', message)

    @unittest.skipUnless(all(importlib.util.find_spec(name) for name in ('torch', 'torchaudio', 'faster_whisper')),
                         'the HTTP service smoke test requires the bundled trainer runtime')
    def test_service_does_not_expose_source_or_credentials(self):
        token = 'test-token'
        source = Path(__file__).parent
        # The embedded test runtime lives in tmp/win-trainer, one level away
        # from server.py; make the module directory importable explicitly.
        bootstrap = 'import runpy, sys; sys.path.insert(0, sys.argv[1]); runpy.run_path(sys.argv[2], run_name="__main__")'
        proc = subprocess.Popen([sys.executable, '-u', '-c', bootstrap, str(source), str(source / 'server.py')], cwd=str(source), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, 'SPEAKHUB_TRAINER_TOKEN': token})
        try:
            port = json.loads(proc.stdout.readline())['port']; base = f'http://127.0.0.1:{port}'
            for _ in range(100):
                try:
                    req = urllib.request.Request(base + '/api/capabilities', headers={'x-speakhub-token': token})
                    with urllib.request.urlopen(req, timeout=1) as response: health = json.load(response)
                    break
                except OSError: time.sleep(.1)
            self.assertTrue(health['ok']); self.assertTrue(health['ffmpeg'])
            for route, headers, status in [('/api/health', {}, 401), ('/engine.py', {'x-speakhub-token': token}, 404), ('/cookies.txt', {'x-speakhub-token': token}, 404)]:
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(urllib.request.Request(base + route, headers=headers), timeout=3)
                self.assertEqual(error.exception.code, status)
        finally:
            proc.stdin.close()
            try: proc.wait(timeout=5)
            except subprocess.TimeoutExpired: proc.kill(); proc.wait()
            proc.stdout.close(); proc.stderr.close()

if __name__ == '__main__': unittest.main()
