// --- Settings › Decisions (#3962) ---
//
// The small choices AgentX makes with an outside service: who answers, what
// each one sends, and Off, Watch only or On. The texts come from
// src/decisions/catalogue.ts; the values and every refusal come from the
// daemon (/decisions/settings), which reloads after a save, so a change
// works at once. Keys go to .env (POST decisions/key) and are never read back.
import { useQuery } from "@tanstack/react-query"
import { useState, type ReactNode } from "react"
import { DECISIONS, DECISION_GROUPS, NO_SECOND, type DecisionDef } from "../../decisions/catalogue"
import type { DecisionSeatView, DecisionsView, DecisionServiceView } from "../../daemon/decisions-settings"
import { apiGet } from "../api"
import { Button, Switch } from "../ui"
import { Choice, KeyField, Segmented, TestButton, WriteNote, useWrite } from "./fields"
import { Disclosure, ErrorLine, PaneHeader, SettingsGroup, SettingsRow, SkeletonRows, ToneDot } from "./parts"
import { paneDef, rowDef } from "./panes"
import { TALK_SHOWN } from "./rows/decisions"

const PANE = "decisions"
const KEY = ["settings", "decisions"] as const
const MODES = [{ value: "off", label: "Off" }, { value: "shadow", label: "Watch only" }, { value: "active", label: "On" }] as const

export default function DecisionsPane() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<DecisionsView>("/api/admin/decisions/settings") })
  return (
    <>
      <PaneHeader pane={paneDef(PANE)} />
      {q.isPending ? <SkeletonRows />
        : !q.data ? <ErrorLine text={`Could not read the decision settings: ${(q.error as Error | null)?.message ?? "no answer"}`} onRetry={() => void q.refetch()} />
        : <Groups view={q.data} />}
    </>
  )
}

function Groups({ view }: { view: DecisionsView }) {
  const w = useWrite(KEY)
  const rows = (defs: readonly DecisionDef[]) => defs.map((def) => {
    const seat = view.seats.find((s) => s.seat === def.seat)
    return seat && <SeatRow key={def.seat} def={def} seat={seat} services={view.services} />
  })
  // The environment AgentX was started with wins over the main switch.
  const pinnedOn = DECISIONS.filter((d) => view.seats.some((s) => s.seat === d.seat && s.pinned && s.mode !== "off"))
  const [open, ...folded] = DECISION_GROUPS.map((g) => ({ ...g, defs: DECISIONS.filter((d) => d.group === g.id) }))
  return (
    <div className="flex flex-col gap-8">
      <SettingsGroup pane={PANE} title="On or off" help={<><strong className="font-semibold text-foreground">Watch only</strong>, in the rows below: the service is asked so you can compare, but nothing changes. It still sends the words.</>}>
        <SettingsRow pane={PANE} row="dec-on" control={<Switch checked={view.enabled} disabled={w.busy} onCheckedChange={(enabled) => void w.write("POST", "decisions/settings", { enabled }, "Saved")} aria-label={rowDef(PANE, "dec-on").label} />} />
        {!view.enabled && pinnedOn.length > 0 && (
          <p data-slot="still-runs" className="py-2.5 text-xs text-warn-ink">
            Still runs: {pinnedOn.map((d) => d.label).join(", ")}. This is set where AgentX is started, so it cannot be stopped here.
          </p>
        )}
        <WriteNote note={w.note} />
      </SettingsGroup>
      <SettingsGroup pane={PANE} title="Services" help="Who answers. A service without a key gets nothing.">
        {view.services.filter((s) => s.id in SERVICE_ROWS).map((s) => <ServiceRow key={s.id} service={s} />)}
      </SettingsGroup>
      <SettingsGroup pane={PANE} title={open!.label} help={open!.help}>
        {rows(open!.defs.slice(0, TALK_SHOWN))}
        <Disclosure id="dec-talk-more" variant="more" label={`Show ${open!.defs.length - TALK_SHOWN} more`}>
          {rows(open!.defs.slice(TALK_SHOWN))}
        </Disclosure>
      </SettingsGroup>
      <div className="flex flex-col gap-3">
        {folded.map((g) => (
          <Disclosure key={g.id} id={`dec-${g.id}`} variant="group" label={g.label} help={g.help} count={counts(g.defs, view)}>
            {rows(g.defs)}
          </Disclosure>
        ))}
      </div>
    </div>
  )
}

/** "1 on, 5 watch only, 1 off": a closed fold says what is inside. */
function counts(defs: readonly DecisionDef[], view: DecisionsView): string {
  const modes = defs.map((d) => view.seats.find((s) => s.seat === d.seat)?.mode ?? "off")
  return MODES.slice().reverse()
    .map((m) => ({ n: modes.filter((x) => x === m.value).length, label: m.label.toLowerCase() }))
    .filter((c) => c.n > 0).map((c) => `${c.n} ${c.label}`).join(", ")
}

const SERVICE_ROWS: Record<string, true> = { jev: true, typesafe: true, local: true }

