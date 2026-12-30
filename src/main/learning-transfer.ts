import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { libraryName } from './book-store'
import { cp, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { calendarStamp } from '../shared/learning-calendar'
import { learningTurns, type NotebookData } from '../shared/learning-notebook'
import { manifestSchema, parseTransfer, transferSchemas, type TransferCounts, type TransferData, type TransferManifest, type TransferPreview } from '../shared/learning-transfer'
import type { PracticePreferences } from '../shared/practice-options'
import { SpeakSubStore } from './store'
import { TrainerStore } from './trainer-store'
import { hashFile, MAX_JSON_BYTES, readZip, writeZip } from './learning-transfer-zip'

const keys = Object.keys(transferSchemas) as Array<keyof TransferData>
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().filter(key => item[key] !== undefined).map(key => [key, item[key]])) : item)
const counts = (data: TransferData): TransferCounts => ({ conversations: data['conversations.json'].length, cards: data['cards.json'].length, events: data['learning-events.json'].length, materials: data['materials.json'].length, attempts: data['attempts.json'].length })
const parseData = (input: Record<string, unknown>): TransferData => Object.fromEntries(keys.map(key => [key, parseTransfer(transferSchemas[key] as z.ZodType, input[key])])) as TransferData

interface Snapshot { data: TransferData; readable: Map<string, string>; media: Map<string, string>; warnings: string[] }
interface Pending { directory: string; incoming: Snapshot; manifest: TransferManifest; preview: TransferPreview; fingerprint: string }
export interface TransferContext { store: SpeakSubStore; trainer: TrainerStore; archiveDirectory: string; mediaDirectory: string; preferences: PracticePreferences; version: string }

function validateLinks(data: TransferData): string[] {
  const warnings = new Set<string>()
  for (const key of ['conversations.json', 'cards.json', 'learning-events.json', 'materials.json', 'attempts.json'] as const) {
    const seen = new Set<string>()
    for (const item of data[key]) { if (seen.has(item.id)) throw new Error(`${key} 中出现重复 ID。`); seen.add(item.id) }
  }
  const cards = new Set(data['cards.json'].map(c => c.id)), sessions = new Map(data['conversations.json'].map(s => [s.id, s])), materials = new Map(data['materials.json'].map(m => [m.id, m]))
  for (const session of sessions.values()) if (new Set(session.transcript.map(t => t.messageId)).size !== session.transcript.length) throw new Error('对话内的消息 ID 重复。')
  for (const material of materials.values()) {
    if (material.progress.index >= material.sentences.length || new Set(material.sentences.map(s => s.id)).size !== material.sentences.length) throw new Error('训练材料的句子 ID 或播放位置无效。')
  }
  for (const event of data['learning-events.json']) {
    if (!cards.has(event.cardId) || event.snapshot.id !== event.cardId || (event.before && event.before.id !== event.cardId)) throw new Error('卡片历史与卡片 ID 不匹配。')
    if(event.study?.evidenceIds.some(id=>!data['learning-events.json'].some(source=>source.id===id&&source.cardId===event.cardId)))throw new Error('选卡依据引用了不存在或其他卡片的记录。')
    if (event.source) {
      const session = sessions.get(event.source.sessionId)
      if (!session) warnings.add('部分卡片的原对话已不存在，卡片内容与历史仍会保留。')
      else {
        const turns = learningTurns(session), source = event.source
        if (source.messageId && !turns.some(t => t.messageId === source.messageId)) throw new Error('卡片引用的消息 ID 不存在。')
        if (source.turnIndex !== undefined && (!turns[source.turnIndex] || (source.messageId && turns[source.turnIndex].messageId !== source.messageId))) throw new Error('卡片消息 ID 与原句位置不一致。')
      }
    }
    if (event.materialSource) {
      const material = materials.get(event.materialSource.materialId)
      if (!material) warnings.add('部分卡片的原训练材料已不存在，来源摘要仍会保留。')
      else if (!material.sentences.some(s => s.id === event.materialSource!.sentenceId)) throw new Error('卡片引用的训练句子不存在。')
    }
  }
  for (const attempt of data['attempts.json']) {
    if (!materials.get(attempt.materialId)?.sentences.some(s => s.id === attempt.sentenceId)) throw new Error('训练结果引用了不存在的材料或句子。')
    if ((attempt.mode === 'blind') !== (attempt.engine === 'dictation')) throw new Error('训练方式与评测来源不一致。')
  }
  const practiceIds = new Set<string>(), vocabIds = new Set<string>(), vocabTerms = new Set<string>()
  for (const practice of data['state.json'].practices) {
    if (practiceIds.has(practice.sessionId) || practice.cards.some(c => !cards.has(c.id)) || practice.applied.some(id => !practice.cards.some(c => c.id === id))) throw new Error('卡片陪练状态引用无效或重复。')
    practiceIds.add(practice.sessionId)
  }
  for (const word of data['state.json'].vocabulary) {
    if (vocabIds.has(word.id) || vocabTerms.has(word.normalizedTerm) || word.sessionIds.some(id => !sessions.has(id))) throw new Error('旧词汇学习状态重复或引用无效。')
    vocabIds.add(word.id); vocabTerms.add(word.normalizedTerm)
  }
  return [...warnings]
}

