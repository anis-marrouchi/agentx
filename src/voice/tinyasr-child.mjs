// TinyASR's own process (#3908), started by tinyasr.ts with the model folder
// as its only argument. It runs apart from the daemon because one recording
// can keep a thread busy for seconds, and because WebAssembly memory is only
// given back when a process ends. Plain JavaScript, copied as it is to dist/.
//
// One JSON request per line on stdin, one JSON answer per line on stdout:
//   {id, op: "detect", pcm, candidates}      -> {id, language, p}
//   {id, op: "transcribe", pcm, model, code} -> {id, text}
// `pcm` is a file of 32-bit float samples, one channel, 16 kHz.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { gunzipSync } from "node:zlib"

const dir = process.argv[2]
const read = (name) => readFileSync(join(dir, name))
const unzip = (name) => new Uint8Array(gunzipSync(read(name)))
const x = new WebAssembly.Instance(new WebAssembly.Module(read("tinyasr-relaxed.wasm")), {
  env: { now: () => performance.now() / 1000 },
}).exports

// The memory object is replaced whenever it grows: never keep a view of it.
const mem = () => new Uint8Array(x.memory.buffer)
const put = (bytes) => {
  const p = x.tinyasr_alloc(bytes.length)
  mem().set(bytes, p)
  return [p, bytes.length]
}
const free = ([p, len]) => x.tinyasr_dealloc(p, len)
const text = (s) => put(new TextEncoder().encode(s + "\0"))
const str = (p) => {
  const m = mem()
  let end = p
  while (m[end]) end++
  return new TextDecoder().decode(m.slice(p, end))
}
const ERR = 512

/** Both TinyASR and its language detector find speech with this model. */
let vad
const speech = () => (vad ??= put(unzip("silero_vad.onnx.gz")))

let detector
function loadDetector() {
  if (detector) return detector
  const file = put(unzip("tinylid.bin.gz"))
  const handle = x.tinylid_load(...file)
  if (!handle) throw new Error("the language detector did not load")
  if (x.tinylid_set_vad(handle, ...speech()) !== 0) throw new Error("the language detector's speech filter did not load")
  return (detector = handle)
}

const models = new Map()
function loadModel(name) {
  if (models.has(name)) return models.get(name)
  const file = put(unzip(name))
  const err = put(new Uint8Array(ERR))
  const handle = x.tinyasr_load(...file, ...speech(), ...err)
  const why = handle ? "" : str(err[0])
  free(err)
  if (!handle) throw new Error(`the speech model did not load (${why})`)
  models.set(name, handle)
  return handle
}

const samples = (path) => {
  const b = readFileSync(path)
  const whole = b.length - (b.length % 4)
  return { buf: put(new Uint8Array(b.buffer, b.byteOffset, whole)), n: whole / 4 }
}

function detect({ pcm, candidates }) {
  const handle = loadDetector()
  const audio = samples(pcm)
  const list = text(candidates.join(","))
  const out = put(new Uint8Array(32))
  const p = put(new Uint8Array(4))
  try {
    const r = x.tinylid_detect(handle, audio.buf[0], audio.n, list[0], ...out, p[0])
    if (r < 0) throw new Error("the language detector failed")
    return r === 1 ? { language: str(out[0]), p: new DataView(x.memory.buffer).getFloat32(p[0], true) } : { language: null, p: 0 }
  } finally {
    for (const b of [audio.buf, list, out, p]) free(b)
  }
}

function transcribe({ pcm, model, code }) {
  const handle = loadModel(model)
  const lang = text(code)
  const err = put(new Uint8Array(ERR))
  const audio = samples(pcm)
  let file = 0
  try {
    file = x.tinyasr_file_new(handle, lang[0], 0, ...err)
    if (!file) throw new Error(str(err[0]) || "the recording could not be read")
    x.tinyasr_file_push(file, audio.buf[0], audio.n)
    x.tinyasr_file_finish(file)
    const words = []
    for (let part; (part = x.tinyasr_file_next(file)); ) words.push(...JSON.parse(str(part)))
    return { text: words.map((w) => w.text).join(" ").trim() }
  } finally {
    if (file) x.tinyasr_file_free(file)
    for (const b of [audio.buf, lang, err]) free(b)
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const q = JSON.parse(line)
  let reply
  try {
    reply = q.op === "detect" ? detect(q) : transcribe(q)
  } catch (e) {
    reply = { error: String(e?.message ?? e).slice(0, 200) }
    // A trap inside the library can leave its memory broken: start again.
    if (e instanceof WebAssembly.RuntimeError) {
      process.stdout.write(JSON.stringify({ id: q.id, ...reply }) + "\n", () => process.exit(1))
      return
    }
  }
  process.stdout.write(JSON.stringify({ id: q.id, ...reply }) + "\n")
}).on("close", () => process.exit(0))
