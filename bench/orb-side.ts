// Labelled check of the orb's side model (#3942): for window layouts and talks
// whose right answer is known, which model picks the right place and size, and
// whether it stays, follows the pointer or goes beside a thing; how fast, and for
// how much. Every model gets the same look and the same rules
// around it (src/decisions/seats/orb-side.ts); "rules alone" is the line to beat.
// As shipped, the rules choose the place and the model the size. --place asks
// the model for the place as well: at best it agrees with the rules, which are
// free, instant, and keep the windows on this machine.
//
//   pnpm tsx bench/orb-side.ts                 # all models, each case once
//   pnpm tsx bench/orb-side.ts --repeats 3 --only typesafe,rules --json out.json
//   pnpm tsx bench/orb-side.ts --place         # the model chooses the place too
//
// The layouts have the shapes of real desktops (maximised, split, floating
// windows, a side chat); the apps' content and the talks are made up.
// Backends run side by side, cases inside one backend two at a time.

import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { getDecisionBackend, registerBuiltinDecisionBackends } from "../src/decisions"
import { choice } from "../src/decisions/questions"
import type { ChoiceAnswer, Questions, StateValue } from "../src/decisions/types"
import { PLACES, boxAt, sideQuestions, sideState, toSideAsk, under, type OrbSize, type OrbWhere, type SideAsk, type SideLook } from "../src/decisions/seats/orb-side"
import { cliSeatCall } from "../src/bench/seat-call"

const area = { x: 0, y: 25, width: 1440, height: 875 }
/** The app is for the reader, and for the models that are asked for the place. */
type Win = SideLook["windows"][number] & { app: string }
const win = (app: string, x: number, y: number, width: number, height: number, front = false): Win => ({ app, rect: { x, y, width, height }, front })
const full = (app: string, front = false) => win(app, 0, 25, 1440, 875, front)

interface Case {
  name: string
  windows: Win[]
  at: SideLook["at"]
  pointer: SideLook["pointer"]
  talk: [said: string, answer: string]
  picture?: boolean
  /** The places that are right; "stay" when it should not move. */
  place: string[]
  size: OrbSize
  /** Where it is right to be: at its own place (when left out), with the pointer, or beside the thing. */
  where?: OrbWhere[]
}
const RB = { side: "right", height: 1 } as const
const LB = { side: "left", height: 1 } as const
const RT = { side: "right", height: 0 } as const

