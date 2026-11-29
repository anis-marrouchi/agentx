// Writes the Mac widget's StateWords.swift from the Hub's state words
// (src/daemon/ui/pages/state-words-swift.ts, #2101 R11).
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { STATE_WORDS_SWIFT_PATH, stateWordsSwift } from "../src/daemon/ui/pages/state-words-swift"

const out = join(process.cwd(), STATE_WORDS_SWIFT_PATH)
writeFileSync(out, stateWordsSwift())
process.stdout.write("wrote " + STATE_WORDS_SWIFT_PATH + "\n")
