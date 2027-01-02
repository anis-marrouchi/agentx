// Settings › Voice, Orb and Lumen (#3962): the switches of the app's menu. The
// values are Lumen's and the app's own (voice-switches.ts): read again every
// few seconds, so a click in the menu shows here too.
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import type { VoiceSwitchesView } from "../../daemon/voice-switches"
import { apiGet } from "../api"
import { Button, Switch } from "../ui"
import { settingsHash } from "./address"
import { WriteNote, useWrite } from "./fields"
import { ErrorLine, SettingsGroup, SettingsRow, SkeletonRows, ToneDot } from "./parts"
import { rowDef } from "./panes"

const PANE = "voice"
const KEY = ["settings", "voice-switches"]
const REFRESH_MS = 4_000

function SwitchRow({ row, checked, disabled, notice, onChange }: {
  row: string; checked: boolean; disabled: boolean; notice?: ReactNode; onChange: (v: boolean) => void
}) {
  const def = rowDef(PANE, row)
  return (
    <SettingsRow
      pane={PANE} row={row}
      help={<>{def.help}{notice && <span data-slot="switch-notice" className="mt-1 block text-warn-ink"><ToneDot tone="warn" />{notice}</span>}</>}
      control={<Switch checked={checked} disabled={disabled || !!notice} aria-label={def.label} onCheckedChange={onChange} />}
    />
  )
}

export function OrbLumen() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<VoiceSwitchesView>("/api/admin/voice/switches"), refetchInterval: REFRESH_MS })
  const w = useWrite(KEY)
  if (q.data && !q.data.mac) return null
  const set = (change: Record<string, boolean>, done: string) => void w.write("POST", "voice/switches", change, done)
  const body = (v: VoiceSwitchesView) => {
    const { lumen, orb } = v
    const closed = lumen.running ? undefined : lumen.installed ? "Lumen is not running. Open it to change this." : "Lumen is not installed on this Mac."
    const still = !orb.running ? "The AgentX app is not running. Open it to change this."
      : !orb.decision ? <>Does nothing yet: the decision behind it is off. <Button asChild variant="link" size="sm" className="h-auto p-0 text-[12.5px]"><a href={settingsHash("decisions", "seat-orb-side")}>Open Decisions</a></Button></>
        : undefined
    return <>
      <SwitchRow row="ol-answers" checked={lumen.on} disabled={w.busy} notice={closed}
        onChange={(on) => set({ on }, on ? "Saved. The next answer shows in Lumen." : "Saved. Answers no longer show in Lumen.")} />
      {(closed || lumen.on) && (
        <SwitchRow row="ol-opens" checked={lumen.opens} disabled={w.busy} notice={closed}
          onChange={(opens) => set({ opens }, "Saved. It applies from the next answer.")} />
      )}
      <SwitchRow row="ol-side" checked={orb.side} disabled={w.busy} notice={still}
        onChange={(orbSide) => set({ orbSide }, "Saved. The orb follows it now.")} />
      <WriteNote note={w.note} />
    </>
  }
  return (
    <SettingsGroup pane={PANE} row="orb-lumen">
      {q.data ? body(q.data) : q.isError
        ? <ErrorLine text={`Could not read the switches: ${(q.error as Error).message}`} onRetry={() => q.refetch()} />
        : <SkeletonRows />}
    </SettingsGroup>
  )
}
