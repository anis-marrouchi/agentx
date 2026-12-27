// --- Quiet hours (#3256): no agent rings the owner while they sleep ---
//
// The owner, 2026-12-10: "you should not call me or any agents within the time
// I am asleep", 23:00 to 07:00 the owner's time. A call an agent places inside
// calls.quietHours is held and rings by itself when the window ends.

export interface QuietHours {
  enabled: boolean
  /** "HH:MM", local to timeZone. */
  start: string
  end: string
  timeZone: string
}

const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number)
  return h * 60 + m
}

/** Minutes since local midnight in `timeZone`, and the seconds into that minute. */
function localClock(now: number, timeZone: string): { minutes: number; intoMinuteMs: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return { minutes: get("hour") * 60 + get("minute"), intoMinuteMs: now % 60_000 }
}

/** When the quiet window `now` falls in ends (ms since the epoch), or null
 *  outside it or when off. A window may cross midnight (23:00–07:00). */
export function quietUntil(now: number, q: QuietHours): number | null {
  if (!q.enabled) return null
  const start = toMinutes(q.start)
  const end = toMinutes(q.end)
  if (start === end) return null
  const { minutes, intoMinuteMs } = localClock(now, q.timeZone)
  const inside = start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end
  if (!inside) return null
  const left = (end - minutes + 1440) % 1440
  return now - intoMinuteMs + left * 60_000
}

/** What the caller is told: "held until 07:00, quiet hours". */
export function quietText(q: QuietHours): string {
  return `held until ${q.end}, quiet hours`
}