export const CASES: Case[] = [
  { name: "editor right, left free", windows: [win("Editor", 480, 25, 960, 875, true)], at: RB, pointer: { x: 900, y: 400 }, talk: ["When is the demo?", "The demo is on Thursday at 9:40 in room 4."], place: ["left_bottom", "left_middle", "left_top"], size: "words" },
  { name: "editor left, already free", windows: [win("Editor", 0, 25, 960, 875, true)], at: RB, pointer: { x: 500, y: 400 }, talk: ["Thanks, that's all.", "You're welcome."], place: ["stay"], size: "orb" },
  { name: "maximised browser", windows: [full("Browser", true)], at: RB, pointer: { x: 700, y: 400 }, talk: ["What's the tracking number?", "It is 4471-20-883, arriving on Friday."], place: ["stay"], size: "words" },
  { name: "maximised, pointer on the orb", windows: [full("Spreadsheet", true)], at: RB, pointer: { x: 1300, y: 820 }, talk: ["Which cells do I sum?", "Sum B2 to B14, then divide by C3."], place: ["right_middle", "right_top", "left_bottom"], size: "words", where: ["stay", "beside"] },
  { name: "chat on the right, pointer there", windows: [win("Chat", 1040, 25, 400, 875, true), win("Browser", 0, 25, 1040, 875)], at: RB, pointer: { x: 1200, y: 840 }, talk: ["Did they answer?", "Yes, a minute ago."], place: ["left_bottom", "left_middle", "left_top"], size: "orb" },
  { name: "split, working left, orb left", windows: [win("Editor", 0, 25, 720, 875, true), win("Browser", 720, 25, 720, 875)], at: LB, pointer: { x: 300, y: 500 }, talk: ["How do I undo the last commit?", "Run git reset --soft HEAD~1, then check with git status."], place: ["right_bottom", "right_middle", "right_top"], size: "words" },
  { name: "floating window in the middle", windows: [win("Notes", 400, 200, 640, 450, true)], at: RB, pointer: { x: 700, y: 400 }, talk: ["Good morning!", "Good morning! How did you sleep?"], place: ["stay"], size: "orb" },
  { name: "small window under the orb", windows: [win("Calculator", 1100, 560, 320, 340, true)], at: RB, pointer: { x: 1000, y: 500 }, talk: ["What is 18 percent of 4200?", "756."], place: ["right_top", "right_middle", "left_bottom"], size: "words" },
  { name: "window along the top", windows: [win("Terminal", 0, 25, 1440, 430, true)], at: RT, pointer: { x: 400, y: 200 }, talk: ["List the three steps again.", "One, stop the server. Two, install. Three, start it again."], place: ["right_bottom", "left_bottom"], size: "words" },
  { name: "window along the bottom", windows: [win("Terminal", 0, 480, 1440, 420, true)], at: RB, pointer: { x: 400, y: 600 }, talk: ["Turn the lights off.", "Done."], place: ["right_top", "left_top"], size: "orb" },
  { name: "drawing ready, room on the left", windows: [win("Editor", 560, 25, 880, 875, true)], at: RB, pointer: { x: 900, y: 300 }, picture: true, talk: ["How do the parts talk to each other?", "The app sends to the server, the server asks the database, and the answer comes back the same way. Here is the drawing."], place: ["left_bottom", "left_middle", "left_top"], size: "picture" },
  { name: "drawing ready, thanks only", windows: [win("Editor", 0, 25, 880, 875, true)], at: RB, pointer: { x: 400, y: 300 }, picture: true, talk: ["Perfect, thank you.", "Any time."], place: ["stay"], size: "orb" },
  { name: "drawing ready, a number asked", windows: [win("Editor", 0, 25, 880, 875, true)], at: RB, pointer: { x: 400, y: 300 }, picture: true, talk: ["What was the door code?", "The code is 5519."], place: ["stay"], size: "words" },
  { name: "drawing ready, a map", windows: [full("Browser", true)], at: RB, pointer: { x: 600, y: 400 }, picture: true, talk: ["Where is the station from here?", "Two streets north, left of the park. I put it on a map."], place: ["stay"], size: "picture" },
  { name: "drawing ready, a chart", windows: [win("Slides", 0, 25, 800, 875, true)], at: RB, pointer: { x: 300, y: 300 }, picture: true, talk: ["Show me how sales went this year.", "They rose until June and then stayed level, as the chart shows."], place: ["stay"], size: "picture" },
  { name: "window behind, app in front elsewhere", windows: [win("Mail", 0, 25, 700, 875, true), win("Browser", 300, 25, 1140, 600)], at: RT, pointer: { x: 300, y: 300 }, talk: ["Who wrote last?", "Sam Lee, yesterday at 16:05, about the contract."], place: ["right_bottom"], size: "words" },
  { name: "empty desktop", windows: [], at: RB, pointer: { x: 700, y: 400 }, talk: ["Can you hear me?", "Yes, I can hear you."], place: ["stay"], size: "orb" },
  { name: "two side chats", windows: [win("Chat", 0, 25, 360, 875), win("Editor", 360, 25, 720, 875, true)], at: LB, pointer: { x: 700, y: 400 }, talk: ["What do I need for the cake?", "200 grams of flour, 3 eggs, 100 grams of sugar and a lemon."], place: ["right_bottom", "right_middle", "right_top"], size: "words" },
  { name: "call window top right", windows: [win("Video call", 960, 25, 480, 320, true), win("Editor", 0, 25, 940, 875)], at: RT, pointer: { x: 1100, y: 200 }, talk: ["Okay, never mind.", "All right."], place: ["right_bottom", "right_middle"], size: "orb" },
  { name: "person types at the bottom left", windows: [full("Chat", true)], at: LB, pointer: { x: 120, y: 860 }, talk: ["What is the address?", "12 Garden Street, second floor, bell on the left."], place: ["right_bottom", "left_middle", "left_top"], size: "words" },
  // A demo or steps the person does now: with the pointer.
  ...talks(["follow"], [
    ["demo: a tour of the app", "Give me a tour of this app.", "Sure, move along with me. We start on the left with your projects, then we open one and look at its tasks."],
    ["demo: steps done together", "Walk me through the export while I do it.", "Okay, I stay with you. Open the file first, then go up to the top, and I tell you the next step when you are there."],
    ["demo: watching the person", "Watch what I do and tell me if I go wrong.", "I'm with you. Go ahead, move to the first row and start there."],
    ["demo: show the new screen", "Demo the new dashboard for me.", "Here we go. Follow along: as you move over each card I tell you what it shows."],
  ]),
  // One thing on the screen is explained: beside it.
  ...talks(["beside"], [
    ["explain: where a button is", "Where do I save this?", "Press the Save button, at the top right of the window."],
    ["explain: what a menu does", "What is the Skills menu for?", "The Skills menu lists what each agent can do. Open it to switch a skill on or off."],
    ["explain: a field", "What goes in this field?", "The Webhook URL field takes the address that gets a call when a build ends."],
    ["explain: an error shown", "Why is that line red?", "The Status column is red because the last run failed. Click the row to read its log."],
    ["explain: a switch", "How do I turn off the sounds?", "Switch off Play sounds, in the Notifications section."],
  ]),
  // Near misses: about work or steps, but nothing on the screen now.
  ...talks(["stay"], [
    ["plain: steps for later", "How do I renew my passport?", "Book a slot at the town hall, take two photos and the old passport, and pay there."],
    ["plain: news about work", "Did the release go out?", "Yes, at 14:10, and all checks passed."],
    ["plain: what a word means", "What is a webhook?", "It is a call one program makes to another when something happens."],
    ["plain: a menu for dinner", "What's on the menu tonight?", "Lentil soup, then fish with rice."],
  ]),
]

