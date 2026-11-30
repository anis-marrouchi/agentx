// Words for times and amounts in the data views: local clock times, short
// spans, and a full stamp for tooltips (C17).

const two = (n: number) => String(n).padStart(2, "0")

/** "14:05", local time. */
export const clock = (ms: number) => { const d = new Date(ms); return two(d.getHours()) + ":" + two(d.getMinutes()) }

/** "Mon 30 Nov 14:05", local time: the full stamp for a tooltip. */
export const stamp = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "")

/** "Mon 30": a day on an axis. */
export const dayLabel = (day: string) => new Date(day + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })

/** "610 ms", "4.9 s", "42 m", "2 h 5 m", "3 d 4 h". */
export function span(ms: number): string {
  if (ms < 1000) return Math.round(ms) + " ms"
  if (ms < 60_000) return (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) + " s"
  const m = Math.round(ms / 60_000)
  if (m < 60) return m + " m"
  const h = Math.floor(m / 60)
  if (h < 24) return h + " h" + (m % 60 ? " " + (m % 60) + " m" : "")
  return Math.floor(h / 24) + " d" + (h % 24 ? " " + (h % 24) + " h" : "")
}

/** "42%". */
export const pct = (share: number) => Math.round(share * 100) + "%"
