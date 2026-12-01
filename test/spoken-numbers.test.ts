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
    expect(sayNumbers("It is on 0.360.1 now.")).toBe("It is on version zero point three hundred sixty point one now.")
    expect(sayNumbers("Install v0.358.1 first.")).toBe("Install version zero point three hundred fifty-eight point one first.")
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
      .toBe("PR twenty-eight fifty-one is on version zero point three hundred sixty point one since six forty-seven UTC, seventeen of seventeen green.")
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