function ServiceRow({ service }: { service: DecisionServiceView }) {
  const w = useWrite(KEY)
  const { id, label, needsKey, keySet } = service
  return (
    <div>
      <SettingsRow
        pane={PANE} row={`svc-${id}`}
        label={<span className="inline-flex items-center"><ToneDot tone={keySet ? "ok" : "warn"} />{label}</span>}
        help={needsKey && !keySet ? `No key yet. Nothing is sent to ${label}.` : undefined}
        control={needsKey ? <>
          {keySet && <TestButton path="decisions/test" body={{ service: id }} label={`Test ${label}`} />}
          <KeyField key={String(keySet)} label={`${label} key`} keySet={keySet} disabled={w.busy} onSave={(value) => w.write("POST", "decisions/key", { service: id, value, replace: keySet }, "Key saved.")} />
        </> : <span className="text-[13px] text-muted-foreground">{keySet ? "Ready" : "Not available"}</span>}
      />
      <WriteNote note={w.note} />
    </div>
  )
}

/** One choice: what it does, what it sends and to whom, and its switch. */
function SeatRow({ def, seat, services }: { def: DecisionDef; seat: DecisionSeatView; services: readonly DecisionServiceView[] }) {
  const w = useWrite(KEY)
  const save = (patch: Record<string, unknown>) => void w.write("POST", "decisions/settings", { seat: def.seat, ...patch }, "Saved")
  const service = (id: string | null) => services.find((s) => s.id === id)
  const first = service(seat.first), second = service(seat.second)
  const usable = def.sends === null || !!first?.keySet || !!second?.keySet
  const options = services.map((s) => ({ value: s.id, label: s.label }))
  return (
    <div>
      <SettingsRow
        pane={PANE} row={`seat-${def.seat}`} layout="top"
        help={<span className="flex flex-col gap-1">
          <span>{def.help}</span>
          {def.sends === null ? <span>Sends nothing. Runs on this Mac.</span> : <>
            <span>
              <span className="font-medium text-foreground">Sends to {first?.label ?? seat.first}{second ? `, then ${second.label} if needed` : ""}:</span> {def.sends}
              {def.seat === "orb-side" && " Nothing is sent while it is Off."}
            </span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <Labelled text="Service">
                <Choice label={`Service for ${def.label}`} value={seat.first} options={options} disabled={w.busy} className="h-8 w-auto gap-1.5" onChange={(v) => save({ service: v })} />
              </Labelled>
              <Labelled text="Second choice">
                <Choice label={`Second choice for ${def.label}`} value={seat.second ?? NO_SECOND} disabled={w.busy} className="h-8 w-auto gap-1.5"
                  options={[{ value: NO_SECOND, label: "None" }, ...options.filter((o) => o.value !== seat.first)]} onChange={(v) => save({ second: v })} />
              </Labelled>
            </span>
          </>}
          <SeatNotice def={def} seat={seat} first={first} second={second} usable={usable} />
        </span>}
        control={<Segmented
          label={def.label} value={seat.mode} disabled={w.busy || seat.pinned}
          options={MODES.map((m) => ({ ...m, disabled: m.value !== "off" && (!usable || (m.value === "active" && !!def.watchOnly)) }))}
          onChange={(mode) => save({ mode })}
        />}
      />
      <WriteNote note={w.note} />
    </div>
  )
}

const Labelled = ({ text, children }: { text: string; children: ReactNode }) => <span className="inline-flex items-center gap-2">{text}{children}</span>

/** The one line that matters most now: why it cannot run, or who stands in. */
function SeatNotice({ def, seat, first, second, usable }: { def: DecisionDef; seat: DecisionSeatView; first?: DecisionServiceView; second?: DecisionServiceView; usable: boolean }) {
  const warn = (text: ReactNode) => <span data-slot="seat-notice" className="text-warn-ink">{text}</span>
  if (seat.pinned) return <span data-slot="seat-notice">Set where AgentX is started, so it cannot be changed here.</span>
  if (!usable) {
    if (!first?.needsKey) return warn(`${first?.label ?? seat.first} cannot answer now. Pick another service.`)
    return warn(<>Needs the {first.label} key. <Button variant="link" size="sm" className="h-auto p-0 text-[12.5px]" onClick={() => toKey(first.id)}>Add the key</Button></>)
  }
  if (def.sends !== null && !first?.keySet) return warn(`No ${first?.label ?? seat.first} key yet, so ${second?.label} answers.`)
  if (seat.lacks && seat.mode === "active" && def.needs) return warn(def.needs.text)
  if (def.sends !== null && second && !second.keySet) return <span data-slot="seat-notice">{second.label} has no key yet, so it is skipped.</span>
  return null
}

/** To the service's key field, higher on this page. */
function toKey(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-row="svc-${id}"]`)
  row?.scrollIntoView({ block: "center" })
  row?.querySelector("input")?.focus({ preventScroll: true })
}
