import { z } from 'zod'

export const calendarStampSchema = z.object({
  date: z.iso.date(), timeZone: z.string().min(1).max(100).refine(value => { try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true } catch { return false } }, '时区无效'), basis: z.enum(['recorded', 'inferred'])
})
export type CalendarStamp = z.infer<typeof calendarStampSchema>
export function calendarStamp(at: string, basis: CalendarStamp['basis'] = 'recorded', timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): CalendarStamp {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at))
  const part = (type: string) => parts.find(p => p.type === type)!.value
  return { date: `${part('year')}-${part('month')}-${part('day')}`, timeZone, basis }
}
