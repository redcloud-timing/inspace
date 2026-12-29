import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { builtinMethods } from '../shared/methodology-articles'
import { methodAnnotationSchema, methodArticleSchema, saveMethodSchema, type MethodArticle, type MethodLibrary, type SaveMethodInput } from '../shared/methodology'

const fileSchema = z.object({ version: z.literal(1), articles: z.array(methodArticleSchema.refine(article => article.origin === 'personal')).max(10000), annotations: z.record(z.string(), methodAnnotationSchema) })
type MethodData = z.infer<typeof fileSchema>

/** Personal methods belong to the app library, independently of the selected learning archive. */
export class MethodologyStore {
  constructor(private readonly path: string) {}
  private read(): { data: MethodData; recovered: boolean } {
    let found = false
    for (const path of [this.path, `${this.path}.bak`]) {
      if (!existsSync(path)) continue
      found = true
      try {
        const data = fileSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
        if (new Set(data.articles.map(article => article.id)).size !== data.articles.length) throw new Error('duplicate articles')
        return { data, recovered: path !== this.path }
      } catch { /* Preserve invalid data and try the validated backup. */ }
    }
    if (found) throw new Error('学习方法文件和备份无法读取，原文件已保留。请恢复备份后重试。')
    return { data: { version: 1, articles: [], annotations: {} }, recovered: false }
  }
  private all(data: MethodData): MethodArticle[] {
    return [...builtinMethods.map(article => ({ ...article, ...data.annotations[article.id] })), ...data.articles]
  }
  private change<T>(action: (data: MethodData) => T): T {
    const { data, recovered } = this.read()
    const result = action(data)
    fileSchema.parse(data)
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(`${this.path}.tmp`, JSON.stringify(data, null, 2), 'utf8')
    if (existsSync(this.path) && !recovered) copyFileSync(this.path, `${this.path}.bak`)
    renameSync(`${this.path}.tmp`, this.path)
    return structuredClone(result)
  }
  list(): MethodLibrary {
    const { data, recovered } = this.read()
    return { articles: this.all(data), warnings: recovered ? ['学习方法已从备份读取，最近一次修改可能缺失。'] : [] }
  }
  save(input: SaveMethodInput): MethodArticle {
    const { id, revision, ...content } = saveMethodSchema.parse(input)
    return this.change(data => {
      const current = id ? data.articles.find(article => article.id === id) : undefined
      if (id && !current) throw new Error('这篇方法已不存在，请重新打开列表。')
      if (current && revision !== current.revision) throw new Error('文章已有新修改，请重新打开后编辑。')
      const article: MethodArticle = { ...content, id: current?.id ?? randomUUID(), origin: 'personal', updatedAt: new Date().toISOString(), pinned: current?.pinned ?? false, notes: current?.notes ?? '', revision: (current?.revision ?? -1) + 1 }
      if (current) Object.assign(current, article); else data.articles.push(article)
      return article
    })
  }
  annotate(id: string, input: z.infer<typeof methodAnnotationSchema>): MethodArticle {
    const annotation = methodAnnotationSchema.parse(input)
    return this.change(data => {
      const article = this.all(data).find(item => item.id === id)
      if (!article) throw new Error('这篇方法已不存在，请重新打开列表。')
      if (article.revision !== annotation.revision) throw new Error('文章已有新修改，请重新打开后编辑。')
      const next = { ...annotation, revision: annotation.revision + 1 }
      if (article.origin === 'builtin') data.annotations[id] = next
      else Object.assign(data.articles.find(item => item.id === id)!, next)
      return { ...article, ...next }
    })
  }
  remove(id: string, revision: number): void {
    this.change(data => {
      const article = data.articles.find(item => item.id === id)
      if (!article) throw new Error('只能移除自己添加的方法。')
      if (article.revision !== revision) throw new Error('文章已有新修改，请重新打开后操作。')
      data.articles = data.articles.filter(item => item.id !== id)
    })
  }
}
