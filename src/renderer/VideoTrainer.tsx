import { AnnotatedText } from './AnnotatedText'
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { compareTrainerWords, trainerPlaybackRange, trainerSentenceGroups, trainerSentenceGroupAt, trainerSentenceNumber, type TrainerSentenceGroup, type TrainerMaterial, type TrainerMode, type TrainerHealth, type TrainerAssessment } from '../shared/trainer'
import './trainer.css'
import { TrainerNetworkSettings } from './TrainerNetworkSettings'
import { TrainerTaskProgress } from './TrainerTaskProgress'
import { TrainerCompanionPanel } from './TrainerCompanionPanel'
import { DictionaryPopover, readSelectedSelection } from './DictionaryPopover'
import { linkedTime, videoAddress, videoLinkInput, youtubeVideoId } from '../shared/video-login'
import { VideoLoginPanel } from './VideoLoginPanel'
import type { CompanionState } from '../shared/trainer-companion'
import { defaultTrainerNetworkSettings, type TrainerNetworkSettings as NetworkSettings, type TrainerTaskProgress as TaskProgress } from '../shared/trainer-task'

const modes: Record<TrainerMode, string> = { blind: '盲听听写', listen: '精听', shadow: '录音跟读', flow: '整篇连读' }
const message = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
export function parseTrainerTime(value: string): number | undefined {
  if (!value.trim()) return undefined
  if (!/^\d+(?::[0-5]?\d){0,2}(?:\.\d+)?$/.test(value.trim())) throw new Error('时间请填写秒数、分:秒或时:分:秒。')
  return value.trim().split(':').reduce((n, s) => n * 60 + Number(s), 0)
}
function formatTimeInput(value: string): string {
  const text = value.trim().replaceAll('：', ':')
  if (!/^\d+$/.test(text)) return text
  const digits = text.replace(/^0+(?=\d)/, '')
  if (digits.length <= 2) return `0:${digits.padStart(2, '0')}`
  if (digits.length <= 4) return `${digits.slice(0, -2)}:${digits.slice(-2)}`
  return `${digits.slice(0, -4)}:${digits.slice(-4, -2)}:${digits.slice(-2)}`
}
function clockTime(seconds: number) {
  const parts = [String(Math.floor(seconds / 60) % 60), String(seconds % 60).padStart(2, '0')]
  if (seconds >= 3600) { parts[0] = parts[0].padStart(2, '0'); parts.unshift(String(Math.floor(seconds / 3600))) }
  return parts.join(':')
}

