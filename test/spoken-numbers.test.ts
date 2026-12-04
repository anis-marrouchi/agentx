import { describe, it, expect } from "vitest"
import { sayNumbers, numberWords, idWords } from "../src/voice/spoken-numbers"
import { speakable } from "../src/voice/sentences"
import { toSpeakable } from "../src/voice/speakable"

// #2856: the orb mumbled whenever a number came in the text it read.

describe("numberWords and idWords", () => {
  it("says whole numbers", () => {
    expect(numberWords(0)).toBe("zero")
    expect(numberWords(17)).toBe("seventeen")
    expect(numberWords(42)).toBe("forty-two")
    expect(numberWords(360)).toBe("three hundred sixty")
    expect(numberWords(2852)).toBe("two thousand eight hundred fifty-two")
    expect(numberWords(1500000)).toBe("one million five hundred thousand")
  })

  it("says four-digit ids in pairs", () => {
    expect(idWords("2852")).toBe("twenty-eight fifty-two")
    expect(idWords("2805")).toBe("twenty-eight oh five")
    expect(idWords("2800")).toBe("twenty-eight hundred")
    expect(idWords("2000")).toBe("two thousand")
    expect(idWords("236")).toBe("two hundred thirty-six")
  })
})

describe("sayNumbers", () => {
  it("says issue, PR and merge request refs", () => {
    expect(sayNumbers("I opened #2852 for it.")).toBe("I opened number twenty-eight fifty-two for it.")
    expect(sayNumbers("PR #2851 is green.")).toBe("PR twenty-eight fifty-one is green.")
    expect(sayNumbers("See anis-marrouchi/agentx#2856 now.")).toBe("See number twenty-eight fifty-six now.")
    expect(sayNumbers("Hakim passed !236 today.")).toBe("Hakim passed merge request two hundred thirty-six today.")
  })

  it("says versions once, with the word version", () => {
    expect(sayNumbers("It is on 0.360.1 now.")).toBe("It is on version zero point three six zero point one now.")
    expect(sayNumbers("Install v0.358.1 first.")).toBe("Install version zero point three five eight point one first.")
    expect(sayNumbers("The release 1.2.3-beta.1 is out.")).toBe("The release one point two point three is out.")
  })

  it("drops commit shas", () => {
    expect(sayNumbers("PR #2851 @382b8afd1 is green.")).toBe("PR twenty-eight fifty-one is green.")
    expect(sayNumbers("It merged at d47f699a2 this morning.")).toBe("It merged this morning.")
    expect(sayNumbers("Commit 382b8afd1 is in.")).toBe("Commit is in.")
  })

  it("keeps words that only look like hex, and plain long numbers", () => {
    expect(sayNumbers("We added a facade.")).toBe("We added a facade.")
    expect(sayNumbers("The id is 1234567.")).toBe("The id is one million two hundred thirty-four thousand five hundred sixty-seven.")
  })

  it("says times", () => {
    expect(sayNumbers("It started at 06:47Z.")).toBe("It started at six forty-seven UTC.")
    expect(sayNumbers("Ready by 14:05 UTC.")).toBe("Ready by fourteen oh five UTC.")
    expect(sayNumbers("The call is at 9:00.")).toBe("The call is at nine o'clock.")
    expect(sayNumbers("At 10:30:15 it failed.")).toBe("At ten thirty it failed.")
  })

  it("says dates", () => {
    expect(sayNumbers("Due 2026-12-01 for it.")).toBe("Due December first, twenty twenty-six for it.")
    expect(sayNumbers("It ran 2026-12-01T06:47Z.")).toBe("It ran December first, twenty twenty-six, at six forty-seven UTC.")
    expect(sayNumbers("Due 12-02 at 10:00Z.")).toBe("Due December second at ten o'clock UTC.")
  })

  it("says counts, percents, ranges, units and decimals", () => {
    expect(sayNumbers("Tests: 17/17 passed, 3 failed.")).toBe("Tests: seventeen of seventeen passed, three failed.")
    expect(sayNumbers("CPU is at 85% now.")).toBe("CPU is at eighty-five percent now.")
    expect(sayNumbers("It took 2.5 hours.")).toBe("It took two point five hours.")
    expect(sayNumbers("First audio came in 850ms.")).toBe("First audio came in eight hundred fifty milliseconds.")
    expect(sayNumbers("It takes 10–20 minutes.")).toBe("It takes ten to twenty minutes.")
    expect(sayNumbers("There are 1,234 rows.")).toBe("There are one thousand two hundred thirty-four rows.")
    expect(sayNumbers("This is the 3rd try.")).toBe("This is the third try.")
  })

  it("says symbols as words", () => {
    expect(sayNumbers("It is ~40 rows.")).toBe("It is about forty rows.")
    expect(sayNumbers("Draft → Ready.")).toBe("Draft to Ready.")
  })

  it("leaves a French or Arabic line's digits alone, but drops shas", () => {
    expect(sayNumbers("La version est 0.360.1 et le commit 382b8afd1 est prêt.")).toBe("La version est 0.360.1 et le commit est prêt.")
    expect(sayNumbers("الإصدار 0.360.1 جاهز")).toBe("الإصدار 0.360.1 جاهز")
  })

  it("leaves a line with no numbers as it is", () => {
    expect(sayNumbers("All done. Nothing needs you.")).toBe("All done. Nothing needs you.")
  })
})

