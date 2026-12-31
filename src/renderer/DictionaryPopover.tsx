import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { DICTIONARY_RELEASES_URL, type DictionaryEntry, type DictionaryLookupResponse } from '../shared/dictionary'
import { userFacingError } from '../shared/user-facing-error'
import './dictionary.css'

const WORD_RE = /([A-Za-z][A-Za-z'’-]*)/g

const LAYER_LABEL: Record<string, string> = {
  core: '单词', gloss: '词条', phrase: '短语', collocation: '搭配', proper: '专名'
}

/** Read the current text selection, but only when it lies inside `container`. */
export function readSelectedText(container: HTMLElement | null): string {
  if (!container) return ''
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
  if (!element || !container.contains(element)) return ''
  return selection.toString().replace(/\s+/g, ' ').trim()
}

export interface DictionarySelection {
  text: string
  /** The smallest repeated source unit (message paragraph / subtitle line / trainer sentence) fully containing the selection. */
  unit: HTMLElement
}

/** Word buttons whose label is part of the source text; every other control label is UI chrome. */
const SOURCE_WORD_BUTTONS = '.dict-inline-word, .subtitle-word, .vt-word, .annotation-word'

/**
 * Read a non-empty selection clipped to exactly one source unit. Clipping to the source unit keeps
 * the saved context sentence aligned with the phrase and drops speaker names, line numbers and
 * action buttons that happen to sit inside the selected paragraph.
 */
export function readSelectedSelection(container: HTMLElement | null, unitSelector: string): DictionarySelection | undefined {
  if (!container) return undefined
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined
  const range = selection.getRangeAt(0)
  const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as HTMLElement : range.startContainer.parentElement
  const endElement = range.endContainer.nodeType === Node.ELEMENT_NODE
    ? range.endContainer as HTMLElement : range.endContainer.parentElement
  if (!startElement || !endElement || !container.contains(startElement) || !container.contains(endElement)) return undefined
  const unit = startElement.closest<HTMLElement>(unitSelector)
  if (!unit || !container.contains(unit) || endElement.closest(unitSelector) !== unit) return undefined
  const fragment = range.cloneContents()
  fragment.querySelectorAll('button').forEach(button => {
    if (!button.matches(SOURCE_WORD_BUTTONS)) button.remove()
  })
  fragment.querySelectorAll('b').forEach(label => label.remove())
  const text = (fragment.textContent ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return { text, unit }
}

function ClickableEnglish({ text, onWord }: { text: string; onWord: (word: string) => void }) {
  const parts = useMemo(() => text.split(WORD_RE), [text])
  return <>{parts.map((part, i) => i % 2 === 1
    ? <button type="button" key={i} className="dict-inline-word" onClick={() => onWord(part)}>{part}</button>
    : <span key={i}>{part}</span>)}</>
}

export interface DictionaryPopoverProps {
  query: string
  sentence?: string
  className?: string
  style?: CSSProperties
  /** Called with the original term that opened the popover, so saved cards keep the clicked word. */
  onFavorite?: (term: string) => Promise<void>
  favoriteTerm?: string
  onClose?: () => void
}

export function DictionaryPopover({ query, sentence, className = '', style, onFavorite, favoriteTerm, onClose }: DictionaryPopoverProps) {
  const [history, setHistory] = useState<string[]>([query])
  const [response, setResponse] = useState<DictionaryLookupResponse>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [entryIndex, setEntryIndex] = useState(0)
  // English definitions/examples are the default. Chinese is revealed per lookup on demand.
  const [showChinese, setShowChinese] = useState(false)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [playing, setPlaying] = useState<string>()
  const [audioMessage, setAudioMessage] = useState('')
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [favoriteSaved, setFavoriteSaved] = useState(false)
  const [favoriteError, setFavoriteError] = useState('')
  const requestSequence = useRef(0)
  const audioSequence = useRef(0)
  const audioRef = useRef<HTMLAudioElement | undefined>(undefined)
  const audioUrlRef = useRef<string | undefined>(undefined)
  const currentQuery = history[history.length - 1]

  useEffect(() => {
    setHistory([query])
    setShowChinese(false)
  }, [query, sentence])

  // Following a definition or example loads another headword; saving applies to the
  // new headword's lookup session, so clear any previous "saved" state.
  useEffect(() => {
    setFavoriteSaved(false)
    setFavoriteError('')
  }, [currentQuery])

  // Keyboard focus can stay on the word button that opened the popover, so Escape is
  // handled at the window level as well as inside an already-focused popover.
  useEffect(() => {
    if (!onClose) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  useEffect(() => {
    const sequence = ++requestSequence.current
    setLoading(true)
    setError('')
    setResponse(undefined)
    setEntryIndex(0)
    setAudioMessage('')
    const dictionary = window.speaksub?.dictionary
    if (!dictionary) {
      setError('本地词典服务不可用，请重启应用后重试。')
      setLoading(false)
      return
    }
    dictionary.lookup(currentQuery, sentence).then(result => {
      if (requestSequence.current !== sequence) return
      setResponse(result)
      setLoading(false)
    }).catch((err: unknown) => {
      if (requestSequence.current !== sequence) return
      setError(userFacingError(err, '查询词典失败，请稍后重试。'))
      setLoading(false)
    })
  }, [currentQuery, sentence])

  const stopAudio = useCallback(() => {
    audioSequence.current++
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = undefined }
    if (audioUrlRef.current) { URL.revokeObjectURL(audioUrlRef.current); audioUrlRef.current = undefined }
    setPlaying(undefined)
  }, [])

  useEffect(() => stopAudio, [stopAudio])

  const lookup = useCallback((text: string) => {
    const term = text.trim()
    if (!term) return
    setFavoriteError('')
    setShowChinese(false)
    setHistory(entries => [...entries, term])
  }, [])

  const goBack = () => {
    setFavoriteError('')
    setShowChinese(false)
    setHistory(entries => entries.length > 1 ? entries.slice(0, -1) : entries)
  }

  const playAudio = async (key: string | undefined, slot: string) => {
    if (!key) { setAudioMessage('这个词条没有可用的离线发音。'); return }
    setAudioMessage('')
    stopAudio()
    const sequence = audioSequence.current
    setPlaying(slot)
    try {
      const dictionary = window.speaksub?.dictionary
      if (!dictionary) throw new Error('本地词典服务不可用。')
      const result = await dictionary.audio({ audioKey: key })
      if (sequence !== audioSequence.current) return
      if (!result.found || !result.dataBase64) {
        setAudioMessage(result.message ?? '发音资源尚未安装，不影响查词。')
        setPlaying(undefined)
        return
      }
      const binary = atob(result.dataBase64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mime ?? 'audio/mpeg' }))
      audioUrlRef.current = url
      const audio = new Audio(url)
      audioRef.current = audio
      audio.onended = () => stopAudio()
      audio.onerror = () => { stopAudio(); setAudioMessage('发音播放失败，不影响查词。') }
      await audio.play()
    } catch (err) {
      if (sequence !== audioSequence.current) return
      stopAudio()
      setAudioMessage(userFacingError(err, '发音播放失败，不影响查词。'))
    }
  }

  const saveFavorite = async () => {
    if (!onFavorite) return
    setFavoriteBusy(true)
    setFavoriteError('')
    try {
      await onFavorite(favoriteTerm ?? currentQuery)
      setFavoriteSaved(true)
    } catch (err) {
      setFavoriteError(userFacingError(err, '收藏失败，请先开始练习并确认来源句子。'))
    } finally {
      setFavoriteBusy(false)
    }
  }

  const openDownloadPage = async () => {
    const dictionary = window.speaksub?.dictionary
    if (!dictionary?.openDownloadPage) {
      setError(`无法打开下载页面，请手动访问 ${DICTIONARY_RELEASES_URL} 下载词库。`)
      return
    }
    setDownloadBusy(true)
    setError('')
    try { await dictionary.openDownloadPage() }
    catch (err) { setError(userFacingError(err, '打开下载页面失败，请稍后重试。')) }
    finally { setDownloadBusy(false) }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && onClose) { event.stopPropagation(); onClose() }
  }

  const entry: DictionaryEntry | undefined = response?.entries[entryIndex]
  const entryIpaUk = entry?.ipaUk ?? entry?.senses.find(s => s.ipaUk)?.ipaUk
  const entryIpaUs = entry?.ipaUs ?? entry?.senses.find(s => s.ipaUs)?.ipaUs
  const visibleSenses = entry?.senses.filter(s => showChinese ? Boolean(s.zh || s.zhHant || s.english) : Boolean(s.english)) ?? []
  const hasChineseDefinition = Boolean(entry?.senses.some(s => s.zh || s.zhHant) || entry?.properNames.some(n => n.zh || n.zhHant || n.note || n.noteHant))
  const collocations = entry?.collocations.slice(0, 16) ?? []
  const relatedCollocations = entry?.relatedCollocations.slice(0, 16) ?? []
  const wordFamily = entry?.wordFamily.slice(0, 12) ?? []
  const hasMoreSections = Boolean(entry && (
    entry.synonyms.length > 0 || collocations.length > 0 || relatedCollocations.length > 0 ||
    (showChinese && entry.usageNotes.length > 0) || wordFamily.length > 0 ||
    Object.keys(entry.inflections).length > 0 || entry.spellingVariants.length > 0
  ))
  const headword = response?.found ? entry?.word ?? currentQuery : currentQuery

  return <div
    className={`dictionary-popover ${className}`}
    style={style}
    data-dictionary-interactive
    data-subtitle-interactive
    role="dialog"
    aria-label="本地词典"
    onKeyDown={onKeyDown}
    onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
  >
    <div className="dict-head">
      <div className="dict-nav">
        {history.length > 1 && <button type="button" className="dict-back" onClick={goBack} title="返回上一个词条">← 返回</button>}
        <strong className="dict-headword" title={headword}>{headword}</strong>
      </div>
      <div className="dict-tools">
        <button
          type="button"
          className={`dict-zh-toggle ${showChinese ? 'active' : ''}`}
          aria-pressed={showChinese}
          title="按需显示或隐藏中文释义与例句翻译"
          onClick={() => setShowChinese(value => !value)}
        >{showChinese ? '隐藏中文' : '显示中文'}</button>
        {onClose && <button type="button" className="dict-close" onClick={onClose} aria-label="关闭词典">×</button>}
      </div>
    </div>

    <div className="dict-body">
      {loading && <p className="dict-loading">正在查询本地词典…</p>}
      {error && <p className="dict-error" role="alert">{error}</p>}
      {!loading && !error && response && !response.found && (response.missingTextDictionary
        ? <div className="dict-not-found dict-missing">
          <p className="dict-not-found-title">尚未安装文字词库</p>
          <p className="dict-hint">{response.message}</p>
          <div className="dict-missing-actions">
            <button type="button" className="dict-download-btn" disabled={downloadBusy} onClick={() => void openDownloadPage()}>{downloadBusy ? '正在打开…' : '打开下载页面'}</button>
          </div>
          <p className="dict-hint dict-missing-tip">下载 SQLite 或 ZIP 文件后，在「设置 → 本地词典」点击「导入文字词库…」。音频资源可选，不影响查词。</p>
          <p className="dict-missing-url">{DICTIONARY_RELEASES_URL}</p>
        </div>
        : <div className="dict-not-found">
          <p className="dict-not-found-title">没有找到 “{response.query || currentQuery}”</p>
          <p className="dict-hint">{response.message || '请检查拼写，或尝试更短的词形、原形或短语。'}</p>
          {response.suggestions.length > 0 && <div className="dict-suggestions">
            <span>你可能想查：</span>
            {response.suggestions.map(item => <button type="button" key={item} className="dict-chip" onClick={() => lookup(item)}>{item}</button>)}
          </div>}
        </div>)}

      {!loading && !error && response?.found && entry && <>
        {response.entries.length > 1 && <div className="dict-tabs" role="tablist" aria-label="匹配词条">
          {response.entries.map((item, index) => <button
            type="button" role="tab" key={`${item.id}-${index}`}
            aria-selected={index === entryIndex}
            className={index === entryIndex ? 'active' : ''}
            onClick={() => { setEntryIndex(index); setAudioMessage('') }}
          >{item.word}<small>{LAYER_LABEL[item.layer] ?? item.layer}{item.matchType === 'inflection' ? ' · 词形' : item.matchType === 'alias' ? ' · 别名' : ''}</small></button>)}
        </div>}

        <div className="dict-entry" role="tabpanel">
          <div className="dict-title-row">
            <div>
              <h3 className="dict-entry-word">{entry.word}</h3>
              {entry.phonetic && <span className="dict-phonetic">/{entry.phonetic.replace(/^\/|\/$/g, '')}/</span>}
              {entry.level && <span className="dict-level" title="词库难度等级">{entry.level}</span>}
              {entry.matchType === 'alias' && entry.matchedForm && <span className="dict-badge">别名 {entry.matchedForm}</span>}
            </div>
            {onFavorite && <button type="button" className="dict-favorite" disabled={favoriteBusy || favoriteSaved} onClick={() => void saveFavorite()}>
              {favoriteSaved ? '✓ 已收藏' : favoriteBusy ? '收藏中…' : '＋ 收藏到生词本'}
            </button>}
          </div>
          {favoriteError && <p className="dict-error" role="alert">{favoriteError}</p>}

          {(entry.lemma && entry.lemma !== entry.word) || (entry.matchType === 'inflection' && entry.matchedForm)
            ? <div className="dict-lemma">
              {entry.matchedForm && entry.matchedForm !== entry.word && <span>“{entry.matchedForm}” 的词形变化 → </span>}
              原形：<button type="button" className="dict-inline-word" onClick={() => lookup(entry.lemma ?? entry.word)}>{entry.lemma ?? entry.word}</button>
              {entry.inflectionTypes.length > 0 && <span className="dict-inflection-tag">{entry.inflectionTypes.join(' / ')}</span>}
            </div>
            : null}

          <div className="dict-pron">
            <div className="dict-pron-item">
              <span className="dict-accent">英</span>
              {entryIpaUk && <span className="dict-ipa">/{entryIpaUk.replace(/^\/|\/$/g, '')}/</span>}
              <button type="button" className="dict-audio-btn" aria-label="播放英式发音" title="播放英式发音" onClick={() => void playAudio(entry.audio?.uk, `uk-${entry.id}`)}>{playing === `uk-${entry.id}` ? '…' : '🔊'}</button>
            </div>
            <div className="dict-pron-item">
              <span className="dict-accent">美</span>
              {entryIpaUs && <span className="dict-ipa">/{entryIpaUs.replace(/^\/|\/$/g, '')}/</span>}
              <button type="button" className="dict-audio-btn" aria-label="播放美式发音" title="播放美式发音" onClick={() => void playAudio(entry.audio?.us, `us-${entry.id}`)}>{playing === `us-${entry.id}` ? '…' : '🔊'}</button>
            </div>
          </div>
          {audioMessage && <p className="dict-audio-message">{audioMessage}</p>}

          {(entry.examTags.length > 0 || entry.listTags.length > 0) && <div className="dict-tags">
            {entry.level && <span className="dict-tag">难度 {entry.level}</span>}
            {entry.examTags.slice(0, 6).map(tag => <span className="dict-tag" key={`exam-${tag}`}>{tag}</span>)}
            {entry.listTags.slice(0, 6).map(tag => <span className="dict-tag" key={`list-${tag}`}>{tag}</span>)}
          </div>}

          {visibleSenses.length > 0 ? <ol className="dict-senses">
            {visibleSenses.map(sense => <li key={sense.id} className="dict-sense">
              <div className="dict-sense-head">
                {sense.pos && <span className="dict-pos">{sense.pos}</span>}
                {sense.index > 1 && <span className="dict-sense-index">{sense.index}.</span>}
                {sense.grammarTag && <span className="dict-grammar">{sense.grammarTag}</span>}
                {sense.register.map(reg => <span className="dict-register" key={reg}>{reg}</span>)}
              </div>
              {sense.english && <p className="dict-def-en"><ClickableEnglish text={sense.english} onWord={lookup} /></p>}
              {showChinese && (sense.zh || sense.zhHant) && <p className="dict-def-zh">{sense.zh || sense.zhHant}</p>}
              {sense.examples.length > 0 && <ul className="dict-examples">
                {sense.examples.slice(0, 5).map((example, index) => <li key={index}>
                  <p className="dict-example-en"><ClickableEnglish text={example.en} onWord={lookup} /></p>
                  {showChinese && (example.zh || example.zhHant) && <p className="dict-example-zh">{example.zh || example.zhHant}</p>}
                  {example.audioKey && <button type="button" className="dict-mini-audio" title="播放例句发音" aria-label="播放例句发音" onClick={() => void playAudio(example.audioKey, `ex-${sense.id}-${index}`)}>{playing === `ex-${sense.id}-${index}` ? '…' : '🔊 例句'}</button>}
                </li>)}
              </ul>}
              {sense.patterns.length > 0 && <div className="dict-patterns"><span>句型：</span>{sense.patterns.slice(0, 8).map(pattern => <button type="button" className="dict-chip" key={pattern} onClick={() => lookup(pattern)}>{pattern}</button>)}</div>}
              {sense.relations.length > 0 && <div className="dict-relations">
                {sense.relations.slice(0, 10).map((relation, index) => <button type="button" className="dict-chip" key={`${relation.type}-${relation.word}-${index}`} onClick={() => lookup(relation.word)}>
                  {relation.type === 'synonym' ? '近义' : relation.type === 'antonym' ? '反义' : relation.type}：{relation.word}
                </button>)}
              </div>}
            </li>)}
          </ol> : <div className="dict-zh-only">
            <p className="dict-hint">{!showChinese && hasChineseDefinition ? '该词条暂无英文释义，中文释义可按需显示。' : '该词条暂无释义。'}</p>
            {!showChinese && hasChineseDefinition && <button type="button" className="dict-zh-reveal" onClick={() => setShowChinese(true)}>显示中文释义</button>}
          </div>}

          {entry.properNames.length > 0 && <section className="dict-section">
            <h4>专名</h4>
            {entry.properNames.slice(0, 6).map(item => <p className="dict-proper" key={item.index}>
              {item.type && <span className="dict-tag">{item.type}</span>}
              {showChinese && (item.zh || item.zhHant) && <span> {item.zh || item.zhHant}</span>}
              {showChinese && (item.note || item.noteHant) && <span className="dict-hint"> {item.note || item.noteHant}</span>}
            </p>)}
          </section>}

          {hasMoreSections && <details className="dict-more">
            <summary>更多：近义词、搭配与词形</summary>
            {entry.synonyms.length > 0 && <section className="dict-section">
              <h4>近义词辨析</h4>
              {entry.synonyms.map(group => <div className="dict-synonym-group" key={group.id}>
                <div className="dict-synonym-head">{group.pos && <span className="dict-pos">{group.pos}</span>}{showChinese && group.coreDiffZh && <span className="dict-synonym-diff">{group.coreDiffZh}</span>}</div>
                {group.items.slice(0, 12).map((item, index) => <div className="dict-synonym-item" key={`${item.word}-${index}`}>
                  <button type="button" className="dict-chip" onClick={() => lookup(item.word)}>{item.word}</button>
                  {item.register && <span className="dict-register">{item.register}</span>}
                  {showChinese && item.nuanceZh && <p>{item.nuanceZh}</p>}
                  {item.exampleEn && <p className="dict-example-en"><ClickableEnglish text={item.exampleEn} onWord={lookup} /></p>}
                  {showChinese && item.exampleZh && <p className="dict-example-zh">{item.exampleZh}</p>}
                </div>)}
              </div>)}
            </section>}

            {collocations.length > 0 && <section className="dict-section">
              <h4>常用搭配</h4>
              <div className="dict-chips">
                {collocations.map(item => <span className="dict-collocation" key={item.id}>
                  <button type="button" className="dict-chip" onClick={() => lookup(item.text)}>{item.text}</button>
                  {showChinese && (item.zh || item.zhHant) && <span className="dict-collocation-zh">{item.zh || item.zhHant}</span>}
                </span>)}
              </div>
            </section>}

            {relatedCollocations.length > 0 && <section className="dict-section">
              <h4>相关短语与搭配</h4>
              <div className="dict-chips">
                {relatedCollocations.map(item => <span className="dict-collocation" key={item.id}>
                  <button type="button" className="dict-chip" onClick={() => lookup(item.text)}>{item.text}</button>
                  {showChinese && (item.zh || item.zhHant) && <span className="dict-collocation-zh">{item.zh || item.zhHant}</span>}
                </span>)}
              </div>
            </section>}

            {showChinese && entry.usageNotes.length > 0 && <section className="dict-section">
              <h4>用法提示</h4>
              {entry.usageNotes.map((note, index) => <p className="dict-usage-note" key={index}>{note.zh || note.zhHant}</p>)}
            </section>}

            {(wordFamily.length > 0 || Object.keys(entry.inflections).length > 0 || entry.spellingVariants.length > 0) && <section className="dict-section">
              <h4>词族与词形</h4>
              <div className="dict-chips">
                {wordFamily.map(word => <button type="button" className="dict-chip" key={word} onClick={() => lookup(word)}>{word}</button>)}
                {Object.values(entry.inflections).slice(0, 12).map((word, index) => <button type="button" className="dict-chip" key={`${word}-${index}`} onClick={() => lookup(word)}>{word}</button>)}
                {entry.spellingVariants.slice(0, 6).map(word => <button type="button" className="dict-chip" key={word} onClick={() => lookup(word)}>{word}</button>)}
              </div>
            </section>}
          </details>}
        </div>
      </>}
    </div>

    <div className="dict-footer">
      <span>本地词库：{response?.attribution || 'Open Learner Dict'} · {response?.license || 'CC BY-SA 4.0'}</span>
      {response?.version && <span> · v{response.version}</span>}
      <span> · 点击英文单词可继续查词</span>
    </div>
  </div>
}