export function VideoTrainer({ initial, onLearning }: { initial?: { materialId: string; sentenceId?: string }; onLearning: () => void }) {
  const api = window.speaksub.trainer
  const [library, setLibrary] = useState<TrainerMaterial[]>([]), [material, setMaterial] = useState<TrainerMaterial>()
  const [health, setHealth] = useState<TrainerHealth>(), [voices, setVoices] = useState<Record<string, Array<{ id: string; label: string }>>>({})
  const [url, setUrl] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState(''), [vocals, setVocals] = useState(false)
  const [input, setInput] = useState(''), [title, setTitle] = useState(''), [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [networkSettings, setNetworkSettings] = useState<NetworkSettings>({ ...defaultTrainerNetworkSettings }), [taskProgress, setTaskProgress] = useState<TaskProgress>(), [trackTask, setTrackTask] = useState(false)
  const [typed, setTyped] = useState(''), [comparison, setComparison] = useState<ReturnType<typeof compareTrainerWords>>()
  const [assessment, setAssessment] = useState<TrainerAssessment>(), [engine, setEngine] = useState<'whisper' | 'azure'>('whisper')
  const [playing, setPlaying] = useState(false), [recording, setRecording] = useState(false), [recordUrl, setRecordUrl] = useState('')
  const [activeWord, setActiveWord] = useState<{ sentence: number; word: number }>(), [lookup, setLookup] = useState<{ word: string; context: string; sentenceId: string }>()
  const [key, setKey] = useState(''), [region, setRegion] = useState('southeastasia')
  const [companionBusy, setCompanionBusy] = useState(false), [companionActive, setCompanionActive] = useState(false)
  const [companionCollapsed, setCompanionCollapsed] = useState(false)
  const [importFailed, setImportFailed] = useState(false)
  const [videoLoginBusy, setVideoLoginBusy] = useState(false)
  const [loginRevision, setLoginRevision] = useState(0)
  const [query, setQuery] = useState('')
  const linkStart = linkedTime(url)
  const address = videoLinkInput(url)
  const errorStatus = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error && !material) errorStatus.current?.scrollIntoView?.({ block: 'start' })
  }, [error, material])
  const matching = youtubeVideoId(address)
  const savedVideo = matching && library.find(m => m.url && youtubeVideoId(m.url) === matching && m.audio)
  const shown = library.filter(m => m.title.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))
  const recordFinished = useRef<Promise<void>>(Promise.resolve()), resolveRecord = useRef<(() => void) | undefined>(undefined)
  const recordedPlayAllowed = useRef(false)
  const current = useRef(material); current.current = material
  const mounted = useRef(true), job = useRef(false), generation = useRef(0), playback = useRef(0), lookupGeneration = useRef(0)
  const audio = useRef<HTMLAudioElement | undefined>(undefined), recorder = useRef<MediaRecorder | undefined>(undefined), stream = useRef<MediaStream | undefined>(undefined), loopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const frame = useRef(0), recordingUrl = useRef(''), recordTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cache = useRef(new Map<string, { url: string; marks: Array<{ w: string; t: number; d: number }> }>())
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const companionState = useRef<CompanionState | undefined>(undefined), navigating = useRef(false), leaving = useRef(false)
  const systemVoiceFallback = useRef(false)
  const taskStatus = useRef<HTMLDivElement>(null), taskGeneration = useRef(0)
  const mode = material?.progress.mode
  const sentenceGroups = material ? trainerSentenceGroups(material.sentences) : []
  const sentenceGroup = material ? trainerSentenceGroupAt(material.sentences, material.progress.index) : undefined
  const sentence = sentenceGroup?.chunks[0]
  const sentencePosition = sentenceGroup ? sentenceGroups.findIndex(g => g.first === sentenceGroup.first) : -1
  const refresh = async () => { const data = await api.list(); if (mounted.current) setLibrary(data.materials); return data.materials }
  const recordedPlayback = useRef<HTMLAudioElement | null>(null)
  const stop = (includeRecording = true) => {
    if (includeRecording) recordedPlayback.current?.pause()
    playback.current++; clearTimeout(loopTimer.current); cancelAnimationFrame(frame.current)
    window.speechSynthesis?.cancel()
    if (audio.current) { audio.current.pause(); audio.current.onended = null; audio.current.onerror = null; audio.current.removeAttribute('src'); audio.current.load(); audio.current = undefined }
    if (mounted.current) { setPlaying(false); setActiveWord(undefined) }
  }
  const abandonRecording = () => {
    clearTimeout(recordTimer.current)
    if (recorder.current) { recorder.current.onstop = null; if (recorder.current.state !== 'inactive') recorder.current.stop(); recorder.current = undefined }
    stream.current?.getTracks().forEach(t => t.stop()); stream.current = undefined
    if (mounted.current) setRecording(false)
    resolveRecord.current?.(); resolveRecord.current = undefined
  }
  const cleanExercise = () => { generation.current++; lookupGeneration.current++; stop(); abandonRecording(); setTyped(''); setComparison(undefined); setAssessment(undefined); setLookup(undefined); if (recordingUrl.current) URL.revokeObjectURL(recordingUrl.current); recordingUrl.current = ''; setRecordUrl('') }
  const persist = (next: TrainerMaterial) => {
    current.current = next; setMaterial(next)
    saveQueue.current = saveQueue.current.catch(() => undefined).then(() => api.progress(next.id, next.progress))
    void saveQueue.current.catch(e => { if (mounted.current) setError(message(e)) })
  }
  const change = (patch: Partial<TrainerMaterial['progress']>) => {
    const m = current.current; if (!m || navigating.current || leaving.current) return
    if (patch.index !== undefined) patch = { ...patch, index: trainerSentenceGroupAt(m.sentences, patch.index).first }
    if (patch.index !== undefined || patch.mode !== undefined) cleanExercise(); else stop()
    persist({ ...m, progress: { ...m.progress, ...patch } })
    const active = companionState.current
    if (patch.index === undefined || patch.index === m.progress.index || !active || active.source.materialId !== m.id || active.source.mode === 'flow') return
    navigating.current = true; setCompanionBusy(true)
    void saveQueue.current.then(() => window.speaksub.companion.context({ sessionId: active.sessionId, materialId: m.id, sentenceId: m.sentences[patch.index!].id }))
      .catch(e => { if (mounted.current) setError(message(e)) })
      .finally(() => { navigating.current = false; if (mounted.current) setCompanionBusy(false) })
  }
  const open = (m: TrainerMaterial, sentenceId?: string) => {
    cleanExercise(); setError(''); setNotice(''); setImportFailed(false)
    const found = sentenceId ? m.sentences.findIndex(s => s.id === sentenceId) : m.progress.index
    const index = trainerSentenceGroupAt(m.sentences, Math.max(0, found)).first
    persist({ ...m, progress: { ...m.progress, index: Math.max(0, index), ...(sentenceId ? { mode: 'listen' as const } : {}) } })
  }
  const leave = async () => {
    const openMaterial = current.current
    if (!openMaterial || leaving.current || job.current || companionBusy) return
    leaving.current = true; setBusy('正在保存练习…'); setError('')
    cleanExercise()
    try {
      await saveQueue.current
      if (companionState.current?.source.materialId === openMaterial.id) await window.speaksub.endPractice()
      if (!mounted.current) return
      current.current = undefined; setMaterial(undefined); setCompanionCollapsed(false)
      setUrl(''); setFrom(''); setTo(''); setQuery(''); setNotice(''); setImportFailed(false)
      await refresh()
    } catch (e) { if (mounted.current) setError(message(e)) }
    finally { leaving.current = false; if (mounted.current) setBusy('') }
  }
  const run = async (label: string, work: () => Promise<void>, track = false, local = false) => {
    if (job.current) return
    job.current = true; taskGeneration.current++; setBusy(label); setError(''); setNotice(''); setTrackTask(track); setTaskProgress(undefined)
    if (track) setImportFailed(false)
    try { await work() } catch (e) { if (mounted.current) { setError(message(e)); if (track && !local && !/取消/.test(message(e))) setImportFailed(true) } }
    finally { job.current = false; if (mounted.current) { setBusy(''); setTrackTask(false) } }
  }
  useEffect(() => {
    if (trackTask && busy) taskStatus.current?.scrollIntoView?.({ block: 'start' })
  }, [trackTask, busy])
  useEffect(() => {
    if (!trackTask) return
    let active = true, polling = false
    const poll = async () => {
      if (polling) return
      polling = true
      const generation = taskGeneration.current
      try { const p = await api.taskProgress(); if (active && generation === taskGeneration.current && p) setTaskProgress(previous => previous?.taskId === p.taskId && previous.sequence > p.sequence ? previous : p) } catch { /* The task result reports failures; telemetry is optional. */ }
      finally { polling = false }
    }
    void poll(); const timer = setInterval(() => { void poll() }, 500)
    return () => { active = false; clearInterval(timer) }
  }, [trackTask, api])
  useEffect(() => {
    mounted.current = true
    void refresh().then(items => { if (mounted.current && initial) { const found = items.find(m => m.id === initial.materialId); if (found) open(found, initial.sentenceId); else setError('原材料已删除，收藏中的原文仍保留在学习卡片。') } }).catch(e => setError(message(e)))
    void Promise.all([api.health(), api.voices()]).then(([h, v]) => { if (mounted.current) { setHealth(h); setVoices(v); setEngine(h.azure ? 'azure' : 'whisper') } }).catch(e => { if (mounted.current) setError(message(e)) })
    return () => {
      mounted.current = false; generation.current++; lookupGeneration.current++; stop(); abandonRecording()
      cache.current.forEach(value => URL.revokeObjectURL(value.url)); cache.current.clear()
      if (recordingUrl.current) URL.revokeObjectURL(recordingUrl.current)
    }
  }, [])
  useEffect(() => {
    const companion = window.speaksub.companion
    if (!companion) return
    let active = true
    let received = false
    void companion.state().then(s => { if (active && !received) { companionState.current = s; setCompanionActive(Boolean(s)) } }).catch(() => undefined)
    const off = companion.onState(s => { received = true; if (active) { companionState.current = s; setCompanionActive(Boolean(s)); setCompanionBusy(Boolean(s?.busy) || navigating.current) } })
    const prepare = companion.onPrepareMedia(token => {
      const prepareMedia = async () => {
        stop()
        if (recorder.current?.state === 'recording') { recorder.current.stop(); await recordFinished.current }
        else if (job.current) throw new Error('训练正在处理，请完成后再继续聊天。')
        generation.current++ // Release any microphone permission that resolves after this switch.
        await saveQueue.current // Resume must use the final visible sentence, never an older save.
      }
      void prepareMedia().then(() => companion.mediaStopped(token), e => companion.mediaStopped(token, message(e))).catch(e => { if (active) setError(message(e)) })
    })
    return () => { active = false; off(); prepare() }
  }, [])
  const synth = async (value: string, m: TrainerMaterial) => {
    const id = m.progress.voice + '\n' + value
    let entry = cache.current.get(id)
    if (!entry) {
      const result = await api.tts(value, m.progress.accent, m.progress.voice)
      if (!mounted.current) throw new Error('播放已取消。')
      const bytes = Uint8Array.from(atob(result.audio_b64), c => c.charCodeAt(0))
      entry = { url: URL.createObjectURL(new Blob([bytes], { type: result.mime })), marks: result.marks }
      if (cache.current.size >= 60) { const first = cache.current.keys().next().value!; URL.revokeObjectURL(cache.current.get(first)!.url); cache.current.delete(first) }
      cache.current.set(id, entry)
    }
    return entry
  }
  const play = async (word?: string) => {
    const m = current.current; if (!m || recording || busy || companionBusy) return
    if (playing && !word) { stop(); return }
    stop(); const token = playback.current, index = trainerSentenceGroupAt(m.sentences, m.progress.index).first, flow = m.progress.mode === 'flow' && !word
    const group = trainerSentenceGroupAt(m.sentences, index), targetChunks = flow ? m.sentences : group.chunks
    const firstTarget = flow ? 0 : group.first
    setError('')
    try {
      await window.speaksub.companion?.pause()
      if (!mounted.current || token !== playback.current) return
      if ((!m.audio || word) && systemVoiceFallback.current) { await speakWithSystem(m, token, flow, word); return }
      const generated = m.audio && !word ? undefined : await synth(word || (flow ? m.sentences.map(s => s.text).join(' ') : group.text), m)
      const source = generated?.url ?? await api.media(m.id)
      if (!mounted.current || token !== playback.current) return
      const player = new Audio(source); audio.current = player; player.playbackRate = m.progress.rate
      const range = trainerPlaybackRange(m.sentences, index, flow)
      const start = generated ? 0 : range.start
      const end = generated ? Infinity : range.end
      let finished = false
      const finish = () => {
        if (finished || token !== playback.current) return; finished = true
        player.pause(); cancelAnimationFrame(frame.current); setPlaying(false); setActiveWord(undefined)
        if (m.progress.loop && !word) loopTimer.current = setTimeout(() => { if (token === playback.current) void play() }, 1400)
      }
      player.onended = finish
      player.onerror = () => { if (token === playback.current) { finish(); setError('音频无法播放，请检查原声文件是否存在，或重新提取视频。') } }
      const tick = () => {
        if (token !== playback.current || finished) return
        const time = player.currentTime
        if (time >= end) { finish(); return }
        if (!word) {
          let si = firstTarget, wi = -1
          if (generated) {
            const mark = generated.marks.findIndex(t => time >= t.t && time < t.t + t.d)
            if (mark >= 0) {
              let remaining = mark
              for (let offset = 0; offset < targetChunks.length; offset++) {
                const count = targetChunks[offset].text.split(/\s+/).length
                if (remaining < count || offset === targetChunks.length - 1) { si = firstTarget + offset; wi = Math.min(remaining, count - 1); break }
                remaining -= count
              }
            }
          } else {
            if (flow) {
              si = m.sentences.findIndex(s => time >= (s.start ?? 0) && time < (s.end ?? 0))
              if (si < 0) si = m.sentences.reduce((last, s, i) => (s.start ?? 0) <= time ? i : last, -1)
            } else {
              let local = group.chunks.findIndex(s => time >= (s.start ?? 0) && time < (s.end ?? 0))
              if (local < 0) local = group.chunks.reduce((last, s, i) => (s.start ?? 0) <= time ? i : last, 0)
              si = group.first + local
            }
            const selected = m.sentences[si]
            if (selected?.words?.length) {
              wi = selected.words.findIndex(w => time >= w.t && time < w.t + w.d)
              if (wi < 0 && time >= (selected.start ?? 0)) wi = selected.words.length - 1
            }
            else if (selected && time >= (selected.start ?? 0)) wi = Math.min(selected.text.split(/\s+/).length - 1, Math.floor((time - (selected.start ?? 0)) / Math.max(0.1, (selected.end ?? 0) - (selected.start ?? 0)) * selected.text.split(/\s+/).length))
          }
          if (flow && si >= 0 && current.current?.id === m.id) {
            const nextIndex = trainerSentenceGroupAt(current.current.sentences, si).first
            if (current.current.progress.index !== nextIndex) persist({ ...current.current, progress: { ...current.current.progress, index: nextIndex } })
          }
          setActiveWord(previous => previous?.sentence === si && previous.word === wi ? previous : { sentence: si, word: wi })
        }
        frame.current = requestAnimationFrame(tick)
      }
      await new Promise<void>((resolve, reject) => { player.onloadedmetadata = () => resolve(); player.addEventListener('error', () => reject(new Error('原声音频无法载入。')), { once: true }); if (player.readyState >= 1) resolve() })
      if (token !== playback.current) return
      player.currentTime = start; await player.play()
      if (token !== playback.current) { player.pause(); return }
      setPlaying(true); frame.current = requestAnimationFrame(tick)
    } catch (e) {
      if (!mounted.current || token !== playback.current) return
      if (!m.audio || word) {
        systemVoiceFallback.current = true
        try { await speakWithSystem(m, token, flow, word); return } catch (fallbackError) { if (token === playback.current) { stop(); setError(message(fallbackError)) }; return }
      }
      stop(); setError(message(e))
    }
  }
  const speakWithSystem = async (m: TrainerMaterial, token: number, flow: boolean, word?: string) => {
    const synthesis = window.speechSynthesis
    if (!synthesis) throw new Error('标准发音服务暂不可用，系统也未提供语音朗读。视频原声仍可正常使用。')
    if (!synthesis.getVoices().length) await new Promise(resolve => setTimeout(resolve, 500))
    if (!mounted.current || token !== playback.current) return
    const choices = synthesis.getVoices(), voice = choices.find(v => v.lang.replace('_', '-') === m.progress.accent) ?? choices.find(v => /^en[-_]/i.test(v.lang))
    if (!voice) throw new Error('标准发音服务暂不可用。请在 Windows 语言设置中安装英语语音后重试；视频原声不受影响。')
    setNotice(`在线标准发音暂不可用，已使用系统英语语音「${voice.name}」。系统语音可能与所选在线嗓音不同。`)
    const group = trainerSentenceGroupAt(m.sentences, m.progress.index)
    const indices = flow ? m.sentences.map((_, i) => i) : group.chunks.map((_, i) => group.first + i)
    let cursor = 0
    const speakNext = () => {
      if (!mounted.current || token !== playback.current) return
      const si = indices[cursor], value = word || m.sentences[si].text
      const utterance = new SpeechSynthesisUtterance(value); utterance.voice = voice; utterance.lang = voice.lang; utterance.rate = m.progress.rate
      utterance.onboundary = event => { if (token === playback.current && !word) setActiveWord({ sentence: si, word: Math.max(0, value.slice(0, event.charIndex).trim().split(/\s+/).filter(Boolean).length) }) }
      utterance.onend = () => {
        if (token !== playback.current) return
        cursor++
        if (cursor < indices.length) { speakNext(); return }
        setPlaying(false); setActiveWord(undefined)
        if (m.progress.loop && !word) loopTimer.current = setTimeout(() => { cursor = 0; speakNext() }, 1400)
      }
      utterance.onerror = event => { if (token === playback.current && event.error !== 'canceled' && event.error !== 'interrupted') { setPlaying(false); setError('系统英语朗读失败，请检查 Windows 语音设置。') } }
      setPlaying(true); synthesis.speak(utterance)
    }
    speakNext()
  }
  const next = (delta: number) => {
    if (!material || busy || recording) return
    const groups = trainerSentenceGroups(material.sentences), position = Math.max(0, groups.findIndex(g => g.first === trainerSentenceGroupAt(material.sentences, material.progress.index).first))
    change({ index: groups[(position + delta + groups.length) % groups.length].first })
  }
  const check = () => run('正在对比听写…', async () => {
    const m = current.current; if (!m) return
    stop(); const token = generation.current, group = trainerSentenceGroupAt(m.sentences, m.progress.index), s = group.chunks[0]
    const words = await api.segment(typed, group.text), result = compareTrainerWords(group.text, words.join(' '))
    await api.attempt({ materialId: m.id, sentenceId: s.id, mode: 'blind', engine: 'dictation', text: words.join(' '), score: result.score })
    if (mounted.current && token === generation.current) { setTyped(words.join(' ')); setComparison(result) }
  })
  const record = async () => {
    if (recorder.current?.state === 'recording') { recorder.current.stop(); return }
    if (job.current || companionBusy || !material || !sentence) return
    stop(); setError(''); setAssessment(undefined); setComparison(undefined)
    if (recordingUrl.current) URL.revokeObjectURL(recordingUrl.current)
    recordingUrl.current = ''; setRecordUrl('')
    const m = material, group = trainerSentenceGroupAt(material.sentences, material.progress.index), s = group.chunks[0], reference = group.text, token = generation.current, selectedEngine = engine
    job.current = true; setBusy('正在打开麦克风…')
    try {
      await window.speaksub.companion?.pause()
      if (!mounted.current || token !== generation.current) return
      const selected = await window.speaksub.getMicrophoneInput()
      const capture = await navigator.mediaDevices.getUserMedia({ audio: selected.deviceId && selected.deviceId !== 'default' ? { deviceId: { exact: selected.deviceId } } : true })
      if (!mounted.current || token !== generation.current) { capture.getTracks().forEach(t => t.stop()); return }
      stream.current = capture
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t))
      const rec = new MediaRecorder(capture, mime ? { mimeType: mime } : undefined), chunks: Blob[] = []
      recorder.current = rec
      recordFinished.current = new Promise(resolve => { resolveRecord.current = resolve })
      rec.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      rec.onerror = () => { abandonRecording(); setError('录音中断，请检查麦克风后重试。') }
      rec.onstop = () => {
        clearTimeout(recordTimer.current); capture.getTracks().forEach(t => t.stop()); recorder.current = undefined; setRecording(false)
        const blob = new Blob(chunks, { type: rec.mimeType })
        if (recordingUrl.current) URL.revokeObjectURL(recordingUrl.current)
        recordingUrl.current = URL.createObjectURL(blob); setRecordUrl(recordingUrl.current)
        void run(selectedEngine === 'azure' ? '正在分析音素发音…' : '正在本地识别（首次需要准备模型）…', async () => {
          let usedEngine = selectedEngine
          let result: Awaited<ReturnType<typeof api.record>>
          const request = { audio: new Uint8Array(await blob.arrayBuffer()), mime: rec.mimeType, reference, accent: m.progress.accent, engine: selectedEngine }
          try { result = await api.record(request) }
          catch (e) {
            if (selectedEngine !== 'azure' || !/quota|forbidden|exceed|403|429|未配置/i.test(message(e))) throw e
            usedEngine = 'whisper'; result = await api.record({ ...request, engine: 'whisper' })
            if (mounted.current) { setEngine('whisper'); setNotice('Azure 暂不可用，已改用本地文字匹配；这不是发音评分。') }
          }
          const comparison = compareTrainerWords(reference, result.text)
          await api.attempt({ materialId: m.id, sentenceId: s.id, mode: 'shadow', engine: usedEngine, text: result.text, score: result.assessment?.scores?.pronunciation ?? comparison.score, assessment: result.assessment })
          if (mounted.current && token === generation.current) { setAssessment(result.assessment); setComparison(result.assessment ? undefined : comparison); setTyped(result.text) }
        }).finally(() => { resolveRecord.current?.(); resolveRecord.current = undefined })
      }
      rec.start(); setRecording(true); recordTimer.current = setTimeout(() => { if (rec.state === 'recording') rec.stop() }, 120000)
    } catch (e) { abandonRecording(); if (mounted.current) setError(message(e)) }
    finally { job.current = false; if (mounted.current) setBusy('') }
  }
  const lookupWord = (raw: string, si: number) => {
    const openMaterial = current.current; if (!openMaterial?.sentences[si]) return
    const group = trainerSentenceGroupAt(openMaterial.sentences, Math.max(0, si))
    const word = raw.trim().replace(/^[^A-Za-z]+|[^A-Za-z']+$/g, ''); if (!word) return
    setLookup({ word, context: group.text, sentenceId: group.chunks[0].id })
  }
  const lookupSentenceSelection = (event: ReactMouseEvent<HTMLDivElement>) => {
    const container = event.currentTarget
    window.setTimeout(() => {
      const selected = readSelectedSelection(container, mode === 'flow' ? '[data-trainer-sentence]' : '.vt-sentence')
      if (!selected || selected.text.length > 120) return
      const rawIndex = selected.unit.dataset.trainerSentence
      const sentenceIndex = rawIndex === undefined ? material?.progress.index : Number(rawIndex)
      if (sentenceIndex === undefined) return
      const openMaterial = current.current
      if (!openMaterial) return
      const group = trainerSentenceGroupAt(openMaterial.sentences, Math.max(0, sentenceIndex)), source = group.chunks[0]
      setLookup({ word: selected.text, context: group.text, sentenceId: source.id })
      window.getSelection()?.removeAllRanges()
    }, 0)
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!material || busy || companionBusy || e.altKey || e.ctrlKey || e.metaKey) return
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON') return
      if (e.code === 'Space') { e.preventDefault(); if (mode === 'shadow') void record(); else void play() }
      if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); next(1) }
      if (e.key === 'ArrowLeft') { e.preventDefault(); next(-1) }
    }
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler)
  })
  const favorite = (term?: string, sentenceId?: string) => run('正在保存卡片…', async () => { if (!material || !sentence) return; await api.favorite(material.id, sentenceId ?? sentence.id, term); setNotice('已保存到学习中心，卡片保留原文和视频来源。') })
  useEffect(() => {
    if (mode !== 'flow' || activeWord === undefined || activeWord.sentence < 0) return
    const activeGroup = material ? trainerSentenceGroupAt(material.sentences, activeWord.sentence) : undefined
    document.querySelector(`[data-trainer-sentence="${activeGroup?.first ?? activeWord.sentence}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [mode, activeWord?.sentence])
  const importMedia = (local = false) => {
    let start: number | undefined, end: number | undefined, link = ''
    try {
      if (!local) link = videoAddress(address)
      start = parseTrainerTime(formatTimeInput(from))
      end = parseTrainerTime(formatTimeInput(to))
      if (start === undefined && end !== undefined) start = 0
      if (start !== undefined && (end === undefined || end <= start)) throw new Error('请填写晚于开始时间的结束时间，或清空两项导入全部。')
    } catch (e) { setImportFailed(false); setError(message(e)); setNotice(''); return }
    const options = { start, end, vocals }
    void run(local ? '正在导入本地原声…' : '正在提取原声并分句…', async () => {
      const m = local ? await api.importLocalMedia(options) : await api.importVideo({ url: link, ...options })
      if (!m || !mounted.current) return
      setLibrary(items => [m, ...items.filter(item => item.id !== m.id)])
      open(m)
    }, true, local)
  }
  const loginUrl = material ? (material.url ?? '') : address
  const loginPanel = <VideoLoginPanel key={loginRevision} api={api} url={loginUrl} disabled={!!busy} retry={importFailed} onBusy={setVideoLoginBusy} onImported={() => {
    setNotice('本站登录信息已导入。'); setError(''); if (importFailed) importMedia()
  }}/>
  const importLogin = async () => {
    let updated = false
    await run('正在导入 Cookie…', async () => {
      updated = await api.importCookies(loginUrl)
      if (updated) { setLoginRevision(v => v + 1); setNotice('Cookie 已导入，下次提取视频时生效。') }
    })
    if (updated && importFailed && mounted.current) importMedia()
  }
  const advancedSettings = <details className="vt-panel"><summary>视频登录与发音评测设置</summary>{material && loginPanel}<p>已有 Cookie 文件也可手动导入。Azure 用于可选发音评测。</p><button className="sh-secondary" disabled={!!busy || videoLoginBusy} onClick={() => void importLogin()}>{importFailed ? '导入 cookies.txt 并重试' : '导入 cookies.txt'}</button><form onSubmit={e => { e.preventDefault(); void run('正在保存发音评测配置…', async () => { await api.configureAzure(key, region); setKey(''); setHealth(await api.health()); setEngine('azure'); setNotice('Azure 配置已保存。') }) }}><div className="vt-row"><label>Azure 密钥<input type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} required/></label><label>区域<input value={region} onChange={e => setRegion(e.target.value)} required/></label><button className="sh-secondary" disabled={!!busy}>保存配置</button></div></form><small>{health ? `${health.azure ? 'Azure 已配置' : 'Azure 未配置'} · ${health.ffmpeg ? '音频工具就绪' : '缺少 FFmpeg'} · ${health.demucs ? '人声分离可用' : '人声分离依赖未安装'}` : '正在检测训练环境…'}</small><button className="sh-link" disabled={!!busy} onClick={() => void run('正在检测…', async () => { setHealth(await api.health()); setVoices(await api.voices()); systemVoiceFallback.current = false })}>重新检测</button></details>
  const renderWords = (group: TrainerSentenceGroup) => {
    const first = group.chunks[0]
    return <AnnotatedText key={`${material!.id}:${first.id}`} text={group.text} source={{ type: 'material', materialId: material!.id, sentenceId: first.id }} disabled={!!busy || recording || companionBusy} onStart={stop}>
      {group.chunks.map((chunk, offset) => <span className="vt-sentence-part" key={chunk.id}>{offset > 0 && ' '}{chunk.text.split(/\s+/).map((word, wi) => <span key={wi}>{wi > 0 && ' '}<button className={activeWord?.sentence === group.first + offset && activeWord.word === wi ? 'vt-word active' : 'vt-word'} onClick={() => void lookupWord(word, group.first + offset)}>{word}</button></span>)}</span>)}
    </AnnotatedText>
  }
  return <section className={`vt-page${material ? ' vt-learning' : ''}`}>
    <div className={material ? `vt-study-columns ${companionCollapsed ? 'companion-collapsed' : ''}` : undefined}><div className="vt-training">
    <header className="sh-page-heading"><h1>视频口语训练</h1><button className="sh-link" disabled={companionActive || companionBusy || !!busy || videoLoginBusy} onClick={onLearning}>学习回顾 ↗</button></header>
    {error && <div ref={errorStatus} className="vt-error"><p className="sh-error" role="alert">{error}<button onClick={() => { setError(''); setImportFailed(false) }}>关闭</button></p>{importFailed && <button className="sh-secondary" disabled={!!busy || videoLoginBusy} onClick={() => importMedia()}>重试导入</button>}</div>}{notice && <p className="vt-notice" role="status">{notice}</p>}
    {busy && <div ref={taskStatus} className="vt-notice vt-task-status" aria-label="视频处理状态">{trackTask && networkSettings.showProgress ? <TrainerTaskProgress progress={taskProgress} settings={networkSettings} fallback={busy}/> : <span role="status">{busy}</span>}<button className="sh-link" onClick={() => { generation.current++; void api.cancel().catch(e => setError(message(e))) }}>取消处理</button></div>}
    <TrainerNetworkSettings api={api} busy={!!busy || videoLoginBusy} onSettings={setNetworkSettings} visible={importFailed}/>
    {!material ? <>
      <section className="vt-import">
        <form onSubmit={e => { e.preventDefault(); importMedia() }}>
          <fieldset disabled={!!busy || videoLoginBusy}>
            <label>视频链接<input required type="text" inputMode="url" aria-label="视频链接" value={url} maxLength={4000}
              onChange={e => { setUrl(e.target.value); setNotice('') }} placeholder="粘贴 YouTube、哔哩哔哩或其他视频链接"/></label>
            {savedVideo && <button type="button" className="sh-link vt-existing" onClick={() => open(savedVideo)}>继续已保存的练习 · {savedVideo.title}（第 {trainerSentenceNumber(savedVideo.sentences, savedVideo.progress.index)} 句）</button>}
            <div className="vt-row vt-clip">
              <label>从<input inputMode="numeric" value={from} onChange={e => setFrom(e.target.value)} onBlur={() => setFrom(formatTimeInput(from))} placeholder="0:00" aria-label="截取开始时间" aria-describedby="vt-time-help"/></label>
              <label>到<input inputMode="numeric" value={to} onChange={e => setTo(e.target.value)} onBlur={() => setTo(formatTimeInput(to))} placeholder="结束时间" aria-label="截取结束时间" aria-describedby="vt-time-help"/></label>
              <button type="button" className="sh-secondary" onClick={() => { setFrom(clockTime(linkStart)); setTo(clockTime(linkStart + 60)) }}>{linkStart ? '从 ' + clockTime(linkStart) + ' 练 1 分钟' : '前 1 分钟'}</button>
              {(from || to) && <button type="button" className="sh-link" onClick={() => { setFrom(''); setTo('') }}>清空时间</button>}
            </div>
            <small id="vt-time-help">留空导入全部 · 输入 223 表示 2 分 23 秒 · 只填结束时间从头截取</small>
            <label className="vt-check"><input type="checkbox" checked={vocals} onChange={e => setVocals(e.target.checked)}/>去除背景音乐，突出人声</label>
            <div className="vt-row">
              <button className="sh-primary">提取原声，开始练习 →</button>
              <button type="button" className="sh-secondary" onClick={() => importMedia(true)}>导入本地视频或音频</button>
            </div>
          </fieldset>
        </form>
        {loginPanel}
      </section>
      <details className="vt-panel"><summary>也可以导入英文文本、PDF 或 Word</summary><label>材料标题<input value={title} onChange={e => setTitle(e.target.value)} maxLength={1000}/></label><textarea aria-label="训练文本" value={input} onChange={e => setInput(e.target.value)} maxLength={500000} placeholder="粘贴英文段落，每句一行或用句号分隔。"/><div className="vt-row"><button className="sh-primary" disabled={!!busy || !input.trim()} onClick={() => void run('正在保存材料…', async () => { const m = await api.importText(input, title); await refresh(); if (mounted.current) open(m) })}>拆成句子开始练</button><button className="sh-secondary" disabled={!!busy} onClick={() => void run('正在读取文档…', async () => { const m = await api.importDocument(); if (m) { await refresh(); if (mounted.current) open(m) } })}>导入 PDF / DOCX</button></div><small>文字材料使用标准合成发音；扫描 PDF 暂不支持 OCR。</small></details>
      <section className="vt-library"><div className="vt-row"><h2>接着上次练</h2>{library.length > 3 && <input aria-label="搜索材料" type="search" placeholder="搜索材料标题" value={query} onChange={e => setQuery(e.target.value)}/>}</div>
        {library.length > 0 && !shown.length && <p>没有匹配的材料。</p>}{!library.length && <p className="sh-muted">导入的材料和练习进度会保存在这里。</p>}{shown.map(m => <article key={m.id}><button className="vt-material" disabled={!!busy || videoLoginBusy} onClick={() => open(m)}><small>{m.kind === 'video' ? '视频原声' : m.kind === 'document' ? '文档' : '文本'} · {trainerSentenceGroups(m.sentences).length} 句</small><strong>{m.title}</strong><span>第 {trainerSentenceNumber(m.sentences, m.progress.index)} 句 · {modes[m.progress.mode]} · {new Date(m.updatedAt).toLocaleDateString('zh-CN')}</span></button><button className="sh-link" disabled={!!busy} onClick={() => { if (window.confirm('删除这份材料和训练记录？已收藏的卡片会保留。')) void run('正在删除…', async () => { await api.remove(m.id); setQuery(''); await refresh() }) }}>删除</button></article>)}</section>
    </> : <>
      <div className="vt-material-heading"><button className="sh-link" disabled={!!busy || companionBusy} onClick={() => void leave()}>← 返回材料与导入</button><h2 className="vt-title">{material.title}</h2></div>
      <div className="vt-modes" role="group" aria-label="训练方式">{Object.entries(modes).map(([key, label]) => <button key={key} disabled={!!busy || recording || companionBusy} aria-pressed={mode === key} onClick={() => change({ mode: key as TrainerMode })}>{label}</button>)}</div>
      <div className="vt-study-exercise"><section className="vt-panel vt-workout"><div className="vt-toolbar"><button className="sh-primary" disabled={!!busy || recording || companionBusy} onClick={() => void play()}>{playing ? '暂停' : material.audio ? '播放原声' : '播放标准发音'}</button><label>语速<select aria-label="播放语速" value={material.progress.rate} disabled={recording} onChange={e => change({ rate: Number(e.target.value) })}>{[0.5, 0.65, 0.8, 1, 1.2, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}</select></label><button className="sh-secondary" aria-pressed={material.progress.loop} onClick={() => change({ loop: !material.progress.loop })}>循环{material.progress.loop ? '：开' : '：关'}</button></div>
        <div className="vt-progress"><i style={{ width: `${(sentencePosition + 1) / sentenceGroups.length * 100}%` }}/></div>
        <div className="vt-workout-body">
        {mode === 'blind' && !comparison ? <div className="vt-blind"><span>先听听，声音里藏着哪些词？</span><p>原文暂时收起。可以重复播放、放慢速度，也可以打开循环。</p></div> : mode === 'flow' ? <div className="vt-flow" onMouseUp={lookupSentenceSelection}>{sentenceGroups.map((group, i) => <p data-trainer-sentence={group.first} className={activeWord && activeWord.sentence >= group.first && activeWord.sentence <= group.last ? 'current' : ''} key={group.chunks[0].id}><button className="vt-line-number" onClick={() => change({ index: group.first, mode: 'listen' })}>{i + 1}</button>{renderWords(group)}</p>)}</div> : <div className="vt-sentence" onMouseUp={lookupSentenceSelection}>{sentenceGroup && renderWords(sentenceGroup)}</div>}
        {mode === 'blind' && <><textarea autoFocus aria-label="听写答案" value={typed} maxLength={10000} disabled={!!busy} onChange={e => { setTyped(e.target.value); setComparison(undefined) }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (comparison) next(1); else void check() } }} placeholder="打出听到的内容，不打空格也可以。Enter 对比，再 Enter 下一句。"/><button className="sh-primary" disabled={!!busy || !typed.trim()} onClick={() => void check()}>对比答案</button></>}
        {mode === 'shadow' && <div className="vt-record"><div className="vt-row"><label>评测方式<select value={engine} disabled={recording || !!busy} onChange={e => setEngine(e.target.value as 'azure' | 'whisper')}><option value="whisper">本地文字匹配</option><option value="azure">Azure 音素评测{!health?.azure ? '（需配置）' : ''}</option></select></label><button className="sh-primary" disabled={!!busy} onClick={() => void record()}>{recording ? '■ 停止录音并评测' : '● 开始录音跟读'}</button></div><small>{recording ? '正在录音，最长两分钟。' : engine === 'whisper' ? '基础模式识别你说的词，不代表发音准确度。首次使用会下载本地模型。' : '录音会发送至 Azure，获得音素、准确度、流利度、完整度和韵律反馈。'}</small>{recordUrl && <label>听听自己的录音<audio ref={recordedPlayback} onPlay={event => {
        const player = event.currentTarget
        if (recordedPlayAllowed.current) { recordedPlayAllowed.current = false; return }
        player.pause(); stop(false)
        void (window.speaksub.companion?.pause() ?? Promise.resolve()).then(async () => { if (!mounted.current || player !== recordedPlayback.current) return; recordedPlayAllowed.current = true; await player.play() }).catch(e => { recordedPlayAllowed.current = false; setError(message(e)) })
      }} controls src={recordUrl}/></label>}</div>}
        {comparison && <div className="vt-feedback"><strong>{comparison.score}% {mode === 'blind' ? '听写匹配' : '文字匹配（非发音评分）'}</strong><div>{comparison.words.map((w, i) => <span key={i} className={`vt-diff ${w.kind}`} title={{ correct: '正确', wrong: `听写：${w.actual}`, missing: '漏词', extra: '多写' }[w.kind]}>{w.kind === 'extra' ? `+${w.actual}` : w.kind === 'wrong' ? `${w.actual} → ${w.expected}` : w.expected}</span>)}</div><small>绿色：正确 · 红色：错词 · 虚线：漏词 · 灰色：多写</small></div>}
        {assessment && <div className="vt-feedback"><p>识别到：{assessment.recognized}</p><div className="vt-scores">{Object.entries(assessment.scores ?? {}).map(([key, value]) => <div key={key}><small>{{ pronunciation: '发音综合', accuracy: '准确度', fluency: '流利度', completeness: '完整度', prosody: '韵律' }[key] ?? key}</small><strong>{value ?? '—'}</strong></div>)}</div><div className="vt-phonemes">{assessment.words?.map((word, i) => <details key={i} className={(word.accuracy ?? 0) < 60 ? 'weak' : ''}><summary>{word.word} · {word.accuracy ?? '—'} {word.error !== 'None' ? word.error : ''}</summary>{word.phonemes.map((p, j) => <span key={j}>{p.p} {p.score}</span>)}</details>)}</div></div>}
        {sentenceGroup && sentenceGroup.chunks.length > 1 && <small>本句较长，播放时分 {sentenceGroup.chunks.length} 段；训练和收藏保持完整句。</small>}
        {sentenceGroup?.chunks.some(chunk => chunk.needsReview || chunk.timing === 'estimated') && <small>本段时间为估算或自动切分，建议回听核对。</small>}
      {lookup && <DictionaryPopover key={`${lookup.sentenceId}-${lookup.word}`} query={lookup.word} sentence={lookup.context} favoriteTerm={lookup.word} onFavorite={term => favorite(term, lookup.sentenceId)} onClose={() => setLookup(undefined)} className="vt-panel vt-lookup"/>}
      <details className="vt-panel vt-exercise-settings"><summary>练习设置</summary><details className="vt-panel"><summary>标准发音设置</summary><div className="vt-row"><label>口音<select value={material.progress.accent} onChange={e => change({ accent: e.target.value as 'en-US' | 'en-GB', voice: e.target.value === 'en-US' ? 'en-US-AvaNeural' : 'en-GB-SoniaNeural' })}><option value="en-US">美音</option><option value="en-GB">英音</option></select></label><label>嗓音<select value={material.progress.voice} onChange={e => change({ voice: e.target.value })}>{(voices[material.progress.accent] ?? [{ id: material.progress.voice, label: material.progress.voice }]).map(v => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label></div></details>{advancedSettings}</details>
      </div>
      {(mode !== 'blind' || comparison) && <div className="vt-exercise-tools"><button className="sh-link" disabled={!!busy || recording || companionBusy} onClick={() => void favorite()}>＋ 收藏当前句</button></div>}
      <footer className="vt-sentence-nav"><button className="sh-secondary" disabled={!!busy || recording || companionBusy || sentencePosition <= 0} onClick={() => next(-1)}>← 上一句</button><label>第<select aria-label="跳到句子" value={sentenceGroup?.first ?? 0} disabled={!!busy || recording || companionBusy} onChange={e => change({ index: Number(e.target.value) })}>{sentenceGroups.map((group, i) => <option key={group.chunks[0].id} value={group.first}>{i + 1}</option>)}</select> / {sentenceGroups.length} 句</label><button className="sh-secondary" disabled={!!busy || recording || companionBusy || sentencePosition >= sentenceGroups.length - 1} onClick={() => next(1)}>下一句 →</button></footer>
      </section></div>
    </>}
    {!material && advancedSettings}
    </div>{material && <TrainerCompanionPanel material={material} blocked={!!busy} onBusy={setCompanionBusy} onCollapsed={setCompanionCollapsed}/>}</div>
  </section>
}
