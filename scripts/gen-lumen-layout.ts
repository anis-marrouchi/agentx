// Writes Lumen's copy of the Hub's diagram layout (scripts/lumen-layout.ts, #3995).
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { LUMEN_LAYOUT_PATH, lumenLayout } from "./lumen-layout"

writeFileSync(join(process.cwd(), LUMEN_LAYOUT_PATH), lumenLayout(process.cwd()))
process.stdout.write("wrote " + LUMEN_LAYOUT_PATH + "\n")
