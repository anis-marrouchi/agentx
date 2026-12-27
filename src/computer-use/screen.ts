import { homedir } from "node:os"
import { guardedOcr, OcrLate } from "./ocr-guard"
import { packageRoot } from "@/desktop/install"
import { helperMissingMessage, resolveDesktopHelper } from "./helper"
import { execFile } from "child_process"
import { promisify } from "util"
import { existsSync } from "fs"
import { resolve } from "path"
import { buildCandidates, namesRequest, type RawElement } from "./candidates"
import { residentCall } from "./resident"
import type { UICandidate } from "@/decisions/seats/ui-element"

const run = promisify(execFile)

/** The desktop helper for this OS (./helper.ts). Empty where this OS has
 *  none, so `existsSync(HELPER)` is false and callers show HELPER_MISSING. */
export const HELPER = resolveDesktopHelper({
  platform: process.platform, root: packageRoot(), home: homedir(), env: process.env, exists: existsSync,
}) ?? ""

/** Why HELPER cannot run here, in plain words. */
export const HELPER_MISSING = helperMissingMessage(process.platform)

// --- Reading the screen, with a fallback that changes what is possible ---
//
// The accessibility tree is the primary surface: structured, verifiable,
// and it distinguishes a button from its own caption. Its failure mode is
// that some apps expose nothing at all, and an empty tree is
// indistinguishable from a screen with nothing on it.
//
// Measured on the same VS Code window, at the same moment:
//
//   accessibility tree   5 elements, 3 controls, 1 of them labelled
//   OCR                  133 readable strings
//
// That is the difference between "this app cannot be driven" and "this
// app can be driven". So when the tree comes back thin, the pixels get
// read — locally, by Apple's Vision framework, with nothing uploaded.
//
// OCR candidates are marked, not silently mixed in. Text is weaker
// evidence than a control: it says what is written and where, and nothing
// about whether it can be pressed. A caller that needs to click should
// prefer a real element when one exists.

export interface ScreenRead {
  app: string
  window: string | null
  candidates: UICandidate[]
  elements: Array<RawElement>
  /** True when OCR was consulted because the tree was too thin. */
  usedOCR: boolean
  /** OCR was wanted but did not answer in time: text may be missing (#3880). */
  ocrLate?: boolean
  /** Screen rects for OCR-derived candidates, keyed by candidate id. */
  ocrRects: Map<number, { x: number; y: number; width: number; height: number }>
  /** Each word's own box, for OCR lines of several words (#3475). */
  ocrWords: Map<number, Array<{ text: string; rect: { x: number; y: number; width: number; height: number } }>>
}

/** Below this many usable candidates, the tree is not worth trusting on
 *  its own. Six is enough for a real toolbar and far more than the one
 *  labelled control VS Code offers. */
const THIN_TREE = 6

/** Elements the helper keeps before it stops walking. 400 cut a settings
 *  page short: "Restart when idle" sat past it and was never offered
 *  (#1092). The helper spends this budget only on elements worth choosing
 *  between, and the candidate cap still bounds what reaches the model. */
export const READ_MAX = 1000

/** How long a read waits for OCR (~0.7 s as a rule), and when a stuck one
 *  is ended. macOS now and then prepares its text model first, for over a
 *  minute (#3880): that one is left to finish, or it would start again. */
const OCR_WAIT_MS = 10_000
const OCR_END_MS = 300_000

/** `ocr`: false never, "always" even over a rich tree (web pages publish
 *  little of their text), otherwise only when the tree is thin. */
export async function readScreen(opts: { max?: number; ocr?: boolean | "always"; request?: string } = {}): Promise<ScreenRead> {
  if (!existsSync(HELPER)) throw new Error(HELPER_MISSING)

  // --find: the helper boxes the request's words inside longer texts
  // (#3475); an older helper ignores the flag.
  const find = opts.request?.trim() ? ["--find", opts.request.trim().slice(0, 200)] : []
  // Through the warm helper: no process start per read (#3635).
  const r = await residentCall(["read", "--max", String(READ_MAX), ...find])
  if (r.error) throw new Error(r.error)
  const snap = r.out as unknown as {
    app: string
    window?: string | null
    elements: RawElement[]
  }
  const candidates = buildCandidates(snap.elements, opts.max ?? 60, { request: opts.request })
  const ocrRects = new Map<number, { x: number; y: number; width: number; height: number }>()
  const ocrWords: ScreenRead["ocrWords"] = new Map()

  // A thin tree that already names the request needs no OCR (#3625).
  const wantOCR = opts.ocr === "always" || (opts.ocr !== false && candidates.length < THIN_TREE
    && !(opts.request && namesRequest(opts.request, candidates)))
  if (!wantOCR) {
    return {
      app: snap.app, window: snap.window ?? null,
      candidates, elements: snap.elements, usedOCR: false, ocrRects, ocrWords,
    }
  }

  try {
    const out = await guardedOcr(() => run(HELPER, ["ocr"], { maxBuffer: 8 * 1024 * 1024, timeout: OCR_END_MS }), OCR_WAIT_MS)
    // Gate closed (#3846): the tree's answer stands.
    if (!out) return { app: snap.app, window: snap.window ?? null, candidates, elements: snap.elements, usedOCR: false, ocrRects, ocrWords }
    const raw = out.stdout
    const read = JSON.parse(raw) as {
      hits: Array<{ text: string; x: number; y: number; width: number; height: number; confidence: number
        words?: Array<{ text: string; x: number; y: number; width: number; height: number }> }>
    }
    // Ids continue past the tree's, so a candidate id still identifies
    // exactly one thing across both sources.
    let nextId = Math.max(0, ...snap.elements.map((e) => e.id)) + 1
    const textCandidates: UICandidate[] = []
    for (const hit of read.hits) {
      // Low-confidence OCR is usually icon edges read as punctuation.
      if (hit.confidence < 0.5 || hit.text.length < 2) continue
      const id = nextId++
      ocrRects.set(id, { x: hit.x, y: hit.y, width: hit.width, height: hit.height })
      if (hit.words?.length) ocrWords.set(id, hit.words.map((w) => ({ text: w.text, rect: { x: w.x, y: w.y, width: w.width, height: w.height } })))
      textCandidates.push({
        id,
        // A distinct role, so the model is told this is text that was READ
        // off the screen rather than a control the app declared.
        role: "OCRText",
        label: hit.text,
        value: null,
        enabled: true,
      })
      if (textCandidates.length >= (opts.max ?? 60)) break
    }
    return {
      app: snap.app, window: snap.window ?? null,
      candidates: [...candidates, ...textCandidates],
      elements: snap.elements, usedOCR: textCandidates.length > 0, ocrRects, ocrWords,
    }
  } catch (e) {
    // OCR is the fallback; if it fails the tree's answer still stands.
    return {
      app: snap.app, window: snap.window ?? null,
      candidates, elements: snap.elements, usedOCR: false, ocrRects, ocrWords,
      ...(e instanceof OcrLate ? { ocrLate: true } : {}),
    }
  }
}

/** Resolve a chosen candidate id to a screen rect, from either source. */
export function rectFor(
  read: ScreenRead,
  id: number,
): { x: number; y: number; width: number; height: number } | null {
  const el = read.elements.find((e) => e.id === id)
  if (el) return { x: el.x, y: el.y, width: el.width, height: el.height }
  return read.ocrRects.get(id) ?? null
}
