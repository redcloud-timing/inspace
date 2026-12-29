import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

export const wallpaperIdPattern = /^[a-f0-9]{64}\.png$/
export class SubtitleWallpaperStore {
  constructor(private readonly directory: string) { mkdirSync(directory, { recursive: true }) }
  import(file: string, normalize: (bytes: Buffer) => Buffer): string {
    const size = statSync(file).size
    if (!size || size > 20 * 1024 * 1024) throw new Error('壁纸请选择 20 MB 以内的图片。')
    const image = normalize(readFileSync(file))
    if (!image.length || image.length > 32 * 1024 * 1024) throw new Error('这张壁纸过大，请换一张较小的图片。')
    const id = createHash('sha256').update(image).digest('hex') + '.png'
    const destination = join(this.directory, id)
    if (!existsSync(destination)) { writeFileSync(destination + '.tmp', image); renameSync(destination + '.tmp', destination) }
    return id
  }
  resolve(url: string): string | undefined {
    const parsed = new URL(url), id = parsed.pathname.slice(1)
    if (parsed.protocol !== 'speakhub-wallpaper:' || parsed.host !== 'local' || parsed.search || parsed.hash || !wallpaperIdPattern.test(id)) return
    const file = join(this.directory, id)
    return existsSync(file) ? file : undefined
  }
}
