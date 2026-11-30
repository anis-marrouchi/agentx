// --- Settings › Voice (#2796) ---
//
// How the orb talks: the engine (classic turn by turn, Qwen Live full
// duplex, or Claude voice hands-free) and the voice that speaks classic answers (the Mac's or
// ElevenLabs). Reads and saves go through the daemon's one voice settings
// API (/voice/settings, voice-settings-api.ts), the one the Mac Voice
// window uses. The Qwen key goes to .env (POST …/voice/key) and is never
// read back: the pane only knows whether one is set.
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { apiFetch, apiGet } from "../api"
import { Button } from "../ui"
import { Choice, SETTINGS_API, TextField, WriteNote, useWrite } from "./fields"
import { Disclosure, ErrorLine, INPUT, PaneHeader, SettingsGroup, SettingsRow, SkeletonRows, ToneDot } from "./parts"
import { paneDef, rowDef } from "./panes"

const PANE = "voice"
const KEY = ["settings", "voice"] as const

interface VoiceView {
  general: {
    provider: "system" | "elevenlabs"
    engine: "classic" | "qwen" | "claude"
    qwen: { workspace: string; region: "ap-southeast-1" | "cn-beijing"; model: string; keySet: boolean }
  }
}

const ENGINES = [
  { value: "classic", label: "Classic, turn by turn" },
  { value: "qwen", label: "Qwen Live, full duplex" },
  { value: "claude", label: "Claude voice, hands-free" },
]
const PROVIDERS = [
  { value: "system", label: "Mac voices" },
  { value: "elevenlabs", label: "ElevenLabs" },
]
const REGIONS = [
  { value: "ap-southeast-1", label: "Singapore (ap-southeast-1)" },
  { value: "cn-beijing", label: "Beijing (cn-beijing)" },
]

export default function VoicePane() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<VoiceView>("/api/admin/voice/settings") })
  const w = useWrite(KEY)
  const g = q.data?.general
  const off = !g || w.busy
  const save = (general: Record<string, unknown>) => w.write("POST", "voice/settings", { general }, "Saved. The orb uses it from its next talk.")
  const qwenMissing = g?.engine === "qwen" && (!g.qwen.keySet || !g.qwen.workspace)

  return (
    <>
      <PaneHeader pane={paneDef(PANE)} />
      <div className="flex flex-col gap-8">
        {q.isPending ? <SkeletonRows /> : q.isError ? (
          <ErrorLine text={`Could not read the voice settings: ${(q.error as Error).message}`} onRetry={() => q.refetch()} />
        ) : g && <>
          <SettingsGroup pane={PANE} row="talk">
            <SettingsRow
              pane={PANE} row="vo-engine"
              control={<Choice label={rowDef(PANE, "vo-engine").label} value={g.engine} options={ENGINES} disabled={off} className="h-8 w-[220px]" onChange={(engine) => save({ engine })} />}
            />
            <SettingsRow
              pane={PANE} row="vo-provider"
              control={<Choice label={rowDef(PANE, "vo-provider").label} value={g.provider} options={PROVIDERS} disabled={off} className="h-8 w-[220px]" onChange={(provider) => save({ provider })} />}
            />
            {qwenMissing && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Qwen Live needs its key and workspace below. Until then the orb talks turn by turn.
              </p>
            )}
            {g.engine === "claude" && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Claude voice listens hands-free and answers with the agent itself, each sentence in the agent's ElevenLabs voice as soon as it is written. It needs ELEVENLABS_API_KEY on this node.
              </p>
            )}
            <WriteNote note={w.note} />
          </SettingsGroup>

          <SettingsGroup pane={PANE} row="qwen">
            <SettingsRow
              pane={PANE} row="qw-key"
              label={<span className="inline-flex items-center gap-2"><ToneDot tone={g.qwen.keySet ? "ok" : "warn"} />{rowDef(PANE, "qw-key").label}</span>}
              control={<KeyField keySet={g.qwen.keySet} disabled={off} onSave={(value) => w.write("POST", "voice/key", { value, replace: g.qwen.keySet }, "Key saved to .env.")} />}
            />
            <SettingsRow
              pane={PANE} row="qw-workspace"
              control={<TextField label={rowDef(PANE, "qw-workspace").label} value={g.qwen.workspace} placeholder="llm-… or ws-…" mono disabled={off} onCommit={(workspace) => save({ qwen: { workspace: workspace || null } })} />}
            />
            <SettingsRow
              pane={PANE} row="qw-region"
              control={<Choice label={rowDef(PANE, "qw-region").label} value={g.qwen.region} options={REGIONS} disabled={off} className="h-8 w-[220px]" onChange={(region) => save({ qwen: { region } })} />}
            />
            <SettingsRow pane={PANE} row="qw-test" control={<TestButton disabled={off || !g.qwen.keySet || !g.qwen.workspace} />} />
            <Disclosure id="qwen-advanced" label="Advanced">
              <SettingsRow
                pane={PANE} row="qw-model"
                control={<TextField label={rowDef(PANE, "qw-model").label} value={g.qwen.model} mono disabled={off} onCommit={(model) => save({ qwen: { model: model || null } })} />}
              />
            </Disclosure>
          </SettingsGroup>
        </>}
      </div>
    </>
  )
}

/** Opens a session with the saved settings and says whether it worked. */
function TestButton({ disabled }: { disabled: boolean }) {
  const [state, setState] = useState<{ busy?: boolean; ok?: boolean; text?: string }>({})
  const run = async () => {
    setState({ busy: true })
    try {
      const r = await apiFetch<{ ok: boolean; error?: string }>(SETTINGS_API + "voice/test", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })
      setState(r.ok ? { ok: true, text: "Connected" } : { ok: false, text: r.error ?? "Could not connect" })
    } catch (e) {
      setState({ ok: false, text: (e as Error).message })
    }
  }
  return <>
    {state.text && <span role="status" className={state.ok ? "text-[13px] text-muted-foreground" : "text-[13px] text-destructive"}>{state.text}</span>}
    <Button variant="outline" size="sm" disabled={disabled || state.busy} onClick={() => void run()}>{state.busy ? "Testing…" : "Test"}</Button>
  </>
}

/** A key is typed, saved, and never shown again. With one set, Replace
 *  opens the field. */
function KeyField({ keySet, disabled, onSave }: { keySet: boolean; disabled: boolean; onSave: (value: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(!keySet)
  const [text, setText] = useState("")
  if (!open) {
    return <>
      <span className="text-[13px] text-muted-foreground">Set</span>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>Replace</Button>
    </>
  }
  const submit = async () => {
    if (!text.trim()) return
    if (await onSave(text.trim())) { setText(""); setOpen(false) }
  }
  return <>
    <input
      type="password" value={text} onChange={(e) => setText(e.target.value)} aria-label="Qwen Live API key" placeholder="sk-…"
      autoComplete="off" spellCheck={false} disabled={disabled}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit() } else if (e.key === "Escape" && keySet) { e.preventDefault(); setText(""); setOpen(false) } }}
      className={`${INPUT} w-[200px] max-w-full font-mono`}
    />
    {keySet && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { setText(""); setOpen(false) }}>Cancel</Button>}
    <Button size="sm" disabled={disabled || !text.trim()} onClick={() => void submit()}>Save</Button>
  </>
}
