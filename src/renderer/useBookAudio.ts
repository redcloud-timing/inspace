import { useEffect, useRef, useState } from 'react'
import { bookUnit, sentenceText, speechChunks, type Book, type BookChapter, type BookProgress } from '../shared/books'
import { userFacingError } from '../shared/user-facing-error'

type Status = 'idle' | 'loading' | 'playing' | 'paused'
export function useBookAudio(onError: (message: string) => void) {
  const [status, setStatus] = useState<Status>('idle')
  const [active, setActive] = useState(-1)
  const player = useRef<HTMLAudioElement | undefined>(undefined)
  const generation = useRef(0)
  const frame = useRef(0)
  const stop = () => {
    generation.current++
    cancelAnimationFrame(frame.current)
    const audio = player.current
    if (audio) {
      audio.onended = audio.onerror = null
      audio.pause()
      URL.revokeObjectURL(audio.src)
      player.current = undefined
    }
    setStatus('idle')
    setActive(-1)
  }
  useEffect(() => stop, [])
  const play = (text: string, prefs: BookProgress, ended: () => void) => {
    stop()
    onError('')
    const token = generation.current
    const chunks = speechChunks(text)
    const synth = (value: string) => window.speaksub.trainer.tts(value, prefs.voice.slice(0, 5), prefs.voice)
    const fail = (e: unknown) => {
      if (token !== generation.current) return
      stop()
      onError(userFacingError(e, '在线朗读失败，请检查网络后重试。'))
    }
    const run = async (i: number) => {
      setStatus('loading')
      const result = await synth(chunks[i])
      if (token !== generation.current) return
      const bytes = Uint8Array.from(atob(result.audio_b64), c => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime }))
      const audio = new Audio(url)
      player.current = audio
      audio.playbackRate = prefs.rate
      audio.preservesPitch = true
      audio.onerror = () => fail(new Error('朗读音频无法播放。'))
      audio.onended = () => {
        if (token !== generation.current) return
        cancelAnimationFrame(frame.current)
        URL.revokeObjectURL(url)
        player.current = undefined
        setActive(-1)
        if (i + 1 < chunks.length) void run(i + 1).catch(fail)
        else { setStatus('idle'); ended() }
      }
      await audio.play()
      if (token !== generation.current || player.current !== audio) return
      setStatus('playing')
      // Never infer a cut point from a word mark. Only highlight reliable matches.
      const words = text.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g)
      if (chunks.length === 1 && words?.length === result.marks.length &&
        words.every((w, n) => w.toLowerCase() === result.marks[n].w.toLowerCase())) {
        let n = 0
        const tick = () => {
          if (token !== generation.current || player.current !== audio) return
          while (n < words.length - 1 && audio.currentTime >= result.marks[n + 1].t) n++
          setActive(audio.currentTime >= result.marks[n].t ? n : -1)
          frame.current = requestAnimationFrame(tick)
        }
        tick()
      }
    }
    void run(0).catch(fail)
  }
  const toggle = () => {
    const audio = player.current
    if (!audio || status === 'loading') return stop()
    if (status === 'playing') { audio.pause(); setStatus('paused') }
    else {
      setStatus('playing')
      void audio.play().catch(() => { if (audio === player.current) { stop(); onError('无法继续播放，请重试。') } })
    }
  }
  return { play, stop, toggle, status, active }
}

type ReadingPage = { book: Book; data: BookChapter; progress: BookProgress; index: number }

// Share TtsCache's disk hits and in-flight requests with playback. Only queue
// one speculative request at a time. Foreground play never waits on this worker.
export function useBookPrefetch(page?: ReadingPage) {
  const pending = useRef(Promise.resolve())
  const prepared = useRef(new Set<string>())
  useEffect(() => {
    if (!page?.progress.prefetch) { prepared.current.clear(); return }
    const { book, progress, data, index } = page
    const { voice } = progress
    const end = Math.max(index, Math.min(progress.unitEnd ?? index, data.sentences.length - 1))
    let cancelled = false
    const warm = async () => {
      const keep = new Set<string>()
      const warmText = async (text: string) => {
        for (const chunk of speechChunks(text)) {
          const key = voice + ':' + chunk
          keep.add(key)
          if (prepared.current.has(key)) continue
          await window.speaksub.trainer.tts(chunk, voice.slice(0, 5), voice)
          if (cancelled) return
          prepared.current.add(key)
        }
      }
      await warmText(bookUnit(data, index, end).text)
      if (cancelled) return
      let remaining = 3
      for (const s of data.sentences.slice(end + 1)) {
        if (!remaining) break
        remaining--
        await warmText(sentenceText(data, s))
        if (cancelled) return
      }
      for (let c = progress.chapter + 1; remaining && c < book.chapters.length; c++) {
        const part = await window.speaksub.books.chapter(book.id, c)
        if (cancelled) return
        for (const s of part.sentences) {
          if (!remaining) break
          remaining--
          await warmText(sentenceText(part, s))
          if (cancelled) return
        }
      }
      prepared.current = keep
    }
    const timer = setTimeout(() => {
      pending.current = pending.current.then(() => cancelled ? undefined : warm()).catch(() => undefined)
    }, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [page])
}
