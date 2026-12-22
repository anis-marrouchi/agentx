// One warm helper for key, click, point and window (#3626, #3597). A new helper per
// action cost little to start (~20 ms) but a checked key spent ~0.8 s in
// its chip and fixed waits; `agentx-mac-helper serve` draws beside the
// action and answers when the action is done.
//
// Lines in, {"id","argv"}; lines out, the verb's own reply with the same
// id. The helper acts one line at a time, in order.

import { spawn, type ChildProcessWithoutNullStreams } from "child_process"
import { existsSync } from "fs"
import { helperCall, type HelperReply } from "./act"
import { HELPER } from "./screen"

/** The verbs `serve` answers; anything else runs on its own. */
export const SERVED = new Set(["key", "click", "press", "point", "window", "read", "scroll", "glide", "front"])

/** Verbs only `serve` has (#3633): no process of their own to fall back
 *  to, so the caller hears NO_SERVE_VERB and takes its older path. */
const SERVE_ONLY = new Set(["glide", "front"])
export const NO_SERVE_VERB = "this helper does not have that verb"

/** How a serving helper refuses a verb it does not serve (Press.swift). */
const NOT_SERVED = /^serve answers /

/** Seconds a quiet helper stays up before it leaves by itself. */
export const SERVE_IDLE_SECONDS = 600

/** Longest one action may take before its caller is answered. */
export const SERVE_TIMEOUT_MS = 15_000

type OneShot = (argv: string[], helper: string) => Promise<HelperReply>

interface Pending { argv: string[]; resolve: (r: HelperReply) => void; timer: ReturnType<typeof setTimeout> }

export class ResidentHelper {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready = false
  /** An older helper without `serve`: every call runs on its own. */
  private unsupported = false
  /** Verbs this helper's serve refused: they run on their own. */
  private notServed = new Set<string>()
  private next = 1
  private pending = new Map<number, Pending>()

  constructor(
    private helper = HELPER,
    private spawnOne: OneShot = helperCall,
    private spawnHelper = (path: string, argv: string[]) => spawn(path, argv) as ChildProcessWithoutNullStreams,
    private log: (line: string) => void = (l) => process.stderr.write(l + "\n"),
  ) {}

  private oneShot(argv: string[], helper: string): Promise<HelperReply> {
    return SERVE_ONLY.has(argv[0] ?? "") ? Promise.resolve({ error: NO_SERVE_VERB, out: {} }) : this.spawnOne(argv, helper)
  }

  call(argv: string[]): Promise<HelperReply> {
    const verb = argv[0] ?? ""
    // A new serve process may be a newer helper: it is asked again.
    if (!this.child) this.notServed.clear()
    if (this.unsupported || !SERVED.has(verb) || this.notServed.has(verb)) return this.oneShot(argv, this.helper)
    const child = this.ensure()
    if (!child) return this.oneShot(argv, this.helper)
    const id = this.next++
    const t0 = Date.now()
    return new Promise<HelperReply>((resolve) => {
      const timer = setTimeout(() => this.settle(id, { error: `the helper did not answer ${argv[0]} within ${SERVE_TIMEOUT_MS} ms`, out: {} }), SERVE_TIMEOUT_MS)
      this.pending.set(id, {
        argv, timer,
        resolve: (r) => {
          // A helper from before this verb was served (#3635): the verb runs
          // on its own from now on, this call too.
          if (r.error && NOT_SERVED.test(r.error)) {
            this.notServed.add(verb)
            this.log(`[helper] serve does not answer ${verb} yet, one process for it`)
            this.oneShot(argv, this.helper).then(resolve)
            return
          }
          this.log(`[helper] serve ${verb} ${Date.now() - t0} ms${r.error ? ` error=${r.error}` : ""}`)
          resolve(r)
        },
      })
      child.stdin.write(JSON.stringify({ id, argv }) + "\n")
    })
  }

  /** EOF: the helper leaves. */
  close(): void { this.child?.stdin.end(); this.child = null; this.ready = false }

  private settle(id: number, r: HelperReply): void {
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    clearTimeout(p.timer)
    p.resolve(r)
  }

  private ensure(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child
    if (!existsSync(this.helper)) return null
    const child = this.spawnHelper(this.helper, ["serve", "--parent", String(process.pid), "--idle", String(SERVE_IDLE_SECONDS)])
    this.child = child
    this.ready = false
    const gone = (why: string) => {
      if (this.child !== child) return
      const wasReady = this.ready
      this.child = null
      this.ready = false
      // Never ready: nothing it was sent has run, so each runs on its own.
      // An older helper refuses the verb this way.
      if (!wasReady) this.unsupported = true
      for (const [id, p] of [...this.pending]) {
        if (wasReady) this.settle(id, { error: `the helper stopped (${why}) during ${p.argv[0]}`, out: {} })
        else { this.pending.delete(id); clearTimeout(p.timer); this.oneShot(p.argv, this.helper).then(p.resolve) }
      }
      this.log(`[helper] serve ${wasReady ? "stopped" : "unavailable, one process per action"}: ${why}`)
    }
    child.on("error", (e) => gone(e.message))
    // close, not exit: stdout is read to the end first, so a ready line is seen.
    child.on("close", (code, signal) => gone(signal ? `signal ${signal}` : `exit ${code}`))
    child.stdin.on("error", () => {})
    let buffered = ""
    child.stdout.on("data", (d: Buffer) => {
      buffered += d.toString("utf8")
      const lines = buffered.split("\n")
      buffered = lines.pop() ?? ""
      for (const line of lines) {
        let o: Record<string, unknown>
        try { o = JSON.parse(line) } catch { continue }
        if (o.event === "ready") { this.ready = true; continue }
        if (typeof o.id !== "number") continue
        const { id, ...out } = o
        this.settle(id, { error: out.ok === false ? String(out.error ?? "refused") : null, out })
      }
    })
    return child
  }
}

let shared: ResidentHelper | null = null

/** helperCall through the one warm helper, on a Mac. */
export function residentCall(argv: string[], helper = HELPER): Promise<HelperReply> {
  if (process.platform !== "darwin" || helper !== HELPER) return helperCall(argv, helper)
  shared ??= new ResidentHelper(helper)
  return shared.call(argv)
}
