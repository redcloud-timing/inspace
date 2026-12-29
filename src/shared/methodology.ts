import { z } from 'zod'

export const methodCategories = ['计划与习惯', '记忆与词汇', '听力与发音', '口语与交流', '阅读与写作', '语法与反馈'] as const
export const methodUrlSchema = z.string().trim().max(4000).url().refine(value => {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}, '请填写 http 或 https 网页链接。')
export const methodSourceSchema = z.object({ title: z.string().trim().min(1).max(250), url: methodUrlSchema })
export const methodContentSchema = z.object({
  title: z.string().trim().min(1).max(160), category: z.enum(methodCategories),
  summary: z.string().trim().max(400), body: z.string().trim().max(50000),
  sources: z.array(methodSourceSchema).max(12)
}).refine(value => value.body.length > 0 || value.sources.length > 0, '写一点内容或添加原文链接后再保存。')
export const methodAnnotationSchema = z.object({ pinned: z.boolean(), notes: z.string().max(10000), revision: z.number().int().nonnegative() })
export const methodArticleSchema = methodContentSchema.safeExtend({
  id: z.string().min(1).max(100), origin: z.enum(['builtin', 'personal']),
  updatedAt: z.string().datetime(), pinned: z.boolean(), notes: z.string().max(10000), revision: z.number().int().nonnegative()
})
export type MethodArticle = z.infer<typeof methodArticleSchema>
export type MethodContent = z.infer<typeof methodContentSchema>
export const saveMethodSchema = methodContentSchema.safeExtend({ id: z.string().uuid().optional(), revision: z.number().int().nonnegative().optional() })
export type SaveMethodInput = z.infer<typeof saveMethodSchema>
export interface MethodLibrary { articles: MethodArticle[]; warnings: string[] }
export interface MethodologyApi {
  list: () => Promise<MethodLibrary>
  save: (input: SaveMethodInput) => Promise<MethodArticle>
  annotate: (id: string, input: z.infer<typeof methodAnnotationSchema>) => Promise<MethodArticle>
  remove: (id: string, revision: number) => Promise<void>
  openSource: (url: string) => Promise<void>
}
