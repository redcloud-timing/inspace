import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { calendarStamp } from '../shared/learning-calendar'
import { trainerMaterialSchema, trainerAttemptSchema, trainerProgressSchema, type TrainerMaterial, type TrainerLibrary } from '../shared/trainer'

const schema = z.object({ materials: z.array(trainerMaterialSchema), attempts: z.array(trainerAttemptSchema) })
export class TrainerStore {
  private data: TrainerLibrary = { materials: [], attempts: [] }
  private file: string
  private recovered = false
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true }); this.file = join(directory, 'trainer-library.json')
    let found = false
    for (const file of [this.file, this.file + '.bak']) {
      if (!existsSync(file)) continue
      found = true
      try { this.data = schema.parse(JSON.parse(readFileSync(file, 'utf8'))); this.data.attempts.forEach(a => { a.calendar ??= calendarStamp(a.at, 'inferred') }); this.recovered = file.endsWith('.bak'); return } catch { /* Preserve damaged records. */ }
    }
    if (found) throw new Error('视频训练档案及备份无法读取，原文件已保留。')
  }
  list(): TrainerLibrary { return structuredClone(this.data) }
  warnings(): string[] { return this.recovered ? ['视频训练档案从备份恢复，最近一次未备份的修改可能缺失。'] : [] }
  restore(data: TrainerLibrary): void { this.save(schema.parse(data)) }
  get(id: string): TrainerMaterial { const value = this.data.materials.find(m => m.id === id); if (!value) throw new Error('找不到这份训练材料。'); return structuredClone(value) }
  private save(next: TrainerLibrary): void {
    schema.parse(next); writeFileSync(this.file + '.tmp', JSON.stringify(next), 'utf8')
    if (existsSync(this.file) && !this.recovered) copyFileSync(this.file, this.file + '.bak')
    renameSync(this.file + '.tmp', this.file); this.data = next; this.recovered = false
  }
  add(input: Omit<TrainerMaterial, 'id' | 'createdAt' | 'updatedAt' | 'progress'>): TrainerMaterial {
    const now = new Date().toISOString()
    const material = trainerMaterialSchema.parse({ ...input, id: randomUUID(), createdAt: now, updatedAt: now, progress: { index: 0, mode: 'blind', rate: 1, accent: 'en-US', voice: 'en-US-AvaNeural', loop: false } })
    this.save({ ...this.data, materials: [material, ...this.data.materials] }); return structuredClone(material)
  }
  progress(id: string, input: unknown): void {
    const progress = trainerProgressSchema.parse(input), material = this.get(id)
    if (progress.index >= material.sentences.length) throw new Error('句子位置无效。')
    this.save({ ...this.data, materials: this.data.materials.map(m => m.id === id ? { ...m, progress, updatedAt: new Date().toISOString() } : m) })
  }
  attempt(input: unknown) {
    const at = new Date().toISOString()
    const attempt = trainerAttemptSchema.parse({ ...(input as object), id: randomUUID(), at, calendar: calendarStamp(at) })
    const material = this.get(attempt.materialId)
    if (!material.sentences.some(s => s.id === attempt.sentenceId)) throw new Error('训练句子不存在。')
    if ((attempt.mode === 'blind') !== (attempt.engine === 'dictation')) throw new Error('训练方式与评测来源不一致。')
    this.save({ ...this.data, attempts: [...this.data.attempts, attempt] }); return structuredClone(attempt)
  }
  remove(id: string): void { this.get(id); this.save({ materials: this.data.materials.filter(m => m.id !== id), attempts: this.data.attempts.filter(a => a.materialId !== id) }) }
  clear(): void { this.save({ materials: [], attempts: [] }) }
}
