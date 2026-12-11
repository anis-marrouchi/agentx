import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { homedir, tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { DEFAULT_TELL_SETTINGS, mediaKey, OwnerGate, ToldBeforeError, ToldLedger } from "../src/notify/told"
import { MessageRouter } from "../src/channels/router"
import { fileAddress, fileMedia } from "../src/channels/file-media"
import { CAPTION_MAX, mediaSendSpec, uploadForm } from "../src/channels/telegram"

// #3209: agentx_send and POST /send take a file and send it through
// router.sendOutbound, so the told gate (#1126) and the same-file check
// (#3188) apply. No agent needs a channel's bot API for a picture.

let tmp: string
let pic: string
let db: Database.Database

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-send-file-"))
  pic = path.join(tmp, "courtyard-v3.png")
  writeFileSync(pic, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  db = new Database(path.join(tmp, "db.sqlite"))
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe("a file as a message", () => {
  it("sends a picture as a photo with the text as its caption", () => {
    expect(fileMedia(pic, "The courtyard, v3")).toEqual({
      type: "image", mimetype: "image/png", url: pic, fileName: "courtyard-v3.png", caption: "The courtyard, v3",
    })
    expect(fileMedia("https://example.com/files/brief.pdf?x=1", "Brief")).toMatchObject({ type: "document", url: "https://example.com/files/brief.pdf?x=1", fileName: "brief.pdf" })
    expect(fileMedia(path.join(tmp, "../" + path.basename(tmp) + "/courtyard-v3.png")).url).toBe(pic)
  })

  it("refuses a missing file with its path", () => {
    expect(() => fileMedia(path.join(tmp, "nope.png"), "x")).toThrow(`File not found: ${path.join(tmp, "nope.png")}`)
  })

  it("makes a relative path absolute where the agent works", () => {
    expect(fileAddress("out/a.png")).toBe(path.resolve("out/a.png"))
    expect(fileAddress("~/a.png")).toBe(path.join(homedir(), "a.png"))
  })
})

describe("on Telegram", () => {
  it("uploads a local file in place of its path", async () => {
    const media = fileMedia(pic, "The courtyard, v3")
    const { method, params } = mediaSendSpec("42", media)
    expect(method).toBe("sendPhoto")
    const form = uploadForm(params, media)
    expect(form.get("chat_id")).toBe("42")
    expect(form.get("caption")).toBe("The courtyard, v3")
    const file = form.get("photo") as File
    expect(file.name).toBe("courtyard-v3.png")
    expect(file.size).toBe(4)
  })

  it("keeps a too-long caption for the text message after the file", () => {
    const { params } = mediaSendSpec("42", { type: "image", url: pic, caption: "x".repeat(CAPTION_MAX + 1) })
    expect(params.caption).toBeUndefined()
  })
})

describe("through the told gate", () => {
  it("records the picture to the owner with its file, and refuses the same file from a second agent", async () => {
    const ledger = new ToldLedger(db)
    const gate = new OwnerGate(ledger, () => ({ ...DEFAULT_TELL_SETTINGS, addresses: ["telegram:42"] }), () => Date.UTC(2026, 11, 9, 14, 42))
    const sent: string[] = []
    const r = new MessageRouter({ getAgent: () => undefined, refusalFor: () => null } as any, { channels: { telegram: { accounts: {} } } } as any, undefined, () => {})
    r.addChannel({
      name: "telegram", start: async () => {}, stop: async () => {}, onMessage: () => {},
      send: vi.fn(async (m: any) => { sent.push(`${m.agentId}:${m.media?.url}`); return "m1" }),
    } as any)
    r.setOwnerGate(gate)

    const text = "The Zitouna courtyard, third version"
    await r.sendOutbound({ channel: "telegram", chatId: "42", agentId: "artist-3d", text, media: fileMedia(pic, text) })
    const rows = ledger.wentOut(0)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ from: "artist-3d", outcome: "sent", media: mediaKey(pic) })

    const err = await r.sendOutbound({ channel: "telegram", chatId: "42", agentId: "pm-agent", text: "Courtyard", media: fileMedia(pic, "Courtyard") }).catch((e) => e)
    expect(err).toBeInstanceOf(ToldBeforeError)
    expect(err.message).toContain("by artist-3d")
    expect(sent).toEqual([`artist-3d:${pic}`])
  })
})
