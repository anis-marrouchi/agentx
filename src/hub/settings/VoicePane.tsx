// --- Settings › Voice (#2796) ---
//
// How the orb talks: the engine and, for each voice job, the provider,
// model and voice (#2859, VoiceJobs.tsx), then the voice that speaks
// classic answers (the Mac's or ElevenLabs). Reads and saves go through
// the daemon's one voice settings API (/voice/settings,
// voice-settings-api.ts), the one the Mac Voice window uses. Keys go to
// .env (POST …/voice/provider-key, …/voice/key for Qwen) and are never
// read back: the pane only knows whether one is set.
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { apiFetch, apiGet } from "../api"
import { Button, Switch } from "../ui"
import { Choice, NumberField, SETTINGS_API, TextField, WriteNote, useWrite } from "./fields"
import { LanguageStt, type LanguageSttView } from "./LanguageStt"
import { Disclosure, ErrorLine, INPUT, PaneHeader, SettingsGroup, SettingsRow, SkeletonRows, ToneDot } from "./parts"
import { paneDef, rowDef } from "./panes"
import { TalkEffortRow, TalkModelRow } from "./TalkModel"
import { JobRows, type JobChoice, type ProviderView, type VoiceJob } from "./VoiceJobs"

const PANE = "voice"
const KEY = ["settings", "voice"] as const

interface VoiceView {
  general: {
    stt: "auto" | "elevenlabs" | "local"
    localStt: "whisper-cpp" | "parakeet"
    provider: "system" | "elevenlabs"
    /** For desktop apps before #3463; this page reads liveEngine. */
    engine: "classic" | "qwen" | "claude"
    liveEngine: "classic" | "qwen" | "claude" | "gemini" | "caption"
    /** How the phone's Chat talks (#3269); also on the phone's own Settings. */
    phoneMode?: "conversation" | "hold"
    /** The orb's words always shown, or only on hover (#3576). */
    orbTextAlways?: boolean
    /** Gemini Live sees the front window (#3693). */
    liveScreen?: boolean
    /** The folds (#3802); a daemon from before them sends none of these. */
    turnPause?: number
    quickPause?: number
    workEffort?: string
    /** The talk model (#3833): "" is the default. */
    talkModel?: string
    talkEffort?: string
    appleModel?: boolean
    appleModelAvailable?: boolean
    earlyAnswer?: boolean
    actWhileSpeaking?: boolean
    firstLine?: boolean
    spokenMaxChars?: number
    fallback?: "system" | "none"
    listener?: string
    pointer?: boolean
    qwen: { workspace: string; region: "ap-southeast-1" | "cn-beijing"; model: string; keySet: boolean }
    jobs: Record<VoiceJob, JobChoice>
  }
  providers: ProviderView[]
  /** Speech to text per language (#3908); an older daemon sends none. */
  languageStt?: LanguageSttView
}

