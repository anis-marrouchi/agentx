// UsageMeter (#2755): each usage window's share used, then a dashed forecast
// to its reset at the pace so far, so "will we hit the limit, and when" is
// answered before it happens. Ideas from token-budget and rate-limit views
// (orca-design advanced-components.md, example 3); our own code.
import { cn } from "../cn"
import { Button } from "../button"
import { DataView } from "./frame"
import { clock, pct, stamp } from "./format"
import type { UsageWindowPart } from "./types"

const HOUR = 3_600_000

/** At the pace so far, where the window ends: the share used at the reset,
 *  and when it is full if that comes first. The pace is the burn measured
 *  from the last hours of readings when the daemon has one (#3137), else the
 *  average since the window began; that one not before 5% of the window has
 *  passed: the pace is not known yet. */
export function usageForecast(w: Pick<UsageWindowPart, "used" | "startAt" | "resetsAt" | "burnPerHour">, now: number): { atReset: number; fullAt: number | null; perHour: number; measured: boolean } | null {
  const span = w.resetsAt - w.startAt
  const gone = now - w.startAt
  if (span <= 0 || now >= w.resetsAt) return null
  const measured = w.burnPerHour !== undefined
  if (!measured && gone < span * 0.05) return null
  const perMs = measured ? w.burnPerHour! / 100 / HOUR : w.used / gone
  const atReset = w.used + perMs * (w.resetsAt - now)
  const fullAt = perMs > 0 && atReset >= 1 ? now + (1 - w.used) / perMs : null
  return { atReset, fullAt, perHour: perMs * HOUR * 100, measured }
}

/** "How this is worked out", folded under a row (progressive disclosure). */
function PaceDetails({ f }: { f: NonNullable<ReturnType<typeof usageForecast>> }) {
  const rate = Math.round(f.perHour * 10) / 10 + " points of the window an hour"
  return (
    <details data-slot="usage-meter-details" className="text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer select-none">How this is worked out</summary>
      <p className="mt-1 [overflow-wrap:anywhere]">
        {f.measured
          ? "Measured from this account's readings of the last three hours: " + rate + "."
          : "The average since the window began: " + rate + ". A measured pace shows once there are 15 minutes of readings."}
      </p>
    </details>
  )
}

const when = (ms: number, now: number) => (new Date(ms).toDateString() === new Date(now).toDateString() ? clock(ms) : stamp(ms))

export function UsageMeter({ windows, now, title = "Will we hit a limit", onSwitch, onSignIn, className }: {
  windows: UsageWindowPart[]
  now: number
  title?: string
  /** Shown on a window the pace fills before its reset (the limit switch). */
  onSwitch?: (id: string) => void
  onSignIn?: (id: string) => void
  className?: string
}) {
  const rows = windows.map((w) => ({ w, f: w.signedOut ? null : usageForecast(w, now) }))
  const ahead = (r: (typeof rows)[number]) => r.f?.atReset ?? r.w.used
  const closest = rows.filter((r) => !r.w.signedOut).reduce<(typeof rows)[number] | null>((m, r) => (!m || ahead(r) > ahead(m) ? r : m), null)
  const full = rows.find((r) => r.f?.fullAt)
  const summary = full
    ? { text: full.w.label + " is full at " + when(full.f!.fullAt!, now) + " at this pace, before it resets at " + when(full.w.resetsAt, now), tone: "warn" as const }
    : { text: closest ? "No limit at this pace. Closest: " + closest.w.label + ", " + pct(ahead(closest)) + " at its reset" : "No usage read yet" }
  const table = {
    columns: ["Window", "Used", "At reset, at this pace", "Resets"],
    rows: rows.map(({ w, f }) => ({ key: w.id, cells: w.signedOut ? [w.label, "Signed out", "-", "-"] : [w.label, pct(w.used), f ? pct(Math.min(1, f.atReset)) + (f.fullAt ? ", full at " + when(f.fullAt, now) : "") : "-", stamp(w.resetsAt)] })),
  }
  return (
    <DataView name="usage-meter" title={title} summary={summary.text} tone={summary.tone} table={table} className={className}>
      <ul className="flex flex-col gap-4">
        {rows.map(({ w, f }) => {
          const hot = !!f?.fullAt
          const forecastTo = f ? Math.min(1, f.atReset) : w.used
          return (
            <li key={w.id} data-slot="usage-meter-row" data-state={w.signedOut ? "signed-out" : hot ? "full-before-reset" : "ok"} className="flex flex-col gap-1.5">
              <span className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate">{w.label}</span>
                {w.active && <span className="rounded-sm bg-muted px-1.5 py-px text-[11px] text-muted-foreground">In use</span>}
                {rows.length > 1 && closest?.w === w && <span className="rounded-sm bg-muted px-1.5 py-px text-[11px]">Closest to its limit</span>}
                {!w.signedOut && <span className="tabular-nums text-muted-foreground">{pct(w.used)}</span>}
              </span>
              {w.signedOut ? (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex-1">Signed out, so its use cannot be read.</span>
                  {onSignIn && <Button size="xs" variant="outline" onClick={() => onSignIn(w.id)}>Sign in</Button>}
                </span>
              ) : (
                <>
                  <span className="relative h-2 overflow-hidden rounded-full bg-muted" role="img"
                    aria-label={w.label + ": " + pct(w.used) + " used" + (f ? ", " + pct(forecastTo) + " at the reset at this pace" : "")}>
                    <span className={cn("absolute inset-y-0 left-0 rounded-full", hot ? "bg-warn" : "bg-foreground/60")} style={{ width: w.used * 100 + "%" }} />
                    {f && forecastTo > w.used && (
                      <span data-slot="usage-meter-forecast" className={cn("absolute inset-y-0 rounded-r-full border border-l-0 border-dashed", hot ? "border-warn bg-warn/15" : "border-foreground/40")}
                        style={{ left: w.used * 100 + "%", width: (forecastTo - w.used) * 100 + "%" }} />
                    )}
                  </span>
                  <span className={cn("flex items-center gap-2 text-xs text-muted-foreground", hot && "text-warn-ink")}>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {f ? (hot ? "At this pace it is full at " + when(f.fullAt!, now) + ", before the reset at " + when(w.resetsAt, now) + "." : "At this pace " + pct(f.atReset) + " at the reset, " + when(w.resetsAt, now) + ".") : "Resets " + when(w.resetsAt, now) + ". Too early to tell the pace."}
                    </span>
                    {hot && onSwitch && <Button size="xs" variant="outline" onClick={() => onSwitch(w.id)}>Switch account</Button>}
                  </span>
                  {f && <PaceDetails f={f} />}
                </>
              )}
            </li>
          )
        })}
      </ul>
    </DataView>
  )
}
