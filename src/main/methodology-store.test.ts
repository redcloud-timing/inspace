import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MethodologyStore } from './methodology-store'
import { builtinMethods } from '../shared/methodology-articles'
import { methodArticleSchema, methodUrlSchema } from '../shared/methodology'

const directories: string[] = []
function fixture() { const dir = mkdtempSync(join(tmpdir(), 'speakhub-methods-')); directories.push(dir); const path = join(dir, 'methods.json'); return { path, store: new MethodologyStore(path) } }
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
const input = { title: '我发现的听力方法', category: '听力与发音' as const, summary: '先听后核对', body: '先做一次尝试，然后留下记录。', sources: [{ title: '资料', url: 'https://example.com/method' }] }

describe('independent methodology library', () => {
  it('ships sourced readable guides with unique IDs and valid content', () => {
    expect(builtinMethods.length).toBe(14)
    expect(new Set(builtinMethods.map(article => article.id)).size).toBe(builtinMethods.length)
    for (const article of builtinMethods) {
      expect(methodArticleSchema.safeParse(article).success).toBe(true)
      expect(article.body.length).toBeGreaterThan(250)
      expect(article.sources.length).toBeGreaterThan(0)
    }
  })
  it('persists custom articles, edits, pins and notes across fresh instances without changing builtins', () => {
    const { path, store } = fixture()
    const article = store.save(input)
    const annotated = store.annotate(article.id, { revision: article.revision, pinned: true, notes: '明天在播客上试一次' })
    const edited = new MethodologyStore(path).save({ ...input, id: article.id, revision: annotated.revision, title: '新标题' })
    expect(edited).toMatchObject({ pinned: true, notes: '明天在播客上试一次', revision: 2 })
    const builtin = store.list().articles.find(item => item.origin === 'builtin')!
    store.annotate(builtin.id, { revision: 0, pinned: true, notes: '用三分钟练习' })
    const reloaded = new MethodologyStore(path).list()
    expect(reloaded.articles.find(item => item.id === builtin.id)).toMatchObject({ pinned: true, notes: '用三分钟练习', body: builtin.body })
    expect(reloaded.articles.find(item => item.id === article.id)?.title).toBe('新标题')
    expect(() => store.save({ ...input, id: article.id, revision: 0 })).toThrow('已有新修改')
    expect(() => store.remove(article.id, 0)).toThrow('已有新修改')
    expect(() => store.remove(builtin.id, 1)).toThrow('只能移除')
    store.remove(article.id, 2)
    expect(new MethodologyStore(path).list().articles).toHaveLength(builtinMethods.length)
  })
  it('allows link-only captures, rejects empty articles and unsafe or malformed URLs', () => {
    const { store } = fixture()
    expect(store.save({ ...input, body: '' }).body).toBe('')
    expect(() => store.save({ ...input, body: '', sources: [] })).toThrow()
    for (const url of ['javascript:alert(1)', 'file:///C:/private.txt', 'https://user:password@example.com', 'not a url']) expect(methodUrlSchema.safeParse(url).success).toBe(false)
  })
  it('recovers validated backups without replacing them with corrupt primary data', () => {
    const { path, store } = fixture()
    const article = store.save(input)
    store.annotate(article.id, { revision: 0, pinned: true, notes: '最新版' })
    writeFileSync(path, '{broken')
    expect(store.list().warnings).toHaveLength(1)
    expect(store.list().articles.find(item => item.id === article.id)?.notes).toBe('')
    const backup = readFileSync(`${path}.bak`, 'utf8')
    store.annotate(article.id, { revision: 0, pinned: true, notes: '恢复后保存' })
    expect(readFileSync(`${path}.bak`, 'utf8')).toBe(backup)
    expect(new MethodologyStore(path).list().warnings).toEqual([])
    writeFileSync(path, '{broken'); writeFileSync(`${path}.bak`, '{broken too')
    expect(() => store.save(input)).toThrow('原文件已保留')
    expect(readFileSync(path, 'utf8')).toBe('{broken')
  })
})