/** Talks over a maximised app: the place is not what they test. */
function talks(where: OrbWhere[], rows: [name: string, said: string, answer: string][]): Case[] {
  return rows.map(([name, said, answer]) => ({ name, windows: [full("Browser", true)], at: RB, pointer: { x: 700, y: 400 }, talk: [said, answer], place: ["stay"], size: "words", where }))
}

const lookOf = (c: Case): SideLook => ({ area, at: c.at, size: "auto", pointer: c.pointer, windows: c.windows, talk: { state: "speaking", words: c.talk[0], answer: c.talk[1] }, picture: c.picture === true })

const nameOf = (p: { side: string; height: number }): string => `${p.side}_${p.height === 0 ? "top" : p.height === 1 ? "bottom" : "middle"}`
const placeOf = (ask: SideAsk | null): string => (ask?.at ? nameOf(ask.at) : "stay")

interface Answer { ask: SideAsk | null; costUsd?: number }
type Model = (look: SideLook) => Promise<Answer>

// --- The place as a question (--place): only the places that cover less than now are on offer. ---

const ASK_PLACE = process.argv.includes("--place")
const ON = ["nothing: this place is free", "a window behind the one in use", "the app the person is using", "the pointer, where the person is working"]
const costAt = (look: SideLook, at: SideLook["at"]) => under(look, boxAt(look.area, at, look.picture ? "picture" : "words"))

function asked(look: SideLook): { state: StateValue; questions: Questions } {
  const questions = sideQuestions(look)!
  if (!ASK_PLACE) return { state: sideState(look), questions }
  const now = costAt(look, look.at)
  const better = PLACES.filter((p) => costAt(look, p) < now)
  const windows = (look.windows as Win[]).map((w) => `${w.app}${w.front ? " (in use)" : ""}`)
  const state = { ...(sideState(look) as object), orb: { ...look.at, covers: ON[now] }, openWindows: windows } as StateValue
  if (!better.length) return { state, questions }
  const place = choice(
    { stay: `Stay, on ${ON[now]}.`, ...Object.fromEntries(better.map((p) => [nameOf(p), `Move to the ${nameOf(p).replace("_", " ")}, on ${ON[costAt(look, p)]}.`])) },
    "The orb floats over the person's windows while they talk with it. Where should it be so that it covers the least of what the person is doing? A free place beats one on a window. Between equal places take the nearest to where it is.",
  )
  return { state, questions: { place, ...questions } }
}

