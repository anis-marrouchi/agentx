// --- Settings › Voice: the talk model and its effort (#3833) ---
//
// The model that plans Captions only actions and lessons and writes spoken
// lines. The list comes from Claude Code through the daemon
// (GET /voice/talk-models), so a new Opus, Sonnet or Haiku shows by itself.
import { useQuery } from "@tanstack/react-query"
import { apiGet } from "../api"
import { Button } from "../ui"
import { Choice } from "./fields"
import { SettingsRow } from "./parts"
import { rowDef } from "./panes"

interface TalkModelList {
  models: { id: string; label: string; effort: boolean }[]
  fallback: { label: string; effort: boolean }
}

const PANE = "voice"
const EFFORTS = [
  { value: "", label: "Default (Medium)" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Maximum" },
]
const NAMES: Record<string, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" }
const note = "py-2.5 text-xs text-muted-foreground"

const useList = () => useQuery({
  queryKey: ["voice-talk-models"],
  queryFn: () => apiGet<TalkModelList>("/api/admin/voice/talk-models"),
  staleTime: 5 * 60_000,
  retry: false,
})

export function TalkModelRow({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (talkModel: string | null) => void }) {
  const q = useList()
  const models = q.data?.models ?? []
  const name = NAMES[value] ?? value
  const missing = !!value && !models.some((m) => m.id === value)
  return <>
    <SettingsRow pane={PANE} row="vo-talk-model" control={
      <Choice label={rowDef(PANE, "vo-talk-model").label} value={value} disabled={disabled} className="h-8 w-[220px]"
        options={[
          { value: "", label: q.data ? `Default (${q.data.fallback.label})` : "Default" },
          ...models.map((m) => ({ value: m.id, label: m.label })),
          ...(missing ? [{ value, label: name }] : []),
        ]}
        onChange={(model) => onSave(model || null)} />
    } />
    {q.isError && (
      <div role="status" className={`flex flex-wrap items-center justify-between gap-2 ${note}`}>
        Could not read the model list from Claude Code. Your saved choice keeps working.
        <Button variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>Try again</Button>
      </div>
    )}
    {q.data && missing && <p role="status" className={note}>Claude Code no longer offers {name}. {q.data.fallback.label} is used until you pick another.</p>}
  </>
}

export function TalkEffortRow({ value, model, disabled, onSave }: { value: string; model: string; disabled: boolean; onSave: (talkEffort: string | null) => void }) {
  const { data } = useList()
  const runs = data && (data.models.find((m) => m.id === model) ?? data.fallback)
  return <>
    <SettingsRow pane={PANE} row="vo-talk-effort" control={
      <Choice label={rowDef(PANE, "vo-talk-effort").label} value={value} options={EFFORTS} disabled={disabled} className="h-8 w-[220px]" onChange={(effort) => onSave(effort || null)} />
    } />
    {runs && !runs.effort && <p role="status" className={note}>{runs.label} has no effort level. This applies once you pick a model that has one.</p>}
  </>
}
