import ts from "typescript"
import { describe, expect, it } from "vitest"
import { renderWallPage } from "../src/daemon/ui/pages/wall"

// The Hub's page script is a template literal (wall.client.ts): tsc sees a
// string, so a name the script uses but no longer declares is a runtime
// ReferenceError that no build or test caught. #2562 removed the client
// runTitle while the live tree still passed it, and the Jobs page never
// drew (#2837). This reads the page's inline scripts as one browser
// program (they share the page's globals) and asks TypeScript for every
// "Cannot find name".

/** Names the checker flags that never run: HUB_PANEL_LIMITS is only a
 *  default parameter of hub-panels.ts's injected helpers, and every client
 *  call passes LIM instead. */
const KNOWN = ["HUB_PANEL_LIMITS"]

function inlineScripts(html: string): string {
  const out: string[] = []
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g
  for (let m = re.exec(html); m; m = re.exec(html)) out.push(m[1])
  return out.join("\n;\n")
}

/** Names the script reads but nothing declares, from the TS checker. */
function freeNames(js: string): string[] {
  const file = "/page.js"
  const options: ts.CompilerOptions = {
    allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2020,
    lib: ["lib.es2020.d.ts", "lib.dom.d.ts"], types: [],
  }
  const host = ts.createCompilerHost(options)
  const read = host.getSourceFile.bind(host)
  host.getSourceFile = (name, lang, ...rest) => name === file ? ts.createSourceFile(file, js, lang, true, ts.ScriptKind.JS) : read(name, lang, ...rest)
  const program = ts.createProgram([file], options, host)
  const src = program.getSourceFile(file)!
  const names = new Set<string>()
  for (const d of program.getSemanticDiagnostics(src)) {
    // 2304 Cannot find name; 2552 Cannot find name, did you mean ….
    if (d.code !== 2304 && d.code !== 2552) continue
    const name = /'([^']+)'/.exec(ts.flattenDiagnosticMessageText(d.messageText, "\n"))?.[1]
    if (name && !KNOWN.includes(name)) names.add(name)
  }
  return [...names].sort()
}

describe("Hub page script has no undeclared names (#2837)", () => {
  it("finds a name nothing declares", () => {
    expect(freeNames("(function () { var a = 1; f(a, runTitle); function f() {} })()")).toEqual(["runTitle"])
  })

  it("every inline script of the Hub, owner and guest, declares what it reads", () => {
    for (const html of [renderWallPage({ owner: true }), renderWallPage()]) {
      expect(freeNames(inlineScripts(html))).toEqual([])
    }
  }, 60_000)
})