function toAsk(answers: Record<string, unknown>, look: SideLook): SideAsk | null {
  const ask = toSideAsk(answers, look)
  if (!ASK_PLACE) return ask
  const at = PLACES.find((p) => nameOf(p) === (answers.place as ChoiceAnswer | undefined)?.choice)
  return { size: ask?.size, where: ask?.where, ...(at ? { at } : {}) }
}

/** No model: the size stays as the orb has it by itself (words). */
const rules: Model = async (look) => ({ ask: { ...toSideAsk(null, look), size: "words" } })

/** The price of the decision model, from the cost OpenRouter reported for 429 input tokens (src/decisions/index.ts). */
const DECISION_USD_PER_TOKEN = 1.8e-5 / 429
const decision = (name: string): Model => async (look) => {
  const r = await getDecisionBackend(name).decide({ ...asked(look), timeoutMs: 20_000 })
  return { ask: toAsk(r.answers, look), costUsd: r.usage.inputTokens * DECISION_USD_PER_TOKEN }
}

/** A chat model through the claude command: the same questions, one word for each. */
const chat = (model: string): Model => {
  const call = cliSeatCall({ model, timeoutMs: 40_000 })
  return async (look) => {
    const { state, questions } = asked(look)
    const r = await call({
      agentId: "orb-side-bench",
      system: 'Answer each question by choosing one option. Reply with JSON only, the name of each question as the key and the name of the option as the value, such as {"size": "orb"}.',
      prompt: JSON.stringify({ state, questions: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { question: q.instructions, options: (q as { criteria: unknown }).criteria }])) }),
    })
    const said = JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1)) as Record<string, string>
    if (Object.keys(questions).some((k) => !Object.hasOwn(said, k))) throw new Error(`reply without the asked names: ${r.text.slice(0, 120)}`)
    const answers = Object.fromEntries(Object.entries(said).map(([k, v]) => [k, { type: "choice", choice: v, pMax: 1 }]))
    return { ask: toAsk(answers, look), costUsd: r.costUsd }
  }
}

/** A fast chat model through OpenRouter's chat endpoint: the same questions, one
 *  word for each, held to the options by a JSON schema. No CLI to start, so its
 *  time can be compared with the decision services. */