async function snapshot(context: TransferContext): Promise<Snapshot> {
  const archives = context.store.transferArchives(), notebook = context.store.notebook.snapshot(), library = context.trainer.list()
  const readable = new Map<string, string>(), media = new Map<string, string>(), warnings = [...context.store.notebook.view([]).warnings, ...context.trainer.warnings()]
  for (const record of archives) {
    readable.set(`readable/conversations/${record.detail.id}.md`, record.markdown)
    for (const [index, turn] of record.detail.transcript.entries()) {
      turn.messageId ??= `legacy-${record.detail.id}-${index}`
      turn.calendar ??= calendarStamp(turn.receivedAt ?? record.detail.startedAt, 'inferred')
    }
  }
  for (const event of notebook.events) {
    event.calendar ??= calendarStamp(event.at, 'inferred')
    event.actor ??= event.type === 'ai-updated' ? 'ai' : event.sourceKey ? 'import' : 'user'
    event.schedulerVersion ??= 'heuristic-1'
    if (event.source && !event.source.messageId && event.source.turnIndex !== undefined) {
      const session = archives.find(a => a.detail.id === event.source!.sessionId)?.detail
      if (session) event.source.messageId = learningTurns(session)[event.source.turnIndex]?.messageId
    }
  }
  for (const material of library.materials) if (material.audio) {
    const source = join(context.mediaDirectory, material.audio)
    try {
      const info = await lstat(source)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('音频必须是普通文件。')
      const name = `${await hashFile(source)}.mp3`
      material.audio = name; media.set(`media/${name}`, source)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      warnings.push(`材料「${material.title}」的原声音频缺失，只能迁移文字和训练记录。`)
    }
  }
  const data = parseData({
    'conversations.json': archives.map(a => a.detail), 'cards.json': notebook.cards, 'learning-events.json': notebook.events,
    'materials.json': library.materials, 'attempts.json': library.attempts,
    'state.json': { vocabulary: context.store.listVocabulary(), practices: notebook.practices },
    'preferences.json': { interests: notebook.interests, minutes: notebook.minutes, practice: context.preferences }
  })
  warnings.push(...validateLinks(data))
  if (data['conversations.json'].some(s => s.transcript.some(t => t.calendar.basis === 'inferred')) || notebook.events.some(e => e.calendar?.basis === 'inferred')) warnings.push('旧记录缺少原始时区，其学习日期按首次读取时的本机时区推定；迁移后保留该日期。')
  return { data, readable, media, warnings }
}

