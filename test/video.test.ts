import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { factsOf, idOf, prepareVideo, VideoError } from "../src/video/prepare"
import { isThere, keepVideo, listVideos, readVideo, type Video } from "../src/video/videos"
import { clockOf, findIn, saidBetween, secondsOf, sentencesOf, wordsOf } from "../src/video/words"

const heard = (...words: [from: number, to: number, text: string][]) =>
  ({ transcription: words.map(([from, to, text]) => ({ offsets: { from, to }, text })) })

const TALK = [
  { from: 0, to: 4, text: "Welcome to the tour of the shop." },
  { from: 4, to: 9, text: "First we look at the orders page." },
  { from: 9, to: 15, text: "The price changes when you add a delivery address." },
  { from: 15, to: 20, text: "A refund goes back to the same card." },
]

describe("the words of a video", () => {
  it("joins words into sentences, and leaves out sounds whisper names", () => {
    const words = wordsOf(heard([0, 0, ""], [0, 900, " [Silence]"], [1000, 1400, " Hello"], [1400, 1900, " there."], [2000, 2500, " Look"], [2500, 2900, " here"], [6000, 6400, " again"], [6500, 6600, " ["], [6600, 6700, " Silence"], [6700, 6800, " ]"]))
    expect(sentencesOf(words)).toEqual([
      { from: 1, to: 2, text: "Hello there." },
      { from: 2, to: 4, text: "Look here" }, // a silence ends it too
      { from: 6, to: 8, text: "again" },
    ])
    expect(() => wordsOf({})).toThrow("could not be read")
  })

  it("finds where something is said, and says nothing when it is not", () => {
    expect(findIn(TALK, "When does the delivery price change?")[0]).toMatchObject({ from: 9 })
    expect(findIn(TALK, "refund")[0]).toMatchObject({ from: 15, to: 20 })
    expect(findIn(TALK, "holiday calendar")).toEqual([])
    expect(findIn(TALK, "the")).toEqual([])
    expect(findIn([], "refund")).toEqual([])
  })

  it("finds Arabic with and without vowel signs and the article", () => {
    const said = [{ from: 0, to: 3, text: "مرحبا بكم في المتجر" }, { from: 3, to: 8, text: "يتغيّر السعر عند إضافة العنوان" }, { from: 8, to: 9, text: "شكرا لكم" }]
    expect(findIn(said, "سعر")[0].from).toBe(3)
    expect(findIn(said, "اضافة عنوان")[0].from).toBe(3)
    expect(findIn(said, "الطقس")).toEqual([])
  })

  it("gives the sentences of a part, and reads and writes times", () => {
    expect(saidBetween(TALK, 5, 10).map((s) => s.from)).toEqual([4, 9])
    expect([clockOf(83.6), clockOf(3723), clockOf(-1)]).toEqual(["1:23", "1:02:03", "0:00"])
    expect([secondsOf("1:23"), secondsOf("1:02:03"), secondsOf("83.5"), secondsOf("soon"), secondsOf("1:75")]).toEqual([83, 3723, 83.5, null, null])
  })
})

describe("prepared videos", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "videos-")) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const video = (o: Partial<Video> = {}): Video => ({
    id: "tour-1a2b3c", title: "Tour", file: join(dir, "tour.mp4"), size: 3, seconds: 20, width: 640, height: 360, lang: "en", sentences: TALK, stills: [], made: 1, ...o,
  })

  it("keeps them, lists the newest first, and knows when the file is gone or another one", () => {
    expect(listVideos(join(dir, "none"))).toEqual([])
    keepVideo(video(), dir)
    keepVideo(video({ id: "later", made: 2 }), dir)
    expect(listVideos(dir).map((v) => v.id)).toEqual(["later", "tour-1a2b3c"])
    expect(readVideo("../tour-1a2b3c", dir)).toBeNull()
    expect(isThere(video())).toBe(false)
    writeFileSync(join(dir, "tour.mp4"), "abc")
    expect(isThere(video())).toBe(true)
    writeFileSync(join(dir, "tour.mp4"), "another")
    expect(isThere(video())).toBe(false)
  })

  it("names a video by its file, and two files with one name differ", () => {
    expect(idOf("/a/My Tour (1).mp4")).toMatch(/^my-tour-1-[0-9a-f]{6}$/)
    expect(idOf("/a/tour.mp4")).not.toBe(idOf("/b/tour.mp4"))
    expect(idOf("/a/شرح.mp4")).toMatch(/^video-[0-9a-f]{6}$/)
  })

  it("does not prepare a video twice, and refuses what is not one", async () => {
    writeFileSync(join(dir, "notes.txt"), "x")
    await expect(prepareVideo(join(dir, "notes.txt"), { dir })).rejects.toThrow("not a video Lumen can play")
    await expect(prepareVideo(join(dir, "gone.mp4"), { dir })).rejects.toThrow("there is no file")
    writeFileSync(join(dir, "tour.mp4"), "abc")
    const { realpathSync } = await import("fs")
    const file = realpathSync(join(dir, "tour.mp4"))
    keepVideo(video({ id: idOf(file), file }), dir)
    expect(await prepareVideo(file, { dir })).toMatchObject({ made: false, video: { title: "Tour" } })
  })

  it("reads what ffprobe says", () => {
    const sound = { codec_type: "audio", codec_name: "aac" }
    const picture = { codec_type: "video", codec_name: "h264", width: 640, height: 360 }
    expect(factsOf({ streams: [picture, sound], format: { duration: "20.5" } })).toEqual({ seconds: 20.5, width: 640, height: 360, sound: true })
    expect(factsOf({ streams: [picture], format: { duration: "1" } }).sound).toBe(false)
    expect(() => factsOf({ streams: [sound], format: { duration: "1" } })).toThrow(VideoError)
    expect(() => factsOf({ streams: [{ ...picture, codec_name: "prores" }], format: { duration: "1" } })).toThrow("Make an mp4")
  })
})
