import { defineConfig } from "tsup"
import { cpSync, mkdirSync, readFileSync, realpathSync } from "fs"
import { resolve } from "path"
import { execSync } from "child_process"

// Baked into the bundle so GET /health reports the build the process
// loaded, not what is on disk now (src/utils/build-info.ts).
// AGENTX_BUILD_COMMIT wins, for deploy tools that know what they shipped.
// Otherwise git is trusted only when this package is the repository root
// (not a vendored copy or a stale .git), and a changed tree gets "-dirty".
function gitCommit(): string | null {
  if (process.env.AGENTX_BUILD_COMMIT) return process.env.AGENTX_BUILD_COMMIT
  const git = (args: string) => execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()
  try {
    if (realpathSync(git("rev-parse --show-toplevel")) !== realpathSync(process.cwd())) return null
    const sha = git("rev-parse --short=7 HEAD")
    return git("status --porcelain --untracked-files=no") ? `${sha}-dirty` : sha
  } catch {
    return null // built outside a git checkout
  }
}
const { version } = JSON.parse(readFileSync("package.json", "utf8"))

export default defineConfig({
  clean: true,
  dts: true,
  entry: ["src/index.ts", "src/cli.ts"],
  // Optional and native (#1425): loaded at run time, when a picture is set.
  external: ["sharp"],
  format: ["esm"],
  sourcemap: true,
  minify: true,
  target: "esnext",
  outDir: "dist",
  define: {
    __AGENTX_VERSION__: JSON.stringify(version),
    __AGENTX_COMMIT__: JSON.stringify(gitCommit()),
  },
  // Copy the workflow templates into dist/ so the bundled CLI's
  // `agentx workflow init` can find them at the same relative path
  // resolved from import.meta.dirname. tsup tree-shakes non-imported
  // code paths; a fileURL-based readFileSync survives because the
  // path is computed at runtime.
  onSuccess: async () => {
    // Run as a process of its own by src/voice/tinyasr.ts (#3908).
    cpSync(resolve("src/voice/tinyasr-child.mjs"), resolve("dist/tinyasr-child.mjs"))
    const src = resolve("src/workflows/templates")
    const dst = resolve("dist/workflows/templates")
    mkdirSync(dst, { recursive: true })
    for (const name of ["linear", "branching", "extract", "retry", "situation-close", "situation-expiry"]) {
      cpSync(resolve(src, `${name}.yaml`), resolve(dst, `${name}.yaml`))
    }
    // Geist (SIL OFL 1.1), served by the daemon at /assets/<file> so the
    // dashboard never calls a font CDN (#2101). The licence goes with it.
    const fonts = resolve("src/web/public/fonts")
    const web = resolve("dist/web")
    mkdirSync(web, { recursive: true })
    for (const name of ["Geist-Variable.woff2", "GeistMono-Variable.woff2", "OFL-Geist.txt"]) {
      cpSync(resolve(fonts, name), resolve(web, name))
    }
  },
})