function merge(local: TransferData, incoming: TransferData) {
  const conflicts: string[] = []; let duplicates = 0
  const mergeItems = <T>(a: T[], b: T[], key: (item: T) => string, label: string): T[] => {
    const map = new Map(a.map(item => [key(item), item]))
    for (const item of b) {
      const existing = map.get(key(item))
      if (!existing) map.set(key(item), item)
      else if (canonical(existing) === canonical(item)) duplicates++
      else conflicts.push(`${label}：${key(item)}`)
    }
    return [...map.values()]
  }
  const byId = (item: { id: string }) => item.id
  const data: TransferData = {
    'conversations.json': mergeItems(local['conversations.json'], incoming['conversations.json'], byId, '对话'),
    'cards.json': mergeItems(local['cards.json'], incoming['cards.json'], byId, '卡片'),
    'learning-events.json': mergeItems(local['learning-events.json'], incoming['learning-events.json'], byId, '卡片历史'),
    'materials.json': mergeItems(local['materials.json'], incoming['materials.json'], byId, '训练材料'),
    'attempts.json': mergeItems(local['attempts.json'], incoming['attempts.json'], byId, '训练结果'),
    'state.json': {
      vocabulary: mergeItems(local['state.json'].vocabulary, incoming['state.json'].vocabulary, w => w.normalizedTerm, '旧词汇状态'),
      practices: mergeItems(local['state.json'].practices, incoming['state.json'].practices, p => p.sessionId, '卡片陪练状态')
    }, 'preferences.json': local['preferences.json']
  }
  const before = counts(local), after = counts(data)
  const added = Object.fromEntries(Object.keys(before).map(key => [key, after[key as keyof TransferCounts] - before[key as keyof TransferCounts]])) as unknown as TransferCounts
  return { data, conflicts, duplicates, added }
}

// Cleanup accepts only directories allocated by this module; never an imported path.
async function removeTemporary(path: string, parent: string, prefix: string): Promise<void> {
  if (dirname(resolve(path)) !== resolve(parent) || !basename(path).startsWith(prefix)) throw new Error('临时目录校验失败。')
  await rm(path, { recursive: true, force: true })
}