describe("spoken paths use it", () => {
  it("the orb's sentence path says numbers as words", () => {
    expect(speakable("**PR #2851** is on 0.360.1 since 06:47Z, 17/17 green."))
      .toBe("PR twenty-eight fifty-one is on version zero point three six zero point one since six forty-seven UTC, seventeen of seventeen green.")
  })

  it("the widget reply path says numbers as words", () => {
    expect(toSpeakable("Issue #2856 is open. 3 tests run at 06:47Z."))
      .toBe("Issue twenty-eight fifty-six is open. three tests run at six forty-seven UTC.")
  })

  it("the text passed in is not changed", () => {
    const shown = "PR #2851 @382b8afd1 is on 0.360.1."
    speakable(shown)
    toSpeakable(shown)
    expect(shown).toBe("PR #2851 @382b8afd1 is on 0.360.1.")
  })
})

// #3061: Anis heard ElevenLabs mumble the node version number.
describe("ElevenLabs gets words, not digits or ids (#3061)", () => {
  it("says a version once, parts of three digits digit by digit", () => {
    expect(sayNumbers("The node runs 0.387.0 now.")).toBe("The node runs version zero point three eight seven point zero now.")
    expect(sayNumbers("Version 0.387.0 is live.")).toBe("Version zero point three eight seven point zero is live.")
    expect(sayNumbers("The node version is v0.387.0.")).toBe("The node version is zero point three eight seven point zero.")
    expect(sayNumbers("Release: 0.387.0-rc.1")).toBe("Release: zero point three eight seven point zero")
    expect(sayNumbers("Node v22.11.0 is installed.")).toBe("Node version twenty-two point eleven point zero is installed.")
  })

  it("says percents and times as words", () => {
    expect(sayNumbers("Disk at 87%, CPU 12.5%.")).toBe("Disk at eighty-seven percent, CPU twelve point five percent.")
    expect(sayNumbers("Live at 06:41Z, checked 14:05 UTC.")).toBe("Live at six forty-one UTC, checked fourteen oh five UTC.")
  })

  it("says an AgentX id's kind instead of spelling it", () => {
    expect(sayNumbers("Request req-01M8DW6K08PBBZZDBJ6BM0X01C is done.")).toBe("Request is done.")
    expect(sayNumbers("I closed prm-mwx2qbu9-9c7876 today.")).toBe("I closed promise today.")
    expect(sayNumbers("Sent on dlg-mx8m5l1p-bc39a8b6.")).toBe("Sent on chat.")
    expect(sayNumbers("The req-docs page is fine.")).toBe("The req-docs page is fine.")
  })

  it("drops a sha with its brackets", () => {
    expect(sayNumbers("Live on 0.387.0 (5a3b9c1d2).")).toBe("Live on version zero point three eight seven point zero.")
  })

  it("keeps a version written as inline code", () => {
    expect(toSpeakable("The Mac is on `0.387.0`, see `npm run x`."))
      .toBe("The Mac is on version zero point three eight seven point zero, see.")
  })

  it("keeps a time, percent, prerelease or AgentX id in inline code, not other code", () => {
    expect(toSpeakable("At `06:41`, disk `87%`, on `0.388.0-rc.1`, see `prm-mwx2qbu9`."))
      .toBe("At six forty-one, disk eighty-seven percent, on version zero point three eight eight point zero, see promise.")
    expect(toSpeakable("Run `npm test` (`26a3c83d1`) and `req-docs` first.")).toBe("Run and first.")
  })

  it("is safe to run twice, as the ElevenLabs calls do", () => {
    const once = speakable("PR #2851 is on 0.387.0 at 06:41Z, 87% done.")
    expect(sayNumbers(once)).toBe(once)
  })
})
