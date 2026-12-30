import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LearningTransfer, type TransferContext } from './learning-transfer'
import { hashFile, readZip, writeZip } from './learning-transfer-zip'
import { SpeakSubStore } from './store'
import { TrainerStore } from './trainer-store'
import { defaultPracticePreferences } from '../shared/practice-options'
import { calendarStamp } from '../shared/learning-calendar'
import { AppSettingsStore } from './app-settings'
import { captureTextAnnotation } from './text-annotation'

let root: string, transfer: LearningTransfer
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'speakhub-transfer-test-')); transfer = new LearningTransfer() })
afterEach(async () => {
  await transfer.cancel()
  if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith('speakhub-transfer-test-')) throw new Error('Unexpected test directory')
  rmSync(root, { recursive: true, force: true })
})
function context(name: string): TransferContext {
  const archiveDirectory = join(root, name, 'archive'), mediaDirectory = join(root, name, 'trainer', 'media')
  mkdirSync(mediaDirectory, { recursive: true })
  return { store: new SpeakSubStore(archiveDirectory), trainer: new TrainerStore(join(archiveDirectory, 'trainer')), archiveDirectory, mediaDirectory, preferences: structuredClone(defaultPracticePreferences), version: 'test' }
}
function seed(ctx: TransferContext) {
  const store = ctx.store, session = store.createSession({ topic: '爵士乐与生活', correctionStrength: 'light', source: 'chatgpt-web', mode: 'text' })
  store.upsertEvent({ id: randomUUID(), sourceMessageId: 'setup', sessionId: session.id, speaker: 'user', text: 'SETUP', status: 'complete', isSetup: true, receivedAt: '2026-10-14T15:50:00.000Z' })
  store.upsertEvent({ id: randomUUID(), sourceMessageId: 'music', sessionId: session.id, speaker: 'user', text: 'I listen to jazz while I work. 我喜欢爵士乐 🎷', status: 'complete', isSetup: false, receivedAt: '2026-10-14T16:01:00.000Z', calendar: calendarStamp('2026-10-14T16:01:00.000Z', 'recorded', 'Asia/Shanghai') })
  store.saveFavorite(session.id, 'jazz'); store.saveSentenceFavorite(session.id, 'music'); store.endSession(session); store.finalizeSession(session.id)
  const word = store.listVocabulary()[0]; store.reviewVocabulary(word.id, 'easy')
  store.updateSavedSentenceStatus(store.listSavedSentences()[0].id, 'mastered')
  store.syncLearningCards()
  const card = store.notebook.view([]).cards.find(c => c.title === 'jazz')!
  store.notebook.edit(card.id, { ...card, personal: '工作时听爵士乐', examplePinned: true })
  store.notebook.rate(card.id, 'independent')
  store.notebook.savePreferences({ interests: '音乐与徒步', minutes: 15 })
  const sentenceId = randomUUID()
  writeFileSync(join(ctx.mediaDirectory, 'original.mp3'), 'FAKE AUDIO FOR BYTE-EXACT TRANSFER TEST')
  const material = ctx.trainer.add({ title: '我的音乐材料', kind: 'video', url: 'https://example.com/music', offset: 4, audio: 'original.mp3', segmentationVersion: 1, sentences: [{ id: sentenceId, text: 'I like jazz.', start: 0, end: 2, timing: 'estimated', needsReview: true, words: [{ w: 'I', t: 0, d: .2 }, { w: 'like', t: .3, d: .5 }, { w: 'jazz.', t: 1, d: 1 }] }] })
  ctx.trainer.attempt({ materialId: material.id, sentenceId, mode: 'blind', engine: 'dictation', text: 'I like jazz.', score: 100 })
  store.notebook.captureMaterial({ title: 'jazz', kind: 'word', materialSource: { materialId: material.id, sentenceId, title: material.title, quote: 'I like jazz.', start: 4 } })
  ctx.preferences.basePrompt = '用中文帮助，聊真实生活。'
  writeFileSync(join(ctx.mediaDirectory, '..', 'credentials.bin'), 'SECRET_KEY')
  writeFileSync(join(ctx.mediaDirectory, '..', 'cookies.txt'), 'SECRET_COOKIE')
  return { session, card, material }
}
async function rewrite(source: string, change: (directory: string) => void): Promise<string> {
  const directory = mkdtempSync(join(root, 'edit-')), entries = await readZip(source, directory)
  change(directory)
  const manifestPath = join(directory, 'manifest.json'), manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  for (const file of manifest.files) { file.bytes = readFileSync(join(directory, file.path)).length; file.sha256 = await hashFile(join(directory, file.path)) }
  writeFileSync(manifestPath, JSON.stringify(manifest))
  const target = join(root, `${randomUUID()}.zip`); await writeZip(directory, [...entries.keys()], target); return target
}
describe('learning transfer v1', () => {
  it('keeps the local bookshelf when activating an archive and transfers only card excerpts', async () => {
    const source = context('book-source'), destination = context('book-target')
    const dir = 'inspace-books-v1'
    for (const ctx of [source, destination]) mkdirSync(join(ctx.archiveDirectory, dir))
    writeFileSync(join(source.archiveDirectory, dir, 'private.txt'), 'Not in the bundle')
    writeFileSync(join(destination.archiveDirectory, dir, 'local.txt'), 'Local book')
    const card = source.store.notebook.captureBook({ id: 'a'.repeat(64), chapter: 1, paragraph: 3, offset: 4,
      title: 'Test book', quote: 'Just one sentence.' }, 'one')
    const zip = join(root, 'books.zip')
    await transfer.export(source, zip)
    const preview = await transfer.preview(destination, zip)
    const result = await transfer.import(destination, preview.token, false, () => {})
    expect(new SpeakSubStore(result.directory).notebook.snapshot().cards[0]).toEqual(card)
    expect(readFileSync(join(result.directory, dir, 'local.txt'), 'utf8')).toBe('Local book')
    expect(existsSync(join(result.directory, dir, 'private.txt'))).toBe(false)
  })
  it('round-trips authored annotations, nonadjacent highlights and trusted material provenance', async () => {
    const source = context('annotation-source'), destination = context('annotation-destination')
    const sentenceId = randomUUID(), text = 'Take your shoes off.'
    const material = source.trainer.add({ title: 'Shoes', kind: 'text', offset: 0, sentences: [{ id: sentenceId, text }] })
    const card = captureTextAnnotation({ source: { type: 'material', materialId: material.id, sentenceId }, sourceText: text, words: [0, 3], annotation: '脱下；可以分开说。' }, source.store.notebook,
      () => ({ text, materialSource: { materialId: material.id, sentenceId, title: material.title, quote: text } }))
    const zip = join(root, 'annotations.zip'); await transfer.export(source, zip)
    const preview = await transfer.preview(destination, zip), result = await transfer.import(destination, preview.token, false, () => {})
    const notebook = new SpeakSubStore(result.directory).notebook.snapshot()
    expect(notebook.cards[0]).toEqual(card)
    expect(notebook.events[0].materialSource).toMatchObject({ materialId: material.id, sentenceId, quote: text })
    expect(notebook.events[0].snapshot.annotation).toBe('脱下；可以分开说。')
  })
  it('round-trips original sentences, English definitions and the direct remembered outcome',async()=>{
    const source=context('compact-source'),destination=context('compact-destination')
    const wordDetails={phonetic:'əˈprəʊtʃ',partOfSpeech:'n.',englishDefinition:'A way to deal with a problem.',definitionSource:'自己编辑',originalSentence:'We need a different approach.',sentenceTranslation:'我们需要换个方法。'}
    const card=source.store.notebook.create({title:'approach',kind:'word',explanation:'方法',wordDetails})
    source.store.notebook.recordStudy(card.id,card.revision,{runId:randomUUID(),offerId:randomUUID(),action:'remembered',requestedProvider:'local',usedProvider:'local',activity:'understand',reason:'已到期',evidenceIds:[],selectorVersion:'compact-2'})
    const zip=join(root,'compact.zip');await transfer.export(source,zip)
    const preview=await transfer.preview(destination,zip),result=await transfer.import(destination,preview.token,false,()=>{})
    const notebook=new SpeakSubStore(result.directory).notebook.snapshot()
    expect(notebook.cards[0]).toMatchObject({wordDetails,repetitions:1,intervalDays:1,lastRating:'remembered'})
    expect(notebook.events.find(event=>event.study)?.study).toMatchObject({action:'remembered',selectorVersion:'compact-2'})
  })
  it('preserves study events, selection provenance and authored recall cues across transfer without credentials',async()=>{
    const source=context('study-source'),destination=context('study-destination')
    const card=source.store.notebook.create({title:'make time for',kind:'expression',explanation:'腾出时间',cue:'怎样表达抽时间读书？'})
    const event=source.store.notebook.snapshot().events[0]
    const trace={runId:randomUUID(),offerId:randomUUID(),action:'read' as const,requestedProvider:'deepseek' as const,usedProvider:'local' as const,activity:'recall' as const,reason:'从这个表达开始',evidenceIds:[event.id],fallback:'接口未配置，本地接续',selectorVersion:'balanced-1' as const}
    source.store.notebook.recordStudy(card.id,card.revision,trace)
    const zip=join(root,'study.zip');await transfer.export(source,zip)
    const preview=await transfer.preview(destination,zip),result=await transfer.import(destination,preview.token,false,()=>{})
    const restored=new SpeakSubStore(result.directory).notebook.snapshot()
    expect(restored.cards[0].cue).toBe(card.cue)
    expect(restored.events.find(item=>item.study)?.study).toEqual(trace)
    expect(restored.cards[0].repetitions).toBe(0)
  })
  it('round-trips transcripts, references, history, legacy progress, preferences and media; repeats are idempotent', async () => {
    const source = context('source'), { session } = seed(source), destination = context('destination'), zip = join(root, '学习迁移包.zip')
    await transfer.export(source, zip)
    const extracted = join(root, 'inspect'); mkdirSync(extracted)
    const files = await readZip(zip, extracted)
    expect([...files.keys()].some(p => /credentials|cookies|app-settings/.test(p))).toBe(false)
    expect(files.has('schema.json')).toBe(true)
    const preview = await transfer.preview(destination, zip)
    expect(preview.conflicts).toEqual([]); expect(preview.added).toEqual({ conversations: 1, cards: 3, events: 5, materials: 1, attempts: 1 })
    let activated = ''
    const result = await transfer.import(destination, preview.token, true, directory => { activated = directory })
    expect(result.directory).toBe(activated); expect(existsSync(destination.archiveDirectory)).toBe(true)
    const restored = { ...destination, archiveDirectory: activated, store: new SpeakSubStore(activated), trainer: new TrainerStore(join(activated, 'trainer')), preferences: result.preferences! }
    const detail = restored.store.getSessionDetail(session.id)
    expect(detail.transcript).toEqual(source.store.getSessionDetail(session.id).transcript)
    expect(restored.store.listVocabulary()).toEqual(source.store.listVocabulary())
    expect(restored.store.listSavedSentences()).toEqual(source.store.listSavedSentences())
    expect(restored.store.notebook.view([]).cards).toEqual(source.store.notebook.view([]).cards)
    expect(restored.store.notebook.view([]).interests).toBe('音乐与徒步')
    expect(restored.store.notebook.day('2026-10-15', [detail]).sessions).toHaveLength(1)
    expect(restored.store.notebook.snapshot().events.find(e => e.source?.turnIndex === 0)?.source?.messageId).toBe(detail.transcript[1].messageId)
    expect(readFileSync(join(restored.mediaDirectory, restored.trainer.list().materials[0].audio!), 'utf8')).toBe('FAKE AUDIO FOR BYTE-EXACT TRANSFER TEST')
    expect(restored.trainer.list().attempts).toEqual(source.trainer.list().attempts)
    expect(restored.trainer.list().materials[0]).toEqual({ ...source.trainer.list().materials[0], audio: restored.trainer.list().materials[0].audio })
    const again = await transfer.preview(restored, zip)
    expect(again.conflicts).toEqual([]); expect(Object.values(again.added).every(v => v === 0)).toBe(true)
    const repeated = await transfer.import(restored, again.token, false, () => undefined)
    expect(new SpeakSubStore(repeated.directory).notebook.view([]).cards).toHaveLength(3)
  })
  it('merges distinct records and preserves local preferences when requested', async () => {
    const source = context('source'), destination = context('destination'); seed(source)
    destination.store.notebook.create({ title: 'coffee', kind: 'word' }); destination.store.notebook.savePreferences({ interests: '咖啡', minutes: 3 })
    const zip = join(root, 'archive.zip'); await transfer.export(source, zip)
    const preview = await transfer.preview(destination, zip)
    const result = await transfer.import(destination, preview.token, false, () => undefined)
    const notebook = new SpeakSubStore(result.directory).notebook
    expect(notebook.view([]).cards).toHaveLength(4); expect(notebook.snapshot().interests).toBe('咖啡'); expect(result.preferences).toBeUndefined()
  })
  it('blocks conflicting IDs without overwriting local edits', async () => {
    const ctx = context('source'), { card } = seed(ctx), zip = join(root, 'archive.zip'); await transfer.export(ctx, zip)
    const current = ctx.store.notebook.view([]).cards.find(c => c.id === card.id)!
    ctx.store.notebook.edit(card.id, { ...current, personal: '导出后的修改' })
    const before = readFileSync(join(ctx.archiveDirectory, 'learning-notebook.json'), 'utf8')
    const preview = await transfer.preview(ctx, zip); expect(preview.conflicts.some(c => c.startsWith('卡片：'))).toBe(true)
    await expect(transfer.import(ctx, preview.token, true, () => undefined)).rejects.toThrow('同一 ID')
    expect(readFileSync(join(ctx.archiveDirectory, 'learning-notebook.json'), 'utf8')).toBe(before)
  })
  it('detects changes after preview and rejects replaying a used token', async () => {
    const ctx = context('source'), zip = join(root, 'archive.zip'); seed(ctx); await transfer.export(ctx, zip)
    const destination = context('destination'), preview = await transfer.preview(destination, zip)
    destination.store.notebook.create({ title: 'changed', kind: 'word' })
    await expect(transfer.import(destination, preview.token, true, () => undefined)).rejects.toThrow('发生了变化')
    await transfer.cancel(preview.token)
    await expect(transfer.import(destination, preview.token, true, () => undefined)).rejects.toThrow('已失效')
  })
  it('keeps current archive intact when activating a staged import fails', async () => {
    const source = context('source'), destination = context('destination'), zip = join(root, 'archive.zip'); seed(source); await transfer.export(source, zip)
    const before = readdirSync(join(root, 'destination')), preview = await transfer.preview(destination, zip)
    await expect(transfer.import(destination, preview.token, true, () => { throw new Error('SIMULATED DISK FAILURE') })).rejects.toThrow('SIMULATED')
    expect(readdirSync(join(root, 'destination'))).toEqual(before)
    expect(destination.store.learningArchives()).toEqual([])
  })
  it('rejects unknown versions, unknown fields and invalid cross references before changing data', async () => {
    const ctx = context('source'), zip = join(root, 'archive.zip'); seed(ctx); await transfer.export(ctx, zip)
    const destination = context('destination')
    for (const [file, change] of [
      ['manifest.json', (value: any) => { value.version = 2 }],
      ['cards.json', (value: any) => { value[0].futureData = { preserve: true } }],
      ['learning-events.json', (value: any) => { value[0].source.messageId = 'missing-message' }],
      ['attempts.json', (value: any) => { value[0].sentenceId = randomUUID() }]
    ] as const) {
      const corrupted = await rewrite(zip, dir => { const path = join(dir, file), value = JSON.parse(readFileSync(path, 'utf8')); change(value); writeFileSync(path, JSON.stringify(value)) })
      await expect(transfer.preview(destination, corrupted)).rejects.toThrow()
    }
    expect(destination.store.learningArchives()).toEqual([])
  })
  it('rejects changed payload hashes and path traversal', async () => {
    const ctx = context('source'), zip = join(root, 'archive.zip'); seed(ctx); await transfer.export(ctx, zip)
    const extracted = join(root, 'corrupt'); mkdirSync(extracted); const files = await readZip(zip, extracted)
    writeFileSync(join(extracted, 'cards.json'), '[]')
    const bad = join(root, 'bad.zip'); await writeZip(extracted, [...files.keys()], bad)
    await expect(transfer.preview(ctx, bad)).rejects.toThrow('校验失败')
    const traversal = join(root, 'traversal.zip'), bytes = readFileSync(zip)
    // Equal-length filename edit affects both local and central headers.
    writeFileSync(traversal, Buffer.from(bytes.toString('latin1').replaceAll('README.md', '../bad.md'), 'latin1'))
    await expect(transfer.preview(ctx, traversal)).rejects.toThrow()
    expect(existsSync(join(root, 'bad.md'))).toBe(false)
  })
  it('reports missing audio and keeps deleted-source cards rather than dropping them', async () => {
    const ctx = context('source'), { session, material } = seed(ctx), zip = join(root, 'archive.zip')
    ctx.store.deleteSession(session.id); rmSync(join(ctx.mediaDirectory, material.audio!))
    const result = await transfer.export(ctx, zip)
    expect(result.warnings.some(w => w.includes('音频缺失'))).toBe(true)
    expect(result.warnings.some(w => w.includes('原对话已不存在'))).toBe(true)
    const destination = context('destination'), preview = await transfer.preview(destination, zip)
    const imported = await transfer.import(destination, preview.token, true, () => undefined)
    expect(new SpeakSubStore(imported.directory).notebook.view([]).cards).toHaveLength(3)
  })
  it('carries an interrupted current-practice checkpoint without deleting the source', async () => {
    const ctx = context('source'), session = ctx.store.createSession('normal')
    ctx.store.upsertEvent({ id: randomUUID(), sessionId: session.id, sourceMessageId: 'pending', speaker: 'assistant', text: 'Still here.', status: 'complete', receivedAt: new Date().toISOString() })
    const zip = join(root, 'checkpoint.zip'); await transfer.export(ctx, zip)
    const destination = context('destination'), preview = await transfer.preview(destination, zip)
    const result = await transfer.import(destination, preview.token, true, () => undefined)
    expect(new SpeakSubStore(result.directory).getSessionDetail(session.id).status).toBe('interrupted')
    expect(existsSync(join(ctx.archiveDirectory, 'current-practice.md'))).toBe(true)
  })
  it('activates archive and prompt preferences in one settings write without replacing connection state', () => {
    const file = join(root, 'settings.json'), settings = new AppSettingsStore(file)
    settings.setProviderReady('chatgpt-web', true); settings.setMicrophoneShortcut('F9')
    settings.activateArchive(join(root, 'new'), { ...defaultPracticePreferences, basePrompt: '新偏好' })
    const reloaded = new AppSettingsStore(file)
    expect(reloaded.providerReady('chatgpt-web')).toBe(true); expect(reloaded.microphoneShortcut()).toBe('F9'); expect(reloaded.practicePreferences().basePrompt).toBe('新偏好')
  })
  it('preserves AI evidence, undo snapshots and already-applied practice IDs after migration', async () => {
    const source = context('source'), { session, card } = seed(source), zip = join(root, 'ai.zip')
    const current = source.store.notebook.view([]).cards.find(c => c.id === card.id)!, detail = source.store.getSessionDetail(session.id)
    const update = { cardId: card.id, explanation: '爵士乐', example: 'I enjoy jazz.', question: 'What do you play on weekends?', reason: '使用了爵士乐表达', observation: 'independent' as const, evidence: { turnIndex: 0, quote: 'I listen to jazz while I work.' } }
    source.store.notebook.bindPractice(session.id, [current]); expect(source.store.notebook.applyAI(detail, [update])).toEqual([])
    await transfer.export(source, zip)
    const destination = context('destination'), preview = await transfer.preview(destination, zip)
    const imported = await transfer.import(destination, preview.token, true, () => undefined), restored = new SpeakSubStore(imported.directory)
    const ai = restored.notebook.snapshot().events.find(e => e.type === 'ai-updated')!
    expect(ai).toMatchObject({ actor: 'ai', schedulerVersion: 'heuristic-1', quote: update.evidence.quote, source: { messageId: detail.transcript[1].messageId } })
    expect(restored.notebook.reviewCards(session.id)).toEqual([])
    const before = restored.notebook.snapshot(); restored.notebook.applyAI(detail, [update]); expect(restored.notebook.snapshot()).toEqual(before)
    restored.notebook.undo(ai.id); expect(restored.notebook.view([]).cards.find(c => c.id === card.id)?.explanation).toBe(current.explanation)
  })
  it('rejects duplicate ZIP entries and declared expansion beyond the size limit', async () => {
    const ctx = context('source'), zip = join(root, 'archive.zip'); seed(ctx); await transfer.export(ctx, zip)
    const extracted = join(root, 'limits'); mkdirSync(extracted); const entries = await readZip(zip, extracted)
    const duplicate = join(root, 'duplicate.zip'); await writeZip(extracted, [...entries.keys(), 'README.md'], duplicate)
    await expect(transfer.preview(ctx, duplicate)).rejects.toThrow('重复文件')
    const bytes = readFileSync(zip), central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    expect(central).toBeGreaterThan(0); bytes.writeUInt32LE(150 * 1024 * 1024, central + 24)
    const oversized = join(root, 'oversized.zip'); writeFileSync(oversized, bytes)
    await expect(transfer.preview(ctx, oversized)).rejects.toThrow('容量限制')
  })
})
