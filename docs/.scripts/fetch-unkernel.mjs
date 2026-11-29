// Fetches the Alpine guest image for the "Try AgentX" page (#2546) into
// docs/public/try/. The kernel and SDK load from jsDelivr at the pinned
// version below; the image is served same-origin, and TryShell.vue
// downloads it whole into memory because Cloudflare Pages does not answer
// Range requests. Pinned by sha256, and skipped when already present.
//
// AGENTX_DOCS_SKIP_UNKERNEL=1 skips the fetch (#2635). The npm release job
// sets it: the VitePress build never reads the image, so a release must not
// wait on another project's release asset. The docs deploy keeps the fetch.
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export const UNKERNEL_VERSION = "0.2.0-261128-df6d726"
const SHA256 = "9d6c94d4bede21d514c1648d82a148b9033445de5e9cf2016ac1ba272b8ce961"
const URL_ = `https://github.com/pithings/unkernel/releases/download/v${UNKERNEL_VERSION}/alpine.erofs`
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "try", "alpine.erofs")
const TIMEOUT_MS = 60_000
const ATTEMPTS = 2

const sha = (buf) => createHash("sha256").update(buf).digest("hex")

async function download() {
  const res = await fetch(URL_, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`fetch-unkernel: HTTP ${res.status} for ${URL_}`)
  return Buffer.from(await res.arrayBuffer())
}

async function downloadWithRetry() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await download()
    } catch (err) {
      if (attempt >= ATTEMPTS) throw err
      console.warn(`fetch-unkernel: attempt ${attempt} failed (${err.message}), retrying`)
    }
  }
}

if (process.env.AGENTX_DOCS_SKIP_UNKERNEL === "1") {
  console.log(`fetch-unkernel: skipped (AGENTX_DOCS_SKIP_UNKERNEL=1), ${out} not fetched`)
} else if (existsSync(out) && sha(readFileSync(out)) === SHA256) {
  console.log(`fetch-unkernel: ${out} is current`)
} else {
  const buf = await downloadWithRetry()
  if (sha(buf) !== SHA256) throw new Error(`fetch-unkernel: sha256 mismatch for ${URL_}`)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, buf)
  console.log(`fetch-unkernel: wrote ${out} (${buf.length} bytes)`)
}