export class LearningTransfer {
  private pending?: Pending
  async cancel(token?: string): Promise<void> {
    if (!this.pending || (token && token !== this.pending.preview.token)) return
    const pending = this.pending; this.pending = undefined
    await removeTemporary(pending.directory, tmpdir(), 'speakhub-transfer-')
  }
  async export(context: TransferContext, destination: string): Promise<{ path: string; warnings: string[] }> {
    if (!destination.toLowerCase().endsWith('.zip')) throw new Error('请将迁移包保存为 .zip 文件。')
    const directory = await mkdtemp(join(tmpdir(), 'speakhub-transfer-'))
    const temporary = join(dirname(destination), `.speakhub-export-${randomUUID()}.zip`)
    try {
      const current = await snapshot(context), names: string[] = []
      const save = async (name: string, content: string) => { const path = join(directory, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, content, 'utf8'); names.push(name) }
      for (const key of keys) await save(key, JSON.stringify(current.data[key], null, 2))
      for (const [name, content] of current.readable) await save(name, content)
      for (const card of current.data['cards.json']) await save(`readable/cards/${card.id}.md`, `# ${card.title}\n\n${card.goal}\n\n${card.explanation}\n\n${card.personal}\n\n${card.annotation ?? ''}\n\n${card.wordDetails?.originalSentence ?? ''}\n\n${card.example}\n\n${card.question}\n`)
      await save('schema.json', JSON.stringify({ format: 'speakhub-learning', version: 1, files: { 'manifest.json': z.toJSONSchema(manifestSchema), ...Object.fromEntries(keys.map(key => [key, z.toJSONSchema(transferSchemas[key], { io: 'input', unrepresentable: 'any' })])) } }, null, 2))
      await save('README.md', '# inspace learning format v1\n\nUTF-8 JSON is authoritative. readable/ contains Markdown reading copies; changing them alone does not change structured records. IDs persist across exports. Card sources refer to messageId (turnIndex is a legacy fallback). calendar.date preserves the learning day; basis=inferred means the original timezone was unavailable. UTC timestamps remain unchanged. learning-events.json preserves snapshots, user/AI origin and scheduler version. state.json retains legacy vocabulary and card-practice state.\n\nmedia/ uses SHA-256 filenames. manifest.json lists every other file with bytes and SHA-256. Missing media is disclosed in warnings. Credentials, cookies, browser sessions, model caches and temporary recordings are excluded. This ZIP is not encrypted.\n\nImport v1 rejects unknown fields/versions, invalid links, duplicate IDs and conflicting records. Identical IDs/content are skipped. Different IDs are distinct records. Existing archives are retained; imports create a new archive. Preferences may be restored explicitly.\n')
      for (const [name, path] of current.media) { await mkdir(join(directory, 'media'), { recursive: true }); await copyFile(path, join(directory, name)); names.push(name) }
      const files: TransferManifest['files'] = []; let textBytes = 0, totalBytes = 0
      for (const name of names) {
        const path = join(directory, name), bytes = (await stat(path)).size, sha256 = await hashFile(path)
        if (name.startsWith('media/') && basename(name) !== `${sha256}.mp3`) throw new Error('导出期间音频发生变化，请重试。')
        if (!name.startsWith('media/')) textBytes += bytes
        totalBytes += bytes
        if (textBytes > MAX_JSON_BYTES || totalBytes > 4 * 1024 ** 3 || bytes > 2 * 1024 ** 3) throw new Error('学习数据超过初版迁移容量限制。')
        files.push({ path: name, bytes, sha256 })
      }
      const manifest: TransferManifest = { format: 'speakhub-learning', version: 1, id: randomUUID(), createdAt: new Date().toISOString(), producer: { name: 'SpeakHub', version: context.version }, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, schedulerVersion: 'heuristic-1', files, warnings: current.warnings }
      await save('manifest.json', JSON.stringify(manifest, null, 2))
      const manifestBytes = (await stat(join(directory, 'manifest.json'))).size
      if (names.length > 50000 || textBytes + manifestBytes > MAX_JSON_BYTES || totalBytes + manifestBytes > 4 * 1024 ** 3) throw new Error('学习数据及清单超过初版迁移容量限制。')
      await writeZip(directory, names, temporary)
      if ((await stat(temporary)).size > 4 * 1024 ** 3) throw new Error('迁移包超过初版的 4 GB 限制。')
      await rename(temporary, destination)
      return { path: destination, warnings: current.warnings }
    } finally { await rm(temporary, { force: true }); await removeTemporary(directory, tmpdir(), 'speakhub-transfer-') }
  }
  async preview(context: TransferContext, source: string): Promise<TransferPreview> {
    await this.cancel()
    const directory = await mkdtemp(join(tmpdir(), 'speakhub-transfer-'))
    try {
      const files = await readZip(source, directory)
      const rawManifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
      if (rawManifest?.format !== 'speakhub-learning' || rawManifest?.version !== 1) throw new Error('不支持这个迁移包格式或版本。目前支持 inspace learning v1。')
      const manifest = parseTransfer(manifestSchema, rawManifest)
      const listed = new Set<string>()
      for (const file of manifest.files) {
        if (listed.has(file.path) || file.path === 'manifest.json') throw new Error('迁移包清单包含重复文件。')
        listed.add(file.path)
        if (canonical(files.get(file.path)) !== canonical({ bytes: file.bytes, sha256: file.sha256 })) throw new Error('迁移包校验失败，文件缺失或内容已损坏。')
      }
      if (listed.size !== files.size - 1) throw new Error('迁移包存在未登记的文件。')
      const raw: Record<string, unknown> = {}
      for (const key of keys) raw[key] = JSON.parse(await readFile(join(directory, key), 'utf8'))
      const data = parseData(raw), warnings = [...manifest.warnings, ...validateLinks(data)]
      const readable = new Map<string, string>(), media = new Map<string, string>()
      for (const session of data['conversations.json']) {
        const name = `readable/conversations/${session.id}.md`
        if (!files.has(name)) throw new Error('迁移包缺少对话的可读副本。')
        readable.set(name, await readFile(join(directory, name), 'utf8'))
      }
      for (const name of files.keys()) if (name.startsWith('media/')) {
        if (basename(name) !== `${files.get(name)!.sha256}.mp3`) throw new Error('音频文件名与校验值不匹配。')
        media.set(name, join(directory, name))
      }
      for (const material of data['materials.json']) if (material.audio && !media.has(`media/${material.audio}`)) warnings.push(`「${material.title}」没有随包提供原声音频。`)
      const local = await snapshot(context), merged = merge(local.data, data)
      const preview: TransferPreview = { token: randomUUID(), fileName: basename(source), createdAt: manifest.createdAt, counts: counts(data), added: merged.added, duplicates: merged.duplicates, conflicts: merged.conflicts, warnings: [...new Set([...warnings, ...local.warnings])], mediaBytes: [...files].filter(([name]) => name.startsWith('media/')).reduce((sum, [, file]) => sum + file.bytes, 0) }
      this.pending = { directory, manifest, incoming: { data, readable, media, warnings }, preview, fingerprint: canonical({ directory: context.archiveDirectory, data: local.data }) }
      return preview
    } catch (error) { await removeTemporary(directory, tmpdir(), 'speakhub-transfer-'); throw error }
  }
  async import(context: TransferContext, token: string, usePreferences: boolean, activate: (directory: string, preferences?: PracticePreferences) => void): Promise<{ directory: string; previousDirectory: string; added: TransferCounts; preferences?: PracticePreferences }> {
    const pending = this.pending
    if (!pending || pending.preview.token !== token) throw new Error('迁移预览已失效，请重新选择文件。')
    const local = await snapshot(context)
    if (canonical({ directory: context.archiveDirectory, data: local.data }) !== pending.fingerprint) throw new Error('预览后学习数据或档案目录发生了变化，请重新检查迁移包。')
    const merged = merge(local.data, pending.incoming.data)
    if (merged.conflicts.length) throw new Error('同一 ID 存在不同内容，未导入任何数据。可先选择空的记录文件夹后重新导入。')
    const data = merged.data
    if (usePreferences) data['preferences.json'] = pending.incoming.data['preferences.json']
    validateLinks(data)
    const parent = dirname(context.archiveDirectory), directory = await mkdtemp(join(parent, 'learning-import-'))
    let activated = false
    try {
      const readable = new Map([...pending.incoming.readable, ...local.readable]), media = new Map([...pending.incoming.media, ...local.media])
      await mkdir(context.mediaDirectory, { recursive: true })
      for (const [name, source] of media) {
        const target = join(context.mediaDirectory, basename(name))
        if (resolve(source) === resolve(target)) continue
        try { await copyFile(source, target, constants.COPYFILE_EXCL) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
        if ((await lstat(target)).isSymbolicLink() || await hashFile(target) !== basename(name, '.mp3')) throw new Error('目标音频存在校验冲突。')
      }
      const store = new SpeakSubStore(directory)
      store.restoreTransfer(data['conversations.json'].map(detail => ({ detail, markdown: readable.get(`readable/conversations/${detail.id}.md`)! })), data['state.json'].vocabulary)
      const notebook: NotebookData = { version: 1, cards: data['cards.json'], events: data['learning-events.json'], practices: data['state.json'].practices, interests: data['preferences.json'].interests, minutes: data['preferences.json'].minutes }
      store.notebook.restore(notebook)
      new TrainerStore(join(directory, 'trainer')).restore({ materials: data['materials.json'], attempts: data['attempts.json'] })
      // Reload from disk before switching the application's single archive pointer.
      const restored = await snapshot({ ...context, store: new SpeakSubStore(directory), trainer: new TrainerStore(join(directory, 'trainer')), archiveDirectory: directory, preferences: data['preferences.json'].practice })
      if (canonical(restored.data) !== canonical(data)) throw new Error('迁移后的重新读取校验不一致，原档案保持不变。')
      const preferences = usePreferences ? data['preferences.json'].practice : undefined
      // The ZIP excludes books. Keep the target archive's local library on activation.
      const library = join(context.archiveDirectory, libraryName)
      const localBooks = await lstat(library).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (localBooks?.isDirectory()) await cp(library, join(directory, libraryName), { recursive: true })
      activate(directory, preferences); activated = true
      await this.cancel(token).catch(() => undefined) // Cleanup cannot turn an already activated import into a reported failure.
      return { directory, previousDirectory: context.archiveDirectory, added: merged.added, preferences }
    } finally { if (!activated) await removeTemporary(directory, parent, 'learning-import-') }
  }
}
