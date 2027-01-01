import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { _resetDecisionBackendsForTesting, registerDecisionBackend } from "../../src/decisions/backend"
import { createMockDecisionBackend } from "../../src/decisions/backends/mock"
import { createSimpleJevBackend } from "../../src/decisions/backends/simple-jev"
import { configureDecisions, resetDecisionsRuntime } from "../../src/decisions/seat"
import { ORB_SIDE_SEAT, PLACES, bestPlace, boxAt, parseLook, sideQuestions, sideState, toSideAsk, type SideLook } from "../../src/decisions/seats/orb-side"
import { SIDE_TIMEOUT_MS, handleVoiceSide } from "../../src/daemon/voice-side"
import { isControlPost } from "../../src/daemon/mesh-auth"

// The orb's side model (#3942): the rules around the model.

const area = { x: 0, y: 25, width: 1440, height: 875 }
const look = (over: Partial<SideLook> = {}): SideLook => ({
  area,
  at: { side: "right", height: 1 },
  size: "auto",
  pointer: { x: 100, y: 450 },
  // The editor on the right two thirds, the left is free.
  windows: [{ rect: { x: 480, y: 25, width: 960, height: 875 }, front: true }],
  talk: { state: "speaking", words: "When?", answer: "At 9:40." },
  picture: false,
  ...over,
})
const pick = (choice: string, pMax = 0.9) => ({ type: "choice", choice, pMax, confidence: pMax, probabilities: {} })

describe("the place, chosen by the rules", () => {
  it("is the least covered one, the nearest of equals", () => {
    expect(bestPlace(look())).toEqual({ side: "left", height: 1 })
    expect(bestPlace(look({ at: { side: "right", height: 0 } }))).toEqual({ side: "left", height: 0 })
    // The pointer counts as the person's place of work.
    expect(bestPlace(look({ at: { side: "right", height: 0.5 } }))).not.toEqual({ side: "left", height: 0.5 })
    expect(bestPlace(look({ at: { side: "right", height: 0.5 }, pointer: null }))).toEqual({ side: "left", height: 0.5 })
  })
  it("prefers a window behind over the one in use", () => {
    const split = [{ rect: { x: 0, y: 25, width: 720, height: 875 }, front: false }, { rect: { x: 720, y: 25, width: 720, height: 875 }, front: true }]
    expect(bestPlace(look({ windows: split }))).toEqual({ side: "left", height: 1 })
  })
  it("does not change when nothing is covered, or everything is as bad", () => {
    expect(bestPlace(look({ at: { side: "left", height: 1 } }))).toBeNull()
    expect(bestPlace(look({ windows: [{ rect: area, front: true }], pointer: null }))).toBeNull()
  })
  it("keeps every shape on the screen", () => {
    for (const at of PLACES) for (const size of ["orb", "words", "picture"] as const) {
      const b = boxAt(area, at, size)
      expect(b.x).toBeGreaterThanOrEqual(area.x)
      expect(b.y).toBeGreaterThanOrEqual(area.y)
      expect(b.x + b.width).toBeLessThanOrEqual(area.x + area.width)
      expect(b.y + b.height).toBeLessThanOrEqual(area.y + area.height)
    }
  })
})

describe("the question", () => {
  it("offers the picture only when there is one, never full screen, and no size before the answer", () => {
    const sizes = (l: SideLook) => Object.keys((sideQuestions(l) as any)?.size?.criteria ?? {})
    expect(sizes(look())).toEqual(["orb", "words"])
    expect(sizes(look({ picture: true }))).toEqual(["orb", "words", "picture"])
    expect(sizes(look({ talk: { state: "thinking", words: "When?", answer: "" } }))).toEqual([])
  })
  it("tells the model the talk, and nothing about the screen", () => {
    expect(sideState(look())).toEqual({ talk: { state: "speaking", personSaid: "When?", answer: "At 9:40." }, drawingReady: false })
  })
})

describe("the answer", () => {
  const free = look({ at: { side: "left", height: 1 } })
  it("becomes one call with the rules' place and the model's size", () => {
    expect(toSideAsk({ size: pick("words") }, look())).toEqual({ at: { side: "left", height: 1 }, size: "words" })
    expect(toSideAsk(null, look())).toEqual({ at: { side: "left", height: 1 } })
  })
  it("gives no size when it is unsure, unknown, the same, or not on offer", () => {
    for (const a of [pick("words", 0.4), pick("full"), pick("constructor"), pick("picture")]) expect(toSideAsk({ size: a }, free)).toBeNull()
    expect(toSideAsk({ size: pick("words") }, { ...free, size: "words" })).toBeNull()
    expect(toSideAsk({ place: pick("right_top") }, free)).toBeNull()
  })
})

