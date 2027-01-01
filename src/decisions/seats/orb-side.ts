import type { Rect } from "@/voice/presence"
import { choice } from "../questions"
import type { ChoiceAnswer, Questions, StateValue } from "../types"

// The side model of the orb (#3942): during a talk it may move the orb or
// change its size, so that it does not sit on what the person works on.
//
// The rules here choose the place: from the boxes of the open windows they work
// out what the shape would cover at each of six places, and take a better one
// when there is one. The model chooses the size, which needs the talk's
// meaning: is there something to read, or to look at? Asked for
// the place too (bench/orb-side.ts --place), the best model only agreed with the
// rules, and it would have to be told what is open on the screen.
//
// So only the talk goes to the model. The windows, the pointer and the place
// stay on this machine, and no app name or window title is ever read.

export const ORB_SIDE_SEAT = "orb-side"

export type OrbSize = "orb" | "words" | "picture"
/** "auto": nobody has chosen a size in this talk; the words follow the pointer and the setting. */
export type OrbSizeNow = OrbSize | "auto"
const SIZES: readonly OrbSize[] = ["orb", "words", "picture"]
/** At its own place, with the pointer, or beside the thing that is explained. */
export type OrbWhere = "stay" | "follow" | "beside"
const WHERES: readonly OrbWhere[] = ["stay", "follow", "beside"]

/** An open window: its box, and whether the person works in it. */
export interface SideWindow { rect: Rect; front: boolean }
export interface SideLook {
  /** The part of the orb's screen it may rest on, in screen points. */
  area: Rect
  /** Where the ball is: its side, and its height from 0 (top) to 1 (bottom). */
  at: { side: "left" | "right"; height: number }
  size: OrbSizeNow
  pointer: { x: number; y: number } | null
  /** Front to back. */
  windows: SideWindow[]
  talk: { state: string; words: string; answer: string }
  /** There is a picture that can be shown. */
  picture: boolean
}

/** What the orb is asked to do; what is left out stays as it is. */
export interface SideAsk {
  size?: OrbSize
  at?: { side: "left" | "right"; height: number }
  where?: OrbWhere
  /** What an agent has just pointed at, on the screen: the orb goes beside it. */
  thing?: Rect
}

const MAX_WINDOWS = 20
const MAX_WORDS = 300
const MAX_ANSWER = 400

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})
const clip = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "")

function rectFrom(v: unknown): Rect | null {
  const { x, y, width, height } = obj(v)
  return num(x) && num(y) && num(width) && num(height) && width > 0 && height > 0 ? { x, y, width, height } : null
}

/** What the app sent, checked field by field; null when there is no screen or no place. */
export function parseLook(raw: unknown): SideLook | null {
  const o = obj(raw)
  const area = rectFrom(o.area)
  const at = obj(o.at)
  if (!area || (at.side !== "left" && at.side !== "right") || !num(at.height)) return null
  const p = obj(o.pointer)
  const talk = obj(o.talk)
  const windows: SideWindow[] = []
  for (const w of Array.isArray(o.windows) ? o.windows.slice(0, MAX_WINDOWS) : []) {
    const rect = rectFrom(obj(w).rect)
    if (rect) windows.push({ rect, front: obj(w).front === true })
  }
  return {
    area,
    at: { side: at.side, height: Math.max(0, Math.min(1, at.height)) },
    size: SIZES.includes(o.size as OrbSize) ? (o.size as OrbSize) : "auto",
    pointer: num(p.x) && num(p.y) ? { x: p.x, y: p.y } : null,
    windows,
    talk: { state: clip(talk.state, 20), words: clip(talk.words, MAX_WORDS), answer: clip(talk.answer, MAX_ANSWER) },
    picture: o.picture === true,
  }
}

// --- The rules ---

const CELL = 70 // the ball and its glow (orb-place.ts)
/** About what the shape takes on the screen in each size (orb-shape.js). */
const BOX: Record<OrbSize, { width: number; height: number }> = {
  orb: { width: CELL, height: CELL },
  words: { width: 320, height: 150 },
  picture: { width: 528, height: 350 },
}
const ROOM = 24 // kept free around the pointer
const COVERS = 0.15 // less than this part of the shape over a window does not count

/** Where the ball may go: three heights on each side. */
export const PLACES = (["left", "right"] as const).flatMap((side) => [0, 0.5, 1].map((height) => ({ side, height })))