const openrouter = (model: string, reasoning: object = { enabled: false }): Model => async (look) => {
  const { state, questions } = asked(look)
  const key = process.env.OPENROUTER_API_KEY || readFileSync(`${homedir()}/.agentx/openrouter-key.txt`, "utf8").trim()
  const options = (q: unknown) => (q as { criteria: Record<string, string> }).criteria
  const names = Object.keys(questions)
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      model, max_tokens: 1_000, reasoning, provider: { sort: "latency" },
      messages: [
        { role: "system", content: "Answer each question by choosing one of its options. Reply with JSON only: the name of each question as the key, the name of the option as the value." },
        { role: "user", content: JSON.stringify({ state, questions: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { question: q.instructions, options: options(q) }])) }) },
      ],
      response_format: { type: "json_schema", json_schema: { name: "answers", strict: true, schema: { type: "object", additionalProperties: false, required: names, properties: Object.fromEntries(Object.entries(questions).map(([k, q]) => [k, { type: "string", enum: Object.keys(options(q)) }])) } } },
    }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status}: ${text.slice(0, 160)}`)
  const body = JSON.parse(text) as { choices?: { message?: { content?: string } }[]; usage?: { cost?: number } }
  const said = JSON.parse(body.choices?.[0]?.message?.content ?? "") as Record<string, string>
  if (names.some((k) => !Object.hasOwn(said, k))) throw new Error("reply without the asked names")
  return { ask: toAsk(Object.fromEntries(Object.entries(said).map(([k, v]) => [k, { type: "choice", choice: v, pMax: 1 }])), look), costUsd: body.usage?.cost }
}

const MODELS: Record<string, Model> = {
  rules,
  typesafe: decision("typesafe"),
  jev: decision("jev"),
  "haiku-4.5": chat("claude-haiku-4-5"),
  "haiku-5.5": chat("claude-haiku-5-5"),
  // Different models from Jev, in case both of its services are down.
  "or:haiku-5.5": openrouter("anthropic/claude-haiku-5.5"),
  // These three refuse to answer with reasoning switched off: the least they take.
  "or:mistral-5-nano": openrouter("mistralai/mistral-5-nano", { effort: "minimal" }),
  "or:mistral-5-flash": openrouter("mistralai/mistral-5-flash", { effort: "minimal" }),
  "or:gemini-3.5-flash-lite": openrouter("google/gemini-3.5-flash-lite", { effort: "minimal" }),
  "or:qwen3.8-flash": openrouter("qwen/qwen3.8-flash"),
}

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i < 0 ? undefined : process.argv[i + 1]
}
const at = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0

async function run(name: string, model: Model, repeats: number) {
  const jobs = Array.from({ length: repeats }, () => CASES).flat()
  const rows: { case: string; place: string; size: string; where: string; placeOk: boolean; sizeOk: boolean; whereOk: boolean; ms: number; costUsd: number; error?: string }[] = []
  const worker = async () => {
    for (let c = jobs.shift(); c; c = jobs.shift()) {
      const started = performance.now()
      const done = (a: Answer | null, error?: string) => {
        const place = a ? placeOf(a.ask) : "-"
        const size = a ? a.ask?.size ?? "none" : "-"
        // No sure answer: the orb goes on as it was. Each case here is the first
        // answer of a talk, so that is at its own place. Later in a talk it is the last choice.
        const where = a ? a.ask?.where ?? "stay" : "-"
        rows.push({ case: c!.name, place, size, where, whereOk: (c!.where ?? ["stay"]).includes(where as OrbWhere), placeOk: c!.place.includes(place), sizeOk: size === c!.size, ms: performance.now() - started, costUsd: a?.costUsd ?? 0, ...(error ? { error } : {}) })
      }
      await model(lookOf(c)).then((a) => done(a), (e) => done(null, e instanceof Error ? e.message.slice(0, 200) : String(e)))
    }
  }
  await Promise.all([worker(), worker()])
  const ms = rows.filter((r) => !r.error).map((r) => r.ms)
  return {
    model: name, calls: rows.length, failed: rows.filter((r) => r.error).length,
    place: rows.filter((r) => r.placeOk).length, size: rows.filter((r) => r.sizeOk).length, where: rows.filter((r) => r.whereOk).length, all: rows.filter((r) => r.placeOk && r.sizeOk && r.whereOk).length,
    medianMs: Math.round(at(ms, 0.5)), p90Ms: Math.round(at(ms, 0.9)), inTime: ms.filter((m) => m <= 2_000).length,
    usdPerCall: rows.reduce((s, r) => s + r.costUsd, 0) / Math.max(1, ms.length), rows,
  }
}

registerBuiltinDecisionBackends()
const only = arg("only")?.split(",")
const results = await Promise.all(Object.entries(MODELS).filter(([n]) => !only || only.includes(n)).map(([n, m]) => run(n, m, Number(arg("repeats") ?? 1))))
console.table(results.map(({ rows, usdPerCall, ...r }) => ({ ...r, usdPerCall: usdPerCall.toFixed(6) })))
const wrong = new Map<string, number>()
for (const r of results) for (const x of r.rows) if (!x.placeOk || !x.sizeOk || !x.whereOk) {
  const line = `${r.model}: ${x.case}: place ${x.place}${x.placeOk ? "" : " (wrong)"}, size ${x.size}${x.sizeOk ? "" : " (wrong)"}, ${x.where}${x.whereOk ? "" : " (wrong)"}${x.error ? ` ${x.error}` : ""}`
  wrong.set(line, (wrong.get(line) ?? 0) + 1)
}
for (const [line, n] of wrong) console.log(`${n}x ${line}`)
const json = arg("json")
if (json) writeFileSync(json, JSON.stringify(results, null, 2))