describe("what the app sends", () => {
  it("is checked field by field and cut to size", () => {
    expect(parseLook(null)).toBeNull()
    expect(parseLook({ area, at: { side: "up", height: 0 } })).toBeNull()
    const l = parseLook({
      area, at: { side: "left", height: 7 }, size: "huge", pointer: { x: "1" }, picture: "yes",
      windows: [{ rect: { x: 0, y: 0, width: -1, height: 5 } }, ...Array(50).fill({ app: "secret", rect: area, title: "secret" })],
      talk: { state: "speaking", words: "w".repeat(9999), answer: 4 },
    })!
    expect(l).toMatchObject({ at: { side: "left", height: 1 }, size: "auto", pointer: null, picture: false })
    expect(l.windows.length).toBeLessThanOrEqual(20)
    expect(l.talk.words.length).toBe(300)
    expect(JSON.stringify(l)).not.toContain("secret")
  })
})

describe("/voice/side", () => {
  const post = (body: unknown) => handleVoiceSide("POST", async () => body)
  let rows: any[]
  const on = (mode: "off" | "shadow" | "active", backend = createMockDecisionBackend({ answers: { size: { probabilities: { words: 1 } } } })) => {
    registerDecisionBackend("side-test", () => backend)
    configureDecisions({ enabled: true, seats: { [ORB_SIDE_SEAT]: { mode, backend: "side-test" } }, store: { recordCall: (r: any) => (rows.push(r), "id") } as any })
  }
  beforeEach(() => { rows = [] })
  afterEach(() => { resetDecisionsRuntime(); _resetDecisionBackendsForTesting() })

  it("answers with one change, and never writes the talk down", async () => {
    on("active")
    expect(await post(look())).toEqual({ status: 200, body: { ask: { at: { side: "left", height: 1 }, size: "words" } } })
    expect(rows).toHaveLength(1)
    expect(rows[0].keepState).toBe(false)
  })
  it("says nothing in shadow or when off", async () => {
    on("shadow")
    expect((await post(look())).body).toEqual({ ask: null })
    on("off")
    expect((await post(look())).body).toEqual({ ask: null })
    expect(rows).toHaveLength(1)
  })
  it("leaves the rules to decide alone when the model fails", async () => {
    on("active", createMockDecisionBackend({ fail: new Error("down") }))
    expect((await post(look())).body).toEqual({ ask: { at: { side: "left", height: 1 } } })
  })
  it("asks no model before there is an answer, and still makes room", async () => {
    on("active")
    expect((await post(look({ talk: { state: "thinking", words: "When?", answer: "" } }))).body).toEqual({ ask: { at: { side: "left", height: 1 } } })
    expect(rows).toHaveLength(0)
  })
  it("says where the orb is, when the model is sure enough, and never before an answer", () => {
    expect(Object.keys(sideQuestions(look())!)).toEqual(["size", "where"])
    for (const where of ["stay", "follow", "beside"]) expect(toSideAsk({ where: pick(where) }, look())).toMatchObject({ where })
    expect(toSideAsk({ where: pick("follow", 0.4) }, look())).not.toHaveProperty("where")
    expect(toSideAsk({ where: pick("elsewhere") }, look())).not.toHaveProperty("where")
  })
  it("marks the thing a line names, only while it is on, and never sends the line on", async () => {
    const lines: string[] = []
    const thing = { x: 1, y: 2, width: 3, height: 4 }
    const said = { show: async (l: string) => (lines.push(l), l ? thing : null), pointedNow: () => null }
    on("active")
    expect((await handleVoiceSide("POST", async () => ({ line: "Press Save." }), said)).body).toEqual({ thing })
    expect((await handleVoiceSide("POST", async () => ({ line: "" }), said)).body).toEqual({ thing: null })
    await handleVoiceSide("POST", async () => ({ line: "a".repeat(5000) }), said)
    expect(lines.at(-1)).toHaveLength(400)
    for (const mode of ["shadow", "off"] as const) {
      on(mode)
      expect((await handleVoiceSide("POST", async () => ({ line: "Press Save." }), said)).body).toEqual({ thing: null })
    }
    expect(lines).toHaveLength(3)
    expect(rows).toHaveLength(0)
  })
  it("goes beside what an agent points at, once there is an answer", async () => {
    const thing = { x: 1, y: 2, width: 3, height: 4 }
    const said = { show: async () => null, pointedNow: () => thing }
    on("active")
    expect((await handleVoiceSide("POST", async () => look(), said)).body).toMatchObject({ ask: { where: "beside", thing } })
    expect((await handleVoiceSide("POST", async () => look({ talk: { state: "thinking", words: "Where?", answer: "" } }), said)).body).not.toHaveProperty("ask.where")
    on("shadow")
    expect((await handleVoiceSide("POST", async () => look(), said)).body).toEqual({ ask: null })
  })
  it("says whether it is on and who answers, refuses a broken look, and needs the mesh token off the box", async () => {
    on("active")
    expect((await handleVoiceSide("GET", async () => null)).body).toEqual({ mode: "active", backend: "side-test", backends: ["side-test"] })
    expect((await post({})).status).toBe(400)
    expect(isControlPost("/voice/side")).toBe(true)
  })
})

