/**
 * Live voice computer use latency (#3382): how long from the end of a
 * spoken request to the first action on screen, and how long each step takes.
 *
 * The real lesson loop (LiveTeach) and the real planner (a warm `claude -p`
 * on the talk model, or AGENTX_TALK_BACKEND=api) drive three small fake
 * apps, so nothing is pressed on this Mac's screen and runs are repeatable:
 *
 *   search   Safari: search the web for the weather in Tunis
 *   form     a contact form: fill name, email and message
 *   message  Messages: send Sam "I'm on my way" (Send asks first)
 *
 * The parts that are not the model are simulated with the costs measured
 * or noted in the code: a screen read 100 ms (live-teach.ts), an action
 * 400 ms (the helper's 0.3 s point hold plus its 0.1 s click settle), and
 * speech 400 ms to start plus 65 ms per character (~15 characters a second).
 * When the safety gate asks before a send, delete, pay or post, the
 * listener says "yes" 300 ms after the question has finished playing.
 * AGENTX_DECISION_SEAT_SCREEN_DONE=active turns the done check on.
 *
 *   pnpm bench:voice                 # all three tasks, 3 runs each
 *   pnpm bench:voice --task form --runs 1
 *   pnpm bench:voice --json          # one JSON line per run
 *   pnpm bench:voice --verbose       # every lesson event, with its time
 *   pnpm bench:voice --warm          # the planner started 2.5 s before the
 *                                    # request ends, as the daemon now does
 *                                    # while the presence seat decides
 *
 * Costs a few Haiku calls per run.
 */
import { LiveTeach, teachSystemPrompt, type ScreenView, type TeachDeps } from "../src/voice/live-teach"
import { NO_POINTER } from "../src/voice/presence"
import { createLineModel } from "../src/voice/talk-model"

const READ_MS = 100
const ACT_MS = 400
const speakMs = (text: string) => 400 + 65 * text.length
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Control = { id: number; role: string; label: string; value?: string | null }
interface FakeApp {
  app: string
  window(): string
  controls(): Control[]
  /** What pressing, typing or keys do; returns true when the goal is met. */
  act(step: Parameters<TeachDeps["act"]>[0], label?: string): void
  done(): boolean
}

function search(): FakeApp {
  let query = "", results = false
  return {
    app: "Safari",
    window: () => (results ? `${query} - Search` : "Start Page"),
    controls: () => [
      { id: 1, role: "AXButton", label: "Back" },
      { id: 2, role: "AXTextField", label: "Smart Search Field", value: query || null },
      { id: 3, role: "AXButton", label: "Reload" },
      { id: 4, role: "AXButton", label: "Share" },
      ...(results ? [{ id: 5, role: "AXLink", label: "Weather in Tunis - 18°C, clear" }] : [{ id: 5, role: "AXStaticText", label: "Favourites" }]),
    ],
    act: (s) => {
      if (s.action === "type") query = s.text ?? ""
      if (s.action === "key" && /return|enter/i.test(s.keys) && query) results = true
      if (s.action === "type" && /\n$/.test(s.text ?? "")) results = true
    },
    done: () => results && /weather/i.test(query),
  }
}

function form(): FakeApp {
  const v: Record<string, string> = { Name: "", Email: "", Message: "" }
  let sent = false
  return {
    app: "Safari",
    window: () => (sent ? "Thanks" : "Contact us"),
    controls: () => sent ? [{ id: 1, role: "AXStaticText", label: "Thanks, we got your message" }] : [
      { id: 1, role: "AXTextField", label: "Name", value: v.Name || null },
      { id: 2, role: "AXTextField", label: "Email", value: v.Email || null },
      { id: 3, role: "AXTextArea", label: "Message", value: v.Message || null },
      { id: 4, role: "AXButton", label: "Submit" },
    ],
    act: (s, label) => {
      if (s.action === "type" && label && label in v) v[label] = s.text ?? ""
      if (s.action === "click" && label === "Submit") sent = true
    },
    done: () => !!(v.Name && v.Email && v.Message),
  }
}

function message(): FakeApp {
  let draft = "", sent = false
  return {
    app: "Messages",
    window: () => "Sam",
    controls: () => [
      { id: 1, role: "AXStaticText", label: "Sam" },
      { id: 2, role: "AXStaticText", label: sent ? `Me: ${draft}` : "Sam: are you coming?" },
      { id: 3, role: "AXTextField", label: "iMessage", value: sent ? null : draft || null },
      { id: 4, role: "AXButton", label: "Send" },
    ],
    act: (s, label) => {
      if (s.action === "type" && label === "iMessage") draft = s.text ?? ""
      if ((s.action === "click" && label === "Send") || (s.action === "key" && /return|enter/i.test(s.keys))) sent = !!draft
    },
    done: () => sent,
  }
}

