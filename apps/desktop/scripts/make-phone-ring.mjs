// Makes resources/ring/phone.wav, the orb's default call ring (#2963): a
// phone bell made from sine waves here, so it is ours to ship (MIT, as the
// app). Run it again only to change the sound:
//
//   node scripts/make-phone-ring.mjs
//
// The sound: a hammer strikes two small bells in turn, 20 times a second
// each, as an old desk phone does. Ring 0.4 s, rest 0.2 s, ring 0.4 s, rest
// 1.6 s (a 2.6 s cycle). The file ends in silence, so played again and again
// it loops like a phone ringing.
import { writeFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const RATE = 22_050
const CYCLE_S = 2.6
const RINGS = [[0, 0.4], [0.6, 1.0]] // [start, end] in seconds
const STRIKE_HZ = 20 // each bell, as a 20 Hz ringer
const BELLS = [1046.5, 1318.5] // two bells, a third apart
const PARTIALS = [[1, 1], [2.0, 0.22], [2.76, 0.12]] // [ratio, level]
const RING_TAU_S = 0.12 // a bell dies away this fast while struck
const DAMP_TAU_S = 0.035 // and this fast once the hammer stops
const PEAK = 0.5 // -6 dBFS

const n = Math.round(RATE * CYCLE_S)
const out = new Float64Array(n)
const level = BELLS.map(() => 0)
const target = BELLS.map(() => 0)
const ringing = (t) => RINGS.some(([a, b]) => t >= a && t < b)
const strikeEvery = Math.round(RATE / STRIKE_HZ)
for (let i = 0; i < n; i++) {
  const t = i / RATE
  if (ringing(t)) {
    // The hammer hits bell 0, then bell 1 half a period later.
    for (let b = 0; b < BELLS.length; b++) if ((i - Math.round((b * strikeEvery) / BELLS.length)) % strikeEvery === 0) target[b] = 1
  }
  const tau = ringing(t) ? RING_TAU_S : DAMP_TAU_S
  let s = 0
  for (let b = 0; b < BELLS.length; b++) {
    // A 2 ms rise to each strike, then the bell dies away.
    if (target[b] > level[b]) level[b] += (target[b] - level[b]) * (1 - Math.exp(-1 / (0.002 * RATE)))
    else target[b] = level[b] *= Math.exp(-1 / (tau * RATE))
    if (Math.abs(target[b] - level[b]) < 1e-3) target[b] = level[b]
    for (const [ratio, gain] of PARTIALS) s += level[b] * gain * Math.sin(2 * Math.PI * BELLS[b] * ratio * t)
  }
  out[i] = s
}
const max = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0)

const pcm = Buffer.alloc(n * 2)
for (let i = 0; i < n; i++) pcm.writeInt16LE(Math.round((out[i] / max) * PEAK * 32767), i * 2)
const head = Buffer.alloc(44)
head.write("RIFF", 0)
head.writeUInt32LE(36 + pcm.length, 4)
head.write("WAVEfmt ", 8)
head.writeUInt32LE(16, 16)
head.writeUInt16LE(1, 20) // PCM
head.writeUInt16LE(1, 22) // mono
head.writeUInt32LE(RATE, 24)
head.writeUInt32LE(RATE * 2, 28)
head.writeUInt16LE(2, 32)
head.writeUInt16LE(16, 34)
head.write("data", 36)
head.writeUInt32LE(pcm.length, 40)

const file = join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "ring", "phone.wav")
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, Buffer.concat([head, pcm]))
process.stdout.write(`${file}: ${CYCLE_S} s, ${RATE} Hz mono\n`)