/** The box the shape takes at a place: from the ball towards the middle of the screen. */
export function boxAt(area: Rect, at: { side: "left" | "right"; height: number }, size: OrbSize): Rect {
  const { width, height } = BOX[size]
  const top = area.y + at.height * Math.max(0, area.height - CELL)
  const up = top + CELL / 2 > area.y + area.height / 2
  return {
    x: at.side === "left" ? area.x : area.x + area.width - width,
    y: up ? top + CELL - height : top,
    width,
    height,
  }
}

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/** What is under a box: 0 nothing, 1 a window behind, 2 the window in use, 3 the pointer. */
export function under(look: SideLook, box: Rect): 0 | 1 | 2 | 3 {
  const p = look.pointer
  if (p && p.x > box.x - ROOM && p.x < box.x + box.width + ROOM && p.y > box.y - ROOM && p.y < box.y + box.height + ROOM) return 3
  const hit = look.windows.filter((w) => overlap(box, w.rect) / (box.width * box.height) >= COVERS)
  return hit.some((w) => w.front) ? 2 : hit.length ? 1 : 0
}

/** The size the places are judged for: the largest one the orb may soon have,
 *  so that it does not have to move again once it opens. */
const judged = (look: SideLook): OrbSize => (look.picture ? "picture" : "words")

/** Where to go so that less is covered: the least covered place, the nearest of equals. Null: it stays. */
export function bestPlace(look: SideLook): { side: "left" | "right"; height: number } | null {
  const size = judged(look)
  const cost = (at: { side: "left" | "right"; height: number }) => under(look, boxAt(look.area, at, size))
  const far = (at: { side: "left" | "right"; height: number }) => (at.side === look.at.side ? 0 : 2) + Math.abs(at.height - look.at.height)
  const best = [...PLACES].sort((a, b) => cost(a) - cost(b) || far(a) - far(b))[0]
  return cost(best) < cost(look.at) ? { ...best } : null
}

// --- The question ---

const SIZE_WORDS: Record<OrbSize, string> = {
  orb: "Only the small ball. Right when there is nothing worth reading: small talk, a short confirmation, or the person is speaking.",
  words: "The ball and its words. Right when the answer has something to read or keep: a name, a number, a time, a list, a step to follow.",
  picture: "The drawing, the largest. Right when the answer explains something that is seen: a diagram, a map, a chart, a place, how parts fit together.",
}

const WHERE_WORDS: Record<OrbWhere, string> = {
  stay: "At its own place. Right for a plain talk: an answer, a fact, a number, news, small talk, or anything that is not on the person's screen now.",
  follow: "With the person's mouse pointer. Right when the person acts and the agent guides or watches them: a demo, a tour, or steps the person does now on their screen.",
  beside: "Beside one thing on the screen, which is marked. Right when the answer explains where something on the screen is or what it does: a button, a menu, a field, a part of a window.",
}

/** The questions for this talk; null before there is an answer: until then the size follows the talk by itself. */
export function sideQuestions(look: SideLook): Questions | null {
  if (!look.talk.answer) return null
  const sizes = SIZES.filter((s) => s !== "picture" || look.picture)
  return {
    size: choice(Object.fromEntries(sizes.map((s) => [s, SIZE_WORDS[s]])), "What should the orb show for this answer?"),
    where: choice({ ...WHERE_WORDS }, "Where should the orb be while this answer is said?"),
  }
}

/** All that the model is told. */
export function sideState(look: SideLook): StateValue {
  return { talk: { state: look.talk.state, personSaid: look.talk.words, answer: look.talk.answer }, drawingReady: look.picture }
}

/** Under this, the model is not sure enough to change the size. */
export const SURE = 0.5

/** The rules' place and the model's size as one call to the element; null: nothing changes.
 *  Without an answer the rules decide alone. Only names from the lists above pass. */
export function toSideAsk(answers: Record<string, unknown> | null, look: SideLook): SideAsk | null {
  const at = bestPlace(look)
  const ask: SideAsk = at ? { at } : {}
  const size = answers?.size as ChoiceAnswer | undefined
  if (size && size.pMax >= SURE && SIZES.includes(size.choice as OrbSize) && size.choice !== look.size && (size.choice !== "picture" || look.picture)) {
    ask.size = size.choice as OrbSize
  }
  const where = answers?.where as ChoiceAnswer | undefined
  if (where && where.pMax >= SURE && WHERES.includes(where.choice as OrbWhere)) ask.where = where.choice as OrbWhere
  return Object.keys(ask).length ? ask : null
}