const PROVIDERS = [
  { value: "system", label: "Mac voices" },
  { value: "elevenlabs", label: "ElevenLabs" },
]
const PHONE_MODES = [
  { value: "hold", label: "Hold to talk" },
  { value: "conversation", label: "Live conversation" },
]
const REGIONS = [
  { value: "ap-southeast-1", label: "Singapore (ap-southeast-1)" },
  { value: "cn-beijing", label: "Beijing (cn-beijing)" },
]
const EFFORTS = [
  { value: "", label: "Not set" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Maximum" },
]
const FALLBACKS = [
  { value: "system", label: "Use a Mac voice" },
  { value: "none", label: "Stay silent" },
]
/** voice.live.turnPauseMs' default: typing it clears the setting. */
const TURN_PAUSE = 2000
const range = (min: number, max: number) => (n: number) => Number.isInteger(n) && n >= min && n <= max ? null : `Use a whole number from ${min} to ${max}.`
/** Caption mode (#3668): an engine with no talking provider behind it. */
const CAPTION = { value: "caption", label: "Captions only" }

export default function VoicePane() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<VoiceView>("/api/admin/voice/settings"),
    refetchInterval: (q) => (q.state.data?.languageStt?.files.download?.running ? 1000 : false),
  })
  const w = useWrite(KEY)
  const g = q.data?.general
  const providers = q.data?.providers ?? []
  const off = !g || w.busy
  const save = (general: Record<string, unknown>) => w.write("POST", "voice/settings", { general }, "Saved. The orb uses it from its next talk.")
  // An open talk goes on: these are outside voice.live.
  const saveAnswers = (general: Record<string, unknown>) => w.write("POST", "voice/settings", { general }, "Saved. It applies from the next answer.")
  const saveTalk = (general: Record<string, unknown>) => w.write("POST", "voice/settings", { general }, "Saved. It applies from the next talk or lesson.")
  const toggle = (row: string, checked: boolean, onChange: (v: boolean) => void, disabled = off) => (
    <SettingsRow pane={PANE} row={row} control={<Switch checked={checked} disabled={disabled} aria-label={rowDef(PANE, row).label} onCheckedChange={onChange} />} />
  )
  const qwenMissing = g?.liveEngine === "qwen" && (!g.qwen.keySet || !g.qwen.workspace)
  // Gemini Live (#3449) is a live engine of its own, not the classic loop.
  const onGemini = g?.liveEngine === "gemini"
  // Caption mode wins over the saved live provider, so it is saved as the
  // engine; picking a provider again replaces it.
  const onCaption = g?.liveEngine === "caption"
  const geminiMissing = onGemini && !providers.find((p) => p.id === "gemini")?.keySet
  const job = (j: VoiceJob) => g && (
    <JobRows job={j} pick={g.jobs[j]} providers={providers} disabled={off} onSave={(pick) => save({ jobs: { [j]: pick } })} />
  )
  const talkModel = g?.talkModel !== undefined && <TalkModelRow value={g.talkModel} disabled={off} onSave={(talkModel) => void saveTalk({ talkModel })} />
  // Qwen keeps its own group; every other provider with a key is listed here.
  const keyed = providers.filter((p) => p.keyEnv && p.id !== "qwen")

  return (
    <>
      <PaneHeader pane={paneDef(PANE)} />
      <div className="flex flex-col gap-8">
        {q.isPending ? <SkeletonRows /> : q.isError ? (
          <ErrorLine text={`Could not read the voice settings: ${(q.error as Error).message}`} onRetry={() => q.refetch()} />
        ) : g && <>
          {/* data-mirage-*: docs marks, read by Mirage's marks runner to make this group's docs still and loop. */}
          <div data-mirage-shot="voice-talk">
          <SettingsGroup pane={PANE} row="talk">
            <JobRows
              job="live" pick={onCaption ? { provider: CAPTION.value, model: "", set: false } : g.jobs.live} providers={providers} more={[CAPTION]} disabled={off}
              onSave={(pick) => save(pick.provider === CAPTION.value ? { engine: CAPTION.value } : { jobs: { live: pick } })}
            />
            {onGemini && g.liveScreen !== undefined && (
              <SettingsRow
                pane={PANE} row="vo-live-screen"
                control={<Switch checked={g.liveScreen} disabled={off} aria-label={rowDef(PANE, "vo-live-screen").label} onCheckedChange={(liveScreen) => void save({ liveScreen })} />}
              />
            )}
            {g.liveEngine === "classic" && <>
              <SettingsRow pane={PANE} row="vo-classic-stt" control={
                <Choice label={rowDef(PANE, "vo-classic-stt").label}
                  value={g.stt === "local" ? g.localStt : g.stt}
                  options={[
                    { value: "auto", label: "Automatic" },
                    { value: "elevenlabs", label: "ElevenLabs" },
                    { value: "whisper-cpp", label: "Whisper on this Mac" },
                    { value: "parakeet", label: "Parakeet on this Mac" },
                  ]}
                  disabled={off} className="h-8 w-[220px]"
                  onChange={(value) => save(value === "whisper-cpp" || value === "parakeet"
                    ? { stt: "local", localStt: value } : { stt: value })} />
              } />
              <Disclosure id="whisper-setup" label="Set up Whisper on this Mac">
                <p className="py-2.5 text-xs text-muted-foreground">
                  On the Apple silicon Mac running the orb, install FFmpeg and whisper.cpp (brew install whisper-cpp ffmpeg).
                  The first run downloads the model. Then choose Whisper on this Mac and try a short question.
                  No API key is needed.{" "}
                  <a className="underline" href="https://github.com/anis-marrouchi/agentx/blob/main/docs/requirements.md#option-b-local-whisper" target="_blank" rel="noreferrer">Installation steps and test command</a>
                </p>
              </Disclosure>
            </>}
            {(g.liveEngine === "claude" || onCaption) && job("stt")}
            {g.liveEngine === "claude" && job("tts")}
            {/* It is what Captions only runs on; elsewhere it is in the fold. */}
            {onCaption && talkModel}
            <div data-mirage-step="3" data-mirage-label={rowDef(PANE, "vo-provider").label}>
              <SettingsRow
                pane={PANE} row="vo-provider"
                control={<Choice label={rowDef(PANE, "vo-provider").label} value={g.provider} options={PROVIDERS} disabled={off} className="h-8 w-[220px]" onChange={(provider) => save({ provider })} />}
              />
            </div>
            {g.phoneMode !== undefined && (
              <SettingsRow
                pane={PANE} row="vo-phone-mode"
                control={<Choice label={rowDef(PANE, "vo-phone-mode").label} value={g.phoneMode} options={PHONE_MODES} disabled={off} className="h-8 w-[220px]" onChange={(phoneMode) => save({ phoneMode })} />}
              />
            )}
            {g.orbTextAlways !== undefined && (
              <SettingsRow
                pane={PANE} row="vo-orb-text"
                control={<Switch checked={g.orbTextAlways} disabled={off} aria-label={rowDef(PANE, "vo-orb-text").label}
                  onCheckedChange={(orbTextAlways) => void w.write("POST", "voice/settings", { general: { orbTextAlways } }, "Saved. The orb follows it within a few seconds.")} />}
              />
            )}
            {g.quickPause !== undefined && (
              <Disclosure id="talk-more" label="More talk settings">
                <p className="py-2.5 text-xs text-muted-foreground">These apply from your next talk, no restart. Changing one ends an open live talk, except the talk model and its effort.</p>
                {!onCaption && talkModel}
                {g.talkEffort !== undefined && <TalkEffortRow value={g.talkEffort} model={g.talkModel ?? ""} disabled={off} onSave={(talkEffort) => void saveTalk({ talkEffort })} />}
                <SettingsRow pane={PANE} row="vo-turn-pause" control={
                  <NumberField label={rowDef(PANE, "vo-turn-pause").label} value={g.turnPause} unit="ms" check={range(800, 5000)} disabled={off}
                    onCommit={(n) => void save({ turnPause: n === TURN_PAUSE ? null : n })} />
                } />
                <SettingsRow pane={PANE} row="vo-quick-pause" control={
                  <NumberField label={rowDef(PANE, "vo-quick-pause").label} value={g.quickPause} unit="ms" check={range(0, 400)} disabled={off}
                    onCommit={(quickPause) => void save({ quickPause })} />
                } />
                {g.earlyAnswer !== undefined && toggle("vo-early-answer", g.earlyAnswer, (earlyAnswer) => void save({ earlyAnswer }), off)}
                {g.actWhileSpeaking !== undefined && toggle("vo-act-while-speaking", g.actWhileSpeaking, (actWhileSpeaking) => void save({ actWhileSpeaking }), off)}
                <SettingsRow pane={PANE} row="vo-work-effort" control={
                  <Choice label={rowDef(PANE, "vo-work-effort").label} value={g.workEffort ?? ""} options={EFFORTS} disabled={off} className="h-8 w-[220px]"
                    onChange={(workEffort) => save({ workEffort: workEffort || null })} />
                } />
                {/* Without the model it cannot be turned on, only off. */}
                {toggle("vo-apple-model", !!g.appleModel, (appleModel) => void save({ appleModel }), off || (!g.appleModelAvailable && !g.appleModel))}
                {!g.appleModelAvailable && (
                  <p role="status" className="py-2.5 text-xs text-muted-foreground">
                    Not available on this computer: Apple's on-device model is not ready. It needs a Mac with Apple Intelligence turned on.
                  </p>
                )}
              </Disclosure>
            )}
            {q.data.languageStt && <LanguageStt view={q.data.languageStt} disabled={off} run={w.run} />}
            {g.firstLine !== undefined && (
              <Disclosure id="talk-answers" label="Spoken answers">
                <p className="py-2.5 text-xs text-muted-foreground">These apply from the next answer or lesson. Only First sentence early needs a restart, for agents that are already running.</p>
                {toggle("vo-first-line", g.firstLine, (firstLine) => void saveAnswers({ firstLine }))}
                <SettingsRow pane={PANE} row="vo-spoken-max" control={
                  <NumberField label={rowDef(PANE, "vo-spoken-max").label} value={g.spokenMaxChars} unit="characters" check={range(300, 1500)} disabled={off}
                    onCommit={(spokenMaxChars) => void saveAnswers({ spokenMaxChars })} />
                } />
                <SettingsRow pane={PANE} row="vo-fallback" control={
                  <Choice label={rowDef(PANE, "vo-fallback").label} value={g.fallback ?? "system"} options={FALLBACKS} disabled={off} className="h-8 w-[220px]"
                    onChange={(fallback) => saveAnswers({ fallback })} />
                } />
                <SettingsRow pane={PANE} row="vo-listener" control={
                  <TextField label={rowDef(PANE, "vo-listener").label} value={g.listener ?? ""} placeholder="the user" disabled={off} onCommit={(listener) => void saveAnswers({ listener: listener || null })} />
                } />
                {toggle("vo-pointer", !!g.pointer, (pointer) => void saveAnswers({ pointer }))}
              </Disclosure>
            )}
            {qwenMissing && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Qwen Live needs its key and workspace below. Until then the orb talks turn by turn.
              </p>
            )}
            {geminiMissing && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Gemini Live needs its key below. Until then the orb talks turn by turn.
              </p>
            )}
            {g.liveEngine === "claude" && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Agent voice listens hands-free and answers with the agent itself, each sentence spoken as soon as it is written.
              </p>
            )}
            {onCaption && (
              <p role="status" className="py-2.5 text-xs text-muted-foreground">
                Your words become screen actions, shown as text with no spoken reply. Send, delete, pay and post wait for your yes.
              </p>
            )}
            <WriteNote note={w.note} />
          </SettingsGroup>
          </div>

          <SettingsGroup pane={PANE} row="keys">
            {keyed.map((p) => (
              <SettingsRow
                key={p.id} pane={PANE} row={`key-${p.id}`}
                label={<span className="inline-flex items-center gap-2"><ToneDot tone={p.keySet ? "ok" : "warn"} />{rowDef(PANE, `key-${p.id}`).label}</span>}
                control={<KeyField label={`${p.label} API key`} keySet={!!p.keySet} disabled={off} onSave={(value) => w.write("POST", "voice/provider-key", { provider: p.id, value, replace: p.keySet }, "Key saved to .env.")} />}
              />
            ))}
          </SettingsGroup>

          <SettingsGroup pane={PANE} row="qwen">
            <SettingsRow
              pane={PANE} row="qw-key"
              label={<span className="inline-flex items-center gap-2"><ToneDot tone={g.qwen.keySet ? "ok" : "warn"} />{rowDef(PANE, "qw-key").label}</span>}
              control={<KeyField label="Qwen Live API key" keySet={g.qwen.keySet} disabled={off} onSave={(value) => w.write("POST", "voice/key", { value, replace: g.qwen.keySet }, "Key saved to .env.")} />}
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
function KeyField({ label, keySet, disabled, onSave }: { label: string; keySet: boolean; disabled: boolean; onSave: (value: string) => Promise<boolean> }) {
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
      type="password" value={text} onChange={(e) => setText(e.target.value)} aria-label={label} placeholder="Paste the key"
      autoComplete="off" spellCheck={false} disabled={disabled}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submit() } else if (e.key === "Escape" && keySet) { e.preventDefault(); setText(""); setOpen(false) } }}
      className={`${INPUT} w-[200px] max-w-full font-mono`}
    />
    {keySet && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { setText(""); setOpen(false) }}>Cancel</Button>}
    <Button size="sm" disabled={disabled || !text.trim()} onClick={() => void submit()}>Save</Button>
  </>
}
