// The one element (#3941): the ball, its two buttons, the words and the picture
// are one shape that grows out of the ball. This file holds its rules and no
// drawing: how large it is in each size, how it moves, and the one control that
// everyone uses to change it. orb.js draws it. Plain JavaScript without a page,
// so it is tested with plain Node (test/orb-shape.test.mjs).
"use strict"
;(() => {
  const SIZES = ["orb", "words", "picture", "full"]
  const STATES = ["idle", "listening", "thinking", "speaking", "callback"]
  const CALLERS = ["voice", "person", "agent", "side"]
  const AGAIN_MS = 4000 // the side model (#3942) moves it at most this often

  // All from the ball's centre, in px. The ball is 21; the bar is 8 more around it.
  const BALL = 21
  const BAR = 29
  const MIC = 43 // the microphone button, towards the inside of the screen
  const SPEAKER = 78
  const LINE = 102 // the line of words in the bar starts here
  const WORDS = 320
  const PICTURE = 520
  const FULL = 49 // in full screen the ball is this far from its corner
  const GAP = 8 // kept free between the shape and the edge of the screen
  const TUCK = 5 // the words start this much inside the bar's lower edge

  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))

  /**
   * How far the shape reaches from the ball, and where the ball is.
   * near (nx, ny) is towards the screen's side, far (fx, fy) towards the inside:
   * the ball never moves because the shape grows, except to the corner in full.
   *
   * @param size  one of SIZES
   * @param at    { x, y, side, up, area, screen }: the ball's place on its screen
   * @param has   { open, line, words }: the two buttons show, the width of the
   *              line in the bar, the height of the words
   */
  function goal(size, at, has) {
    const a = at.area
    const s = at.screen
    const left = at.side === "left"
    const roomX = (left ? a.x + a.width - at.x : at.x - a.x) - GAP
    const roomY = (at.up ? at.y - a.y : a.y + a.height - at.y) - GAP
    const ball = { x: at.x, y: at.y, nx: BAR, ny: BAR, r: 20, pic: 0, full: 0 }
    if (size === "full") {
      return {
        x: left ? s.x + FULL : s.x + s.width - FULL,
        y: at.up ? s.y + s.height - FULL : s.y + FULL,
        nx: FULL, fx: s.width - FULL, ny: FULL, fy: s.height - FULL, r: 0, pic: 1, full: 1,
      }
    }
    if (size === "picture") {
      const wide = Math.min(PICTURE, roomX + BAR, ((roomY - BAR) * 16) / 9)
      return { ...ball, fx: wide - BAR, fy: BAR + (wide * 9) / 16, pic: 1 }
    }
    if (size === "words") {
      return { ...ball, fx: Math.min(WORDS - BAR, roomX), fy: has.words > 0 ? Math.min(BAR - TUCK + has.words, roomY) : BAR }
    }
    const fx = !has.open ? BALL : has.line > 0 ? Math.min(LINE + has.line + 14, WORDS - BAR, roomX) : LINE - 1
    return { ...ball, nx: BALL, fx, ny: BALL, fy: BALL, r: BALL }
  }

  /** The shape's box on the screen; `v` is a goal or where the motion is now. */
  function rectOf(v, side, up) {
    return {
      left: v.x - (side === "left" ? v.nx : v.fx),
      right: v.x + (side === "left" ? v.fx : v.nx),
      top: v.y - (up ? v.fy : v.ny),
      bottom: v.y + (up ? v.ny : v.fy),
    }
  }

  // --- Out of the way ---
  const CLEAR = 12 // kept free between the shape and the text cursor

  /** The same place on the other side of its screen. */
  const across = (at) => ({ ...at, x: 2 * at.area.x + at.area.width - at.x, side: at.side === "left" ? "right" : "left" })

  /** The same ball, and every other way its shape can open there without getting smaller. */
  function turned(size, at, has) {
    const own = goal(size, at, has)
    const side = at.side === "left" ? "right" : "left"
    const ways = [{ ...at, side }, { ...at, up: !at.up }, { ...at, side, up: !at.up }]
    return ways.filter((p) => {
      const g = goal(size, p, has)
      return g.fx + 1 >= own.fx && g.fy + 1 >= own.fy
    })
  }

  /**
   * It never covers the text cursor, and is the ball while the person types.
   * Says what to show instead of `size`, and where; what was asked for stays as
   * it was, so it comes back by itself.
   *
   * @param size  what it would show; `has` as in goal()
   * @param at    its own place; the answer's `at` is this, or the other side.
   *              `near`: it is beside something (#3942), so the ball keeps its
   *              place and only the shape opens another way
   * @param way   { typing, caret, must, stay }: the cursor's box on the screens
   *              or null; `must`: a call, which shows whatever is typed; `stay`:
   *              the place it must keep, as the pointer is on it
   * @returns     { size, at, shut }: `shut` is the ball without its line
   */
  function aside(size, at, has, { typing, caret, must, stay }) {
    const sides = stay ? [stay] : at.near ? [at, ...turned(size, at, has)] : [at, across(at)]
    const ball = { size: "orb", at: sides[0], shut: true }
    const as = { size, at: sides[0], shut: false }
    if (typing && !must) size = "orb"
    // Full screen is asked for to cover everything: only typing ends it.
    else if (!caret || size === "full") return as
    const free = (kind, open) =>
      sides.find((p) => {
        if (!caret) return true
        const r = rectOf(goal(kind, p, { ...has, open }), p.side, p.up)
        return (
          r.right + CLEAR <= caret.x || r.left - CLEAR >= caret.x + caret.width || r.bottom + CLEAR <= caret.y || r.top - CLEAR >= caret.y + caret.height
        )
      })
    const whole = typing && !must ? null : free(size, has.open)
    if (whole) return { ...as, at: whole }
    return must ? as : { ...ball, at: free("orb", false) || sides[0] }
  }

  // --- The motion ---
  // Springs: each starts from where it is, at the speed it has, so a change of
  // mind halfway turns round and never jumps or waits.
  const KEYS = ["x", "y", "nx", "fx", "ny", "fy", "r", "pic", "full"]
  const SOFT = { r: 1, pic: 1, full: 1 } // these never swing past their end
  const STEPS = 8

  const rest = (to) => Object.fromEntries(KEYS.map((k) => [k, { v: to[k], s: 0 }]))

  /** Moves `now` towards `to` for `dt` seconds; false once it has arrived.
   *  `calm` (Reduce motion): there at once. */
  function step(now, to, dt, calm) {
    let moving = false
    for (const k of KEYS) {
      const q = now[k]
      const w = SOFT[k] ? 15 : k === "x" || k === "y" ? 12 : 13.5
      const z = SOFT[k] || to.full ? 1 : 0.84
      for (let i = 0, h = dt / STEPS; i < STEPS && !calm; i++) {
        q.s += (w * w * (to[k] - q.v) - 2 * z * w * q.s) * h
        q.v += q.s * h
      }
      const near = SOFT[k] && k !== "r" ? 0.002 : 0.1
      if (calm || (Math.abs(to[k] - q.v) < near && Math.abs(q.s) < near * 20)) Object.assign(q, { v: to[k], s: 0 })
      else moving = true
    }
    return moving
  }

  // --- The one control ---
  /**
   * Everyone changes the element through this: the voice, the person, an agent,
   * and later the side model (#3942). A call names only what changes:
   *   { state, size, at: { screen, side, height }, content: { kind, title, text } }
   * height is 0 (top) to 1 (bottom). at: { near: { x, y } } instead puts the ball
   * at a point of the screens for now, beside the pointer or a thing (#3942);
   * { near: null } takes it back to its own place, and so does the talk's end;
   * in full screen that waits until full screen is left.
   * Only the side model follows something, and only one call in 4 s starts it:
   * the steps after it are free. The rules check it, may correct it, and say
   * what they did: { ok: true, changed: [] } or { ok: false, why }.
   *
   * @param page { has(kind), put(content), go(at), screens(), now() }
   */
  function element(page) {
    // "auto": the words follow the pointer and the setting, as they always did.
    const want = { state: "idle", size: "auto" }
    let held = {} // what the person chose in this talk: nobody else changes it until the talk is over
    let sideAt = -Infinity
    let following = false // it is beside something for now, not at its own place
    let homeDue = false // it goes home as soon as full screen is left
    const full = (size = want.size) => size === "full" && page.has("picture")

    /** Why it cannot go beside something, or null. */
    function nearNo(ask, by) {
      if (by !== "side") return "only the side model follows something"
      if (!ask.at.near) return null
      if (want.state === "idle") return "no talk to follow for"
      if (full(held.size ? want.size : (ask.size ?? want.size))) return "full screen stays where it is"
      return null
    }

    /** Passes the place on, and knows whether it still follows after it. */
    function move(at, by) {
      const near = at && "near" in at
      if (near ? at.near : at && Object.keys(at).length) {
        following = !!near
        homeDue = false
        return page.go({ ...at, ...(at.height === undefined ? {} : { height: clamp(at.height) }) })
      }
      // Sent home, the talk is over, or the person took hold of it: back to its own place.
      if (near || (following && (want.state === "idle" || (at && by === "person")))) homeDue = true
      if (!homeDue || full()) return
      homeDue = following = false
      page.go({ near: null })
    }

    function call(ask, by = "agent") {
      const no = (why) => ({ ok: false, why })
      if (!ask || typeof ask !== "object") return no("nothing asked")
      if (!CALLERS.includes(by)) return no("unknown caller")
      const { state, content } = ask
      let { size, at } = ask
      if (size !== undefined && !SIZES.includes(size)) return no("unknown size")
      if (state !== undefined && by !== "voice") return no("only the voice sets the state")
      if (state !== undefined && !STATES.includes(state)) return no("unknown state")
      if (at !== undefined && !known(at)) return no("unknown place")
      if (content !== undefined && !["none", "words", "picture"].includes(content?.kind)) return no("unknown content")
      const near = at !== undefined && "near" in at
      const why = near && nearNo(ask, by)
      if (why) return no(why)
      const alone = near && Object.keys(ask).every((k) => k === "at" || ask[k] === undefined)
      if (by === "side" && !(alone && (following || !at.near))) {
        if (page.now() - sideAt < AGAIN_MS) return no("too soon after the last move")
        sideAt = page.now()
      }
      const changed = []
      if (by === "person") {
        // At rest there is no talk to hold it for: kept, it would stop the next talk from showing its picture.
        // A size chosen while it follows holds the place too: it stays where it is until the talk is over.
        if (want.state !== "idle") held = { size: held.size || size !== undefined, at: held.at || at !== undefined || (following && size !== undefined) }
      } else if (by !== "voice") {
        if (held.size && size !== undefined) {
          size = undefined
          changed.push("size kept: the person chose it")
        }
        // Nor does it start to follow something in a size the person chose.
        if (at !== undefined && (held.at || (held.size && at.near))) {
          at = undefined
          changed.push("place kept: the person chose it")
        }
      }
      if (content) page.put(content)
      if ((size === "picture" || size === "full") && !page.has("picture")) {
        size = "words"
        changed.push("no picture: words")
      }
      if (size === "words" && !page.has("words")) {
        size = "orb"
        changed.push("nothing to show: ball")
      }
      // Dropped, not kept for later: the side model asks again once full screen is left.
      if (by === "side" && at !== undefined && !near && full(size ?? want.size)) {
        at = undefined
        changed.push("place kept: full screen")
      }
      if (state) want.state = state
      if (size) want.size = size
      if (state === "idle") {
        held = {}
        // A picture stays until it is put away; the words go back to the setting.
        if (!size && want.size !== "picture" && want.size !== "full") want.size = "auto"
      }
      move(at, by)
      return { ok: true, changed }
    }
    function known(at) {
      if (!at || typeof at !== "object") return false
      const { screen, side, height, near } = at
      if ("near" in at) {
        const point = near === null || (typeof near === "object" && Number.isFinite(near.x) && Number.isFinite(near.y))
        return point && Object.keys(at).length === 1
      }
      return (
        (screen === undefined || (Number.isInteger(screen) && screen >= 0 && screen < page.screens())) &&
        (side === undefined || side === "left" || side === "right") &&
        (height === undefined || Number.isFinite(height))
      )
    }
    return { want, call }
  }

  const api = { BALL, BAR, MIC, SPEAKER, LINE, TUCK, clamp, goal, rectOf, aside, rest, step, element }
  if (typeof module === "object") module.exports = api
  else window.agentxOrbShape = api
})()