const TASKS: Record<string, { goal: string; app: () => FakeApp }> = {
  search: { goal: "search the web for the weather in Tunis", app: search },
  form: { goal: "fill the contact form: name Sam Lee, email sam@example.com, message Hello there", app: form },
  message: { goal: "send Sam a message saying I'm on my way", app: message },
}

interface Run { task: string; firstActionMs: number | null; stepMs: number[]; steps: number; totalMs: number; reached: boolean; end: string; planMs: number[] }

async function runOnce(task: string, warm: boolean): Promise<Run> {
  const { goal, app: make } = TASKS[task]
  const app = make()
  const view = (): ScreenView => {
    const cs = app.controls()
    return { app: app.app, window: app.window(), candidates: cs, rectOf: (id) => cs.some((c) => c.id === id) ? { x: 100 * id, y: 200, width: 80, height: 24 } : null }
  }
  const model = createLineModel({ system: teachSystemPrompt("You are Coder, a helpful agent.", "Sam") })
  if (warm) await sleep(2_500) // the presence seat's budget, which the warm-up overlaps
  const t0 = Date.now()
  const acts: number[] = []
  const planMs: number[] = []
  const deps: TeachDeps = {
    readScreen: async () => { await sleep(READ_MS); return view() },
    presence: NO_POINTER,
    // The listener answers once the question has been heard, as a person
    // would: it plays behind the lines still queued, so the time it was
    // asked says nothing about when it ends.
    speech: { say: async (u: { text: string }) => {
      await sleep(speakMs(u.text))
      if (u.text.endsWith("Say yes and I'll do it.")) setTimeout(() => t.door("yes"), 300)
      return true
    }, cancel: () => {} } as any,
    model,
    act: async (s) => {
      await sleep(ACT_MS)
      const label = "label" in s ? s.label : undefined
      app.act(s, label)
      acts.push(Date.now() - t0)
      return { error: null }
    },
  }
  const t = new LiveTeach({ goal, mode: "act", speaker: { name: "Coder", voice: { provider: "system", elevenlabs: "roger", system: null, fallback: true } }, actionsAllowed: true, app: app.app, listener: "Sam", maxSteps: 8 }, deps)
  let end = ""
  t.on((e) => {
    if (process.argv.includes("--verbose")) console.error(`  ${sec(Date.now() - t0)} ${JSON.stringify(e)}`)
    if (e.type === "step" && e.planMs !== undefined) planMs.push(e.planMs)
    if (e.type === "end") end = e.reason
  })
  await t.run()
  const stepMs = acts.slice(1).map((a, i) => a - acts[i])
  return { task, firstActionMs: acts[0] ?? null, stepMs, steps: acts.length, totalMs: Date.now() - t0, reached: app.done(), end, planMs }
}

const median = (xs: number[]) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)] }
const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(2)} s` : "-")

async function main() {
  const args = process.argv.slice(2)
  const arg = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
  const tasks = arg("--task") ? [arg("--task")!] : Object.keys(TASKS)
  const runs = Number(arg("--runs") ?? 3)
  const json = args.includes("--json")
  const all: Run[] = []
  for (const task of tasks) for (let i = 0; i < runs; i++) {
    const r = await runOnce(task, args.includes("--warm"))
    all.push(r)
    if (json) console.log(JSON.stringify(r))
    else console.log(`${task} #${i + 1}: first action ${sec(r.firstActionMs ?? NaN)}, steps ${r.steps}, per step ${r.stepMs.map(sec).join(", ") || "-"}, total ${sec(r.totalMs)}, goal ${r.reached ? "reached" : "NOT reached"} (${r.end})`)
  }
  if (json) return
  console.log("\n| Task | First action (median) | Per step (median) | Total (median) | Goal reached |\n|---|---|---|---|---|")
  for (const task of tasks) {
    const rs = all.filter((r) => r.task === task)
    console.log(`| ${task} | ${sec(median(rs.map((r) => r.firstActionMs ?? NaN).filter(Number.isFinite)))} | ${sec(median(rs.flatMap((r) => r.stepMs)))} | ${sec(median(rs.map((r) => r.totalMs)))} | ${rs.filter((r) => r.reached).length}/${rs.length} |`)
  }
  process.exit(0)
}

void main()
