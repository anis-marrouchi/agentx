// #3805: does the computer tool press the right control? Runs the fixed
// list in commands.ts through the daemon's own `/computer` code, in this
// process, and checks each result in the app itself. Mac only; it takes
// over the screen. See bench/README.md.
//
//   pnpm bench:computer [--app chrome,finder] [--rounds 2] [--json out.json] [--list]

import { execFile } from "child_process"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { promisify } from "util"
import { helperVerb, openOnScreen, readFront, scrollChecked, settleScreen } from "@/computer-use/act"
import { macAppVerb, macChromeProfiles, macInstalledApps } from "@/computer-use/apps"
import { screenSettings } from "@/computer-use/capture-settings"
import { macIcons } from "@/computer-use/icons"
import { macMenu } from "@/computer-use/menu"
import { residentCall } from "@/computer-use/resident"
import { HELPER } from "@/computer-use/screen"
import { macFieldText, macHitTest, macSelectedText, macZoom } from "@/computer-use/text"
import { macBanners, macCapture, macDisplays, macDrag, macFrontWindow, macGrid, macLaunch, macPath, macPlaceWindow, macWindows, maskShot, removeQuietly } from "@/computer-use/windows"
import { handleComputer, type ComputerDeps } from "@/daemon/computer-api"
import { helperFrontmostApp } from "@/daemon/voice-presence"
import { actWith } from "@/voice/live-teach-screen"
import { NO_POINTER } from "@/voice/presence"
import { APPS, APP_NAMES, COMMANDS, VERSION, type AppId, type Command } from "./commands"
import { judge, report, split, type Marks, type Result, type ToolReply } from "./score"
import { start, type Session } from "./sessions"

const run = promisify(execFile)
const IDLE_S = 60
const AGENT = "bench"

/** The marks the timing is split by, taken at the edges the tool crosses. */
const seen: { read: number | null; press: number | null; role: string | null } = { read: null, press: null, role: null }

/** The same parts the daemon hands the tool (computerDeps in
 *  src/daemon/index.ts), without the voice and the drawn pointer. */
const act = actWith(undefined, true)
const settings = screenSettings(undefined)
const deps: ComputerDeps = {
  isRunningTurn: () => true,
  allowActions: () => true,
  floorHeldByOther: () => null,
  pointer: () => NO_POINTER,
  read: async (o) => { const r = await readFront(o); seen.read ??= Date.now(); return r },
  icons: (refuse) => macIcons(refuse),
  press: (step) => { seen.press ??= Date.now(); seen.role = "role" in step ? step.role ?? null : null; return act(step) },
  scroll: (text, rect) => scrollChecked(text, rect, { act: (t, r) => act({ action: "scroll", text: t, rect: r }).then((x) => x.error), settings }),
  open: (target) => openOnScreen(target),
  frontApp: helperFrontmostApp,
  frontWindow: macFrontWindow,
  settle: (sinceMs) => settleScreen(sinceMs, settings),
  state: {},
  desk: {
    displays: macDisplays, windows: macWindows, banners: macBanners, place: macPlaceWindow, launch: macLaunch,
    drag: macDrag, path: macPath, capture: macCapture, grid: macGrid, mask: maskShot, remove: removeQuietly,
  },
  text: {
    zoom: macZoom, selected: macSelectedText, field: macFieldText,
    typeHere: (t, draft) => helperVerb(["type", "--text", t, ...(draft ? ["--draft"] : [])], HELPER).then((error) => ({ error })),
    under: (p) => macHitTest(p, HELPER),
  },
  menu: macMenu,
  apps: { installed: () => macInstalledApps(), profiles: macChromeProfiles, run: macAppVerb },
  log: () => {},
}

/** A voice talk, by what every talk on this Mac does: it holds the
 *  floor, plays a line, or has the microphone open. */
async function talking(): Promise<string | null> {
  const { stdout } = await run("pmset", ["-g", "assertions"])
  if (/audio-in/.test(stdout)) return "the microphone is in use"
  const port = process.env.AGENTX_PORT || "18800"
  const q = await fetch(`http://127.0.0.1:${port}/voice/queue`, { signal: AbortSignal.timeout(2_000) }).then((r) => r.json(), () => null) as any
  if (q?.floor?.held) return "someone holds the voice floor"
  return q?.playing ? "AgentX is speaking" : null
}

async function idleSeconds(): Promise<number> {
  const { stdout } = await run("ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1"])
  return Number(/"HIDIdleTime" = (\d+)/.exec(stdout)?.[1] ?? 0) / 1e9
}

