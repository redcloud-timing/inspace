import json
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch
from task_progress import TaskProgress, current_task, ffmpeg_progress, report, task_scope


class TaskProgressTests(unittest.TestCase):
    def test_whitelisted_snapshots_reset_between_stages_and_do_not_export_secrets(self):
        events=[]
        with task_scope(str(uuid.uuid4()),'http://secret@localhost:1',events.append):
            report('resolving',reset=True,detail='retry-full')
            report('downloading',percent=45,downloadedBytes=400,totalBytes=900,url='https://secret',token='secret')
            report('models',percent=float('nan'))
            report('aligning',completedWindows=1,totalWindows=2,percent=50)
        self.assertNotIn('secret',json.dumps(events));self.assertEqual(events[-1]['stage'],'aligning')
        self.assertEqual(next(e for e in events if e['stage']=='downloading')['detail'],'retry-full')
        self.assertNotIn('downloadedBytes',events[-1]);self.assertEqual(events[-1]['percent'],50)
        self.assertNotIn('percent',next(e for e in events if e['stage']=='models'))
        self.assertEqual([e['sequence'] for e in events],list(range(1,len(events)+1)))
        self.assertIsNone(current_task.get())

    def test_unknown_totals_have_no_invented_percent_and_late_updates_are_ignored(self):
        events=[]
        with task_scope(str(uuid.uuid4()),sink=events.append) as task:
            task.update('downloading',downloadedBytes=1200)
            task.update('converting')
        task.update('downloading',percent=100)
        self.assertEqual(events[-1]['stage'],'converting');self.assertNotIn('percent',events[-1])

    def test_parallel_contexts_keep_their_own_task_identity(self):
        events=[];ids=[str(uuid.uuid4()),str(uuid.uuid4())]
        def run(task_id):
            with task_scope(task_id,sink=events.append):report('aligning',percent=50)
        threads=[threading.Thread(target=run,args=(task_id,)) for task_id in ids]
        for thread in threads:thread.start()
        for thread in threads:thread.join()
        self.assertEqual({e['taskId'] for e in events},set(ids));self.assertIsNone(current_task.get())

    def test_ffmpeg_machine_progress_is_measured_from_output_time(self):
        events=[]
        with tempfile.TemporaryDirectory() as directory,task_scope(str(uuid.uuid4()),sink=events.append):
            file=Path(directory)/'progress.txt'
            report('downloading')
            with ffmpeg_progress(file,10):
                file.write_text('out_time_us=2500000\nprogress=continue\n',encoding='ascii')
                deadline=time.monotonic()+2
                while not any(e.get('processedSeconds')==2.5 for e in events) and time.monotonic()<deadline:time.sleep(.05)
        event=next(e for e in events if e.get('processedSeconds')==2.5)
        self.assertEqual(event['percent'],25);self.assertEqual(event['totalSeconds'],10)

    def test_ffmpeg_range_download_reports_bytes_speed_and_estimated_total_only_while_downloading(self):
        events=[]
        with tempfile.TemporaryDirectory() as directory,task_scope(str(uuid.uuid4()),sink=events.append):
            file=Path(directory)/'progress.txt'
            report('resolving',detail='range')
            with ffmpeg_progress(file,10):
                file.write_text('out_time_us=1000000\ntotal_size=125000\nprogress=continue\n',encoding='ascii')
                deadline=time.monotonic()+2
                while not any(e.get('downloadedBytes')==125000 for e in events) and time.monotonic()<deadline:time.sleep(.03)
                first=next(e for e in events if e.get('downloadedBytes')==125000)
                self.assertEqual(first['stage'],'downloading')
                self.assertEqual(first['detail'],'range')
                self.assertAlmostEqual(first['totalBytes'],1250000)
                self.assertIs(first['totalBytesEstimated'],True)
                self.assertNotIn('speedBytesPerSecond',first)
                time.sleep(.3)
                file.write_text('out_time_us=2000000\ntotal_size=250000\nprogress=continue\n',encoding='ascii')
                deadline=time.monotonic()+2
                while not any(e.get('speedBytesPerSecond',0)>0 for e in events) and time.monotonic()<deadline:time.sleep(.03)
                second=next(e for e in events if e.get('speedBytesPerSecond',0)>0)
                self.assertGreater(second['speedBytesPerSecond'],0)
                self.assertAlmostEqual(second['percent'],20)
                self.assertGreater(second['etaSeconds'],0)
                # The postprocessor reuses this file for MP3 output. Its bytes
                # must not be presented as more downloaded source bytes.
                report('converting',reset=True)
                file.write_text('out_time_us=100000\ntotal_size=999999\nprogress=continue\n',encoding='ascii')
                deadline=time.monotonic()+2
                while not any(e.get('stage')=='converting' and e.get('processedSeconds')==.1 for e in events) and time.monotonic()<deadline:time.sleep(.03)
                converted=next(e for e in events if e.get('stage')=='converting' and e.get('processedSeconds')==.1)
                for key in ('downloadedBytes','totalBytes','speedBytesPerSecond','totalBytesEstimated'):
                    self.assertNotIn(key,converted)

    def test_ffmpeg_bytes_are_not_reported_while_converting_a_local_crop(self):
        events=[]
        with tempfile.TemporaryDirectory() as directory,task_scope(str(uuid.uuid4()),sink=events.append):
            file=Path(directory)/'progress.txt'
            report('converting',reset=True,totalSeconds=10,processedSeconds=0,percent=0)
            with ffmpeg_progress(file,10):
                file.write_text('out_time_us=5000000\ntotal_size=640000\nprogress=continue\n',encoding='ascii')
                deadline=time.monotonic()+2
                while not any(e.get('processedSeconds')==5 for e in events) and time.monotonic()<deadline:time.sleep(.03)
            event=next(e for e in events if e.get('processedSeconds')==5)
            self.assertEqual(event['stage'],'converting')
            self.assertEqual(event['percent'],50)
            for key in ('downloadedBytes','totalBytes','speedBytesPerSecond','totalBytesEstimated'):
                self.assertNotIn(key,event)

    def test_task_network_override_does_not_change_environment_or_leak_between_requests(self):
        import engine
        proxy='http://owned-task-token@127.0.0.1:9876'
        with task_scope(str(uuid.uuid4()),proxy,sink=lambda _:None):
            self.assertEqual(engine._video_proxy('https://media.invalid'),proxy)
        with patch.object(engine.urllib.request,'proxy_bypass',return_value=False),patch.object(engine.urllib.request,'getproxies',return_value={}):
            self.assertIsNone(engine._video_proxy('https://media.invalid'))

if __name__=='__main__':unittest.main()
