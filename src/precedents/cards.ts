import type { RequestRecord } from "@/requests/store"
import { firstLink } from "@/requests/store"
import { AREAS, areasOfPaths, areasOfText, pathsIn } from "./areas"
import type { NewCard } from "./store"

// --- How each kind of card is written (#2619) ---

export interface MergedPr { repo: string; number: number; title: string; url: string; mergedAt: number; files: string[] }

export function prCard(pr: MergedPr): NewCard {
  return {
    kind: "pr", ref: `${pr.repo}#${pr.number}`, link: pr.url, decision: `Merged: ${pr.title}`,
    areas: areasOfPaths(pr.files), paths: pr.files, project: pr.repo, at: pr.mergedAt,
  }
}

const OUTCOME = { done: "Done", declined: "Declined", dropped: "Dropped" } as const

function firstLine(text: string): string {
  return (text.split("\n").find((l) => l.trim()) ?? "").trim()
}

/** A closed request. The line opens with its outcome, so a dropped or
 *  declined request never reads like a decision that was taken (C3). */
export function requestCard(r: RequestRecord): NewCard | null {
  if (r.state !== "done" && r.state !== "declined" && r.state !== "dropped") return null
  const what = (r.headline?.trim() || firstLine(r.text)).slice(0, 160)
  const why = r.state === "done" ? "" : (r.closeReason ?? "").trim()
  const decision = `${OUTCOME[r.state]}: ${what}${why ? ` (${firstLine(why).slice(0, 100)})` : ""}`
  const link = r.home?.link ?? firstLink(r.evidence ?? "") ?? (r.proof?.kind === "link" ? r.proof.value : null) ?? `request:${r.id}`
  const words = [r.headline ?? "", r.text, r.home?.link ?? ""].join("\n")
  return {
    kind: "request", ref: r.id, link, decision,
    areas: areasOfText(words), paths: pathsIn(words), project: r.project ?? null, at: r.closedAt ?? r.updatedAt,
  }
}

/** The founding rules of a CLAUDE.md: every `##` section whose heading
 *  names a rule. Its first paragraph is the decision line. */
export function ruleCards(claudeMd: string, repo: string, link: string, now: number): NewCard[] {
  const out: NewCard[] = []
  const re = /^##\s+([^\n]*\bRule\b[^\n]*)\n([\s\S]*?)(?=^##\s|(?![\s\S]))/gm
  for (let m = re.exec(claudeMd); m; m = re.exec(claudeMd)) {
    const head = m[1].trim()
    const body = m[2].trim()
    const lead = firstLine(body.replace(/^[-*]\s+/gm, ""))
    const date = /(\d{4}-\d{2}-\d{2})/.exec(head)?.[1]
    const slug = head.replace(/\(.*$/, "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    out.push({
      kind: "rule", ref: `rule:${repo}:${slug}`, link, decision: `${head}: ${lead}`,
      // A lettered rule (Rule A, Rule B) holds for every change in the repo.
      areas: /\bRule [A-Z]\b/.test(head) ? AREAS.map((a) => a.id) : areasOfText(`${head}\n${body}`), paths: [], project: repo, at: date ? Date.parse(`${date}T00:00:00Z`) : now,
    })
  }
  return out
}
