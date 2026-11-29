// Fetches the Alpine guest image for the "Try AgentX" page (#2546) into
// docs/public/try/. The kernel and SDK load from jsDelivr at the pinned
// version below; the image must be same-origin because the SDK reads it
// with Range requests. Pinned by sha256, and skipped when already present.
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const UNKERNEL_VERSION = "0.2.0-261128-df6d726"
const SHA256 = "9d6c94d4bede21d514c1648d82a148b9033445de5e9cf2016ac1ba272b8ce961"
const URL_ = `https://github.com/pithings/unkernel/releases/download/v${UNKERNEL_VERSION}/alpine.erofs`
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "try", "alpine.erofs")

const sha = (buf) => createHash("sha256").update(buf).digest("hex")

if (existsSync(out) && sha(readFileSync(out)) === SHA256) {
  console.log(`fetch-unkernel: ${out} is current`)
} else {
  const res = await fetch(URL_)
  if (!res.ok) throw new Error(`fetch-unkernel: HTTP ${res.status} for ${URL_}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (sha(buf) !== SHA256) throw new Error(`fetch-unkernel: sha256 mismatch for ${URL_}`)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, buf)
  console.log(`fetch-unkernel: wrote ${out} (${buf.length} bytes)`)
}
