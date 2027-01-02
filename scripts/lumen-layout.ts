// Lumen's page draws diagrams with the same layout as the Hub's workflow canvas
// (src/web/workflow-editor/layout.ts, #3995). The page loads plain scripts and
// has no build step, so it gets a written copy of that code. lumen-layout.test.ts
// fails when the copy is out of step.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

export const LUMEN_LAYOUT_PATH = "apps/desktop/resources/lumen/layered.js"
const EDITOR = "src/web/workflow-editor"

/** One exported function of a file, as written. */
function exported(source: string, name: string): string {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.ES2022)
  const found = file.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name)
  if (!found) throw new Error(`${name} is not in ${EDITOR}/ports.ts any more`)
  return source.slice(found.getStart(file), found.end)
}

export function lumenLayout(root: string): string {
  const read = (f: string) => readFileSync(join(root, EDITOR, f), "utf8")
  const layout = read("layout.ts").replace(/^import \{ portY \} from "\.\/ports"$/m, "")
  const { outputText } = ts.transpileModule(`${exported(read("ports.ts"), "portY")}\n${layout}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true },
  })
  if (/^import /m.test(outputText)) throw new Error("layout.ts imports something new: bring it into scripts/lumen-layout.ts")
  const body = outputText.replace(/^export \{\};?$/m, "").replace(/^export /gm, "").trim()
  return `// Written by \`pnpm gen:lumen-layout\` from ${EDITOR}/layout.ts. Do not edit: change that file and run it again.\n`
    + `const LAYERS = (() => {\n${body}\nreturn { layered, backEdges };\n})();\n`
}
