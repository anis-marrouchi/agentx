// #3980: what a drawing on the screen shows now, for the next turn of a talk.
import { describe, expect, it } from "vitest"
import { ScreenMoment, screenNote } from "../src/voice/live/screen-moment"

const talk = (takes = true) => { const said: string[] = []; return { said, relay: (m: string) => (said.push(m), takes) } }

describe("ScreenMoment", () => {
  it("keeps the newest only, and not for ever", () => {
    let at = 1_000_000
    const s = new ScreenMoment(() => at)
    expect(s.now()).toBe("")
    s.take({ text: "It rolls." }, [])
    expect(s.take({ text: " It  has\nlanded. " }, [])).toEqual({ status: 200, body: { talk: false } })
    expect(s.now()).toBe("It has landed.")
    at += 11 * 60_000
    expect(s.now()).toBe("")
    s.take({ text: "It rolls." }, [])
    s.take({ text: "" }, [])
    expect(s.now()).toBe("")
  })

  it("asks an open talk only when Why? was pressed, and says whether one took it", () => {
    const s = new ScreenMoment()
    const open = talk()
    expect(s.take({ text: "It rolls." }, [open]).body).toEqual({ talk: false })
    expect(open.said).toEqual([])
    expect(s.take({ text: "It rolls.", why: true }, [open]).body).toEqual({ talk: true })
    expect(open.said[0]).toContain(screenNote("It rolls."))
    expect(s.take({ text: "It rolls.", why: true }, [talk(false)]).body).toEqual({ talk: false })
    expect(s.take({ text: "It rolls.", why: true }, []).body).toEqual({ talk: false })
    expect(s.take({ text: "", why: true }, [open]).body).toEqual({ talk: false })
    expect(open.said).toHaveLength(1)
  })

  it("asks to explain the part they chose, not why it moves (#3993)", () => {
    const s = new ScreenMoment()
    const open = talk()
    s.take({ text: 'They touched "White": 2.', part: true }, [open])
    expect(open.said).toEqual([])
    expect(s.now()).toBe('They touched "White": 2.')
    expect(s.take({ text: 'They touched "White": 2.', part: true, why: true }, [open]).body).toEqual({ talk: true })
    expect(open.said[0]).toContain('pressed "Explain"')
    expect(open.said[0]).toContain(screenNote('They touched "White": 2.'))
    expect(open.said[0]).not.toContain("at this moment")
  })

  it("refuses what is no moment, and keeps the last one", () => {
    const s = new ScreenMoment()
    s.take({ text: "It rolls." }, [])
    for (const bad of [null, {}, { text: 4 }, { text: "a".repeat(1_001) }]) expect(s.take(bad, []).status).toBe(400)
    expect(s.now()).toBe("It rolls.")
  })
})