describe("/voice/side, when a service fails (#3942)", () => {
  type Way = "answers" | "fails" | "hangs" | "no key"
  let rows: any[]
  let asked: string[]
  /** The real adapter over a made-up network. */
  const service = (name: string, way: Way) => registerDecisionBackend(name, () => createSimpleJevBackend({
    name,
    model: "m",
    ...(way === "no key" ? { apiKeyEnv: "AGENTX_TEST_NO_SUCH_KEY" } : {}),
    fetchImpl: (async () => {
      asked.push(name)
      if (way === "hangs") return new Promise(() => {})
      if (way === "fails") return new Response("down", { status: 503 })
      const sure = (pick: string, ...rest: string[]) => ({ type: "choice", choice: pick, probabilities: Object.fromEntries([[pick, 1], ...rest.map((r) => [r, 0])]) })
      return Response.json({ answers: { size: sure("words", "orb"), where: sure("stay", "follow", "beside") }, usage: {} })
    }) as typeof fetch,
  }))
  const on = (jev: Way, typesafe: Way, backend?: string) => {
    service("jev", jev)
    service("typesafe", typesafe)
    service("own", "fails")
    configureDecisions({ enabled: true, seats: { [ORB_SIDE_SEAT]: { mode: "active", ...(backend ? { backend } : {}) } }, store: { recordCall: (r: any) => (rows.push(r), "id") } as any })
  }
  const post = async () => (await handleVoiceSide("POST", async () => look())).body as { ask: object }
  const get = async () => (await handleVoiceSide("GET", async () => null)).body
  const timed = async () => { const t = performance.now(); const body = await post(); return { body, ms: performance.now() - t } }
  beforeEach(() => { rows = []; asked = [] })
  afterEach(() => { resetDecisionsRuntime(); _resetDecisionBackendsForTesting() })

  it("asks only the first when it answers", async () => {
    on("answers", "answers")
    expect((await post()).ask).toMatchObject({ size: "words" })
    expect(asked).toEqual(["jev"])
  })
  it("first fails: the second answers, and both tries are recorded without the talk", async () => {
    on("fails", "answers")
    expect((await post()).ask).toMatchObject({ size: "words" })
    expect(asked).toEqual(["jev", "typesafe"])
    expect(rows.map((r) => [r.backend, Boolean(r.error), r.keepState])).toEqual([["jev", true, false], ["typesafe", false, false]])
  })
  it("first is late: the second still answers inside the limit", async () => {
    on("hangs", "answers")
    const { body, ms } = await timed()
    expect(body.ask).toMatchObject({ size: "words" })
    expect(asked).toEqual(["jev", "typesafe"])
    expect(ms).toBeLessThan(SIDE_TIMEOUT_MS)
  })
  it("both fail, or both are late: the rules alone, and no longer than the limit", async () => {
    on("fails", "fails")
    expect(await post()).toEqual({ ask: { at: { side: "left", height: 1 } } })
    on("hangs", "hangs")
    const { body, ms } = await timed()
    expect(body).toEqual({ ask: { at: { side: "left", height: 1 } } })
    expect(ms).toBeLessThan(SIDE_TIMEOUT_MS + 300)
  })
  it("the service named in the config goes first, the other stands in", async () => {
    on("answers", "fails", "typesafe")
    await post()
    expect(asked).toEqual(["typesafe", "jev"])
    expect(await get()).toMatchObject({ backend: "typesafe", backends: ["typesafe", "jev"] })
  })
  it("a backend of your own is asked alone: the words go to no service you did not choose", async () => {
    on("answers", "answers", "own")
    expect(await post()).toEqual({ ask: { at: { side: "left", height: 1 } } })
    expect(asked).toEqual(["own"])
  })
  it("sends nothing to a service without a key, and does not name it", async () => {
    on("no key", "answers")
    expect((await post()).ask).toMatchObject({ size: "words" })
    expect(asked).toEqual(["typesafe"])
    expect(await get()).toMatchObject({ backends: ["typesafe"] })
    on("no key", "no key")
    asked = []
    expect(await post()).toEqual({ ask: { at: { side: "left", height: 1 } } })
    expect(asked).toEqual([])
    expect(await get()).toMatchObject({ backends: [] })
  })
  it("also when the config names that service", async () => {
    on("answers", "no key", "typesafe")
    expect((await post()).ask).toMatchObject({ size: "words" })
    expect(asked).toEqual(["jev"])
    expect(await get()).toMatchObject({ backend: "jev", backends: ["jev"] })
  })
})