async function one(s: Session, cmd: Command): Promise<Result> {
  await s.reset(cmd.start)
  const before = await s.state()
  await s.arm()
  const other = await s.notInFront()
  if (other) throw new Stop(`${other} came to the front`)
  Object.assign(seen, { read: null, press: null, role: null })
  const start = Date.now()
  const reply = (await handleComputer(deps, "POST", { agentId: AGENT, action: "click", target: cmd.target })).body as ToolReply
  const end = Date.now()
  const marks: Marks = { start, end, read: seen.read, press: seen.press, appGotIt: seen.press ? await s.pressedAt() : null }
  const after = await s.state()
  return {
    id: cmd.id, app: cmd.app, kind: cmd.kind, target: cmd.target, outcome: judge(cmd, before, after, reply),
    source: seen.press === null ? null : (reply as { source?: string }).source === "icon" ? "pixels" : seen.role === "OCRText" ? "text" : "tree",
    totalMs: end - start, ...split(marks), after, said: reply.error ?? `pressed, effect: ${reply.effect ?? "?"}`,
  }
}

class Stop extends Error {}

async function main() {
  const flag = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] ?? "" }
  const apps = (flag("app")?.split(",") ?? [...APPS]) as AppId[]
  const bad = apps.filter((a) => !APPS.includes(a))
  if (bad.length) throw new Error(`--app is one or more of ${APPS.join(", ")}`)
  const rounds = Number(flag("rounds") ?? 1)
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error("--rounds is a whole number, 1 or more")
  if (process.argv.includes("--list")) {
    for (const c of COMMANDS.filter((c) => apps.includes(c.app))) console.log(`${c.id.padEnd(22)} ${c.kind.padEnd(9)} "${c.target}" -> ${c.expect ? JSON.stringify(c.expect) : "press nothing and ask"}`)
    return
  }
  if (process.platform !== "darwin") throw new Error("This test runs on a Mac only.")
  const talk = await talking()
  if (talk) throw new Error(`Not started: ${talk}, so a voice talk may be going on. Run it again after the talk.`)
  const idle = await idleSeconds()
  if (idle < IDLE_S) throw new Error(`Not started: the Mac was used ${Math.round(idle)} s ago. It takes over the screen, so leave the keyboard and mouse alone for ${IDLE_S} s first.`)

  const awake = execFile("caffeinate", ["-dim"])
  const results: Result[] = []
  const skipped: Partial<Record<AppId, string>> = {}
  let stopped = ""
  let session: Session | null = null
  let dir = ""
  const cleanUp = async () => {
    await session?.stop().catch(() => {})
    session = null
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    dir = ""
  }
  process.once("SIGINT", () => { stopped = "stopped from the keyboard" })
  await residentCall(["trusted"]).catch(() => {}) // warm, as in a running daemon

  try {
    for (const app of apps) {
      if (stopped) { skipped[app] = "The run was stopped before it."; continue }
      dir = mkdtempSync(join(tmpdir(), "agentx-computer-bench-"))
      try {
        session = await start(app, dir)
        const list = COMMANDS.filter((c) => c.app === app)
        for (let r = 0, first = true; r < rounds; r++) for (const cmd of list) {
          if (stopped) throw new Stop(stopped)
          const talk = await talking()
          if (talk) throw new Stop(talk)
          // Only the first reset may take the front from someone.
          const other = first ? null : await session.notInFront()
          if (other) throw new Stop(`${other} came to the front`)
          first = false
          const got = await one(session, cmd)
          results.push(got)
          console.error(`${got.outcome === "right" ? "ok " : "NO "} ${cmd.id.padEnd(22)} ${got.outcome.padEnd(9)} ${String(got.totalMs).padStart(5)} ms`)
        }
      } catch (e) {
        const why = (e as Error).message
        if (e instanceof Stop) stopped = why
        skipped[app] = `${results.some((x) => x.app === app) ? "Not finished" : "Not started"}: ${why}`
      } finally {
        await cleanUp()
      }
    }
  } finally {
    awake.kill()
  }
  const git = await run("git", ["describe", "--tags", "--always", "--dirty"]).then((r) => r.stdout.trim(), () => "unknown")
  const mac = await run("sysctl", ["-n", "machdep.cpu.brand_string"]).then((r) => r.stdout.trim(), () => "Mac")
  const info = { version: VERSION, commit: git, at: new Date().toISOString(), rounds, mac, skipped }
  console.log(report(results, info))
  const out = flag("json")
  if (out) writeFileSync(out, JSON.stringify({ info, results }, null, 2))
  if (Object.keys(skipped).length) process.exitCode = 1
}

main().then(() => process.exit(), (e) => { console.error((e as Error).message); process.exit(1) })
