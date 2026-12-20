// #3626 bench: 50 checked keys and 50 clicks through the warm helper, into
// a small window of our own (target.swift) so nothing else is touched.
// Keys are F19, which no app uses. Run with bench.sh.
//
//   npx tsx apps/mac-helper/bench/bench.ts <helper> <target> [n]

import { spawn } from "child_process"
import { createInterface } from "readline"
import { helperCall } from "../../../src/computer-use/act"
import { ResidentHelper } from "../../../src/computer-use/resident"

const [helper, targetBin, count] = process.argv.slice(2)
const N = Number(count ?? 50)

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }
const p90 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.9) - 1]
const line = (label: string, ms: number[], changed: number) =>
  console.log(`${label.padEnd(24)} n=${ms.length} median=${median(ms).toFixed(1)} ms p90=${p90(ms).toFixed(1)} ms max=${Math.max(...ms).toFixed(1)} ms changed=${changed}/${ms.length}`)

async function timed(h: ResidentHelper, argv: string[]): Promise<[number, boolean]> {
  const t = performance.now()
  const r = await h.call(argv)
  if (r.error) throw new Error(`${argv[0]}: ${r.error}`)
  return [performance.now() - t, r.out.changed === true]
}

async function main() {
  const target = spawn(targetBin, [], { stdio: ["pipe", "pipe", "inherit"] })
  const lines = createInterface({ input: target.stdout })[Symbol.asyncIterator]()
  type Rect = { x: number; y: number; w: number; h: number }
  const rect = JSON.parse((await lines.next()).value) as Rect & { quiet: Rect }
  const h = new ResidentHelper(helper, helperCall, undefined, () => {})
  try {
    await h.call(["key", "--name", "f19", "--quiet"]) // warm: the first call starts the helper

    const keys: number[] = []; let keyChanged = 0
    for (let i = 0; i < N; i++) { const [ms, c] = await timed(h, ["key", "--name", "f19", "--check"]); keys.push(ms); keyChanged += +c }

    const clicks: number[] = [], pointClicks: number[] = []; let clickChanged = 0
    for (let i = 0; i < N; i++) {
      const x = Math.round(rect.x + 40 + ((i * 37) % (rect.w - 80))), y = Math.round(rect.y + 40 + ((i * 23) % (rect.h - 80)))
      const t = performance.now()
      await h.call(["point", "--x", String(x), "--y", String(y), "--w", "1", "--h", "1", "--instant", "--hold", "0.3"])
      const [ms, c] = await timed(h, ["click"])
      clicks.push(ms); pointClicks.push(performance.now() - t); clickChanged += +c
    }

    // Clicks on the strip that ignores them: the check must say no change.
    const quiet: number[] = []; let quietChanged = 0
    const q = rect.quiet
    for (let i = 0; i < 10; i++) {
      const x = Math.round(q.x + q.w / 2 + (i % 3) - 1), y = Math.round(q.y + q.h / 2)
      await h.call(["point", "--x", String(x), "--y", String(y), "--w", "1", "--h", "1", "--instant", "--hold", "0.3"])
      const [ms, c] = await timed(h, ["click"])
      quiet.push(ms); quietChanged += +c
    }

    const seq: number[] = []
    for (let i = 0; i < 10; i++) { const t = performance.now(); await timed(h, ["key", "--name", "f19", "--check"]); seq.push(performance.now() - t) }
    const t = performance.now()
    const burst = await helperCall(["keys", "--names", Array(10).fill("f19").join(",")], helper)
    const burstMs = performance.now() - t

    console.log(`#3626 bench, ${new Date().toISOString()}, helper ${helper}`)
    line("key --check", keys, keyChanged)
    line("click", clicks, clickChanged)
    line("point + click", pointClicks, clickChanged)
    line("click, no effect", quiet, quietChanged)
    console.log(`10 keys, one by one       total=${seq.reduce((a, b) => a + b, 0).toFixed(0)} ms`)
    console.log(`10 keys, keys verb        total=${burstMs.toFixed(0)} ms ${burst.error ?? JSON.stringify(burst.out)}`)
  } finally {
    h.close()
    target.stdin.end()
    const counts = (await lines.next()).value
    console.log(`target saw ${counts}`)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
