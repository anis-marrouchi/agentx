import { choice } from "../questions"
import type { AnswersFor, ChoiceAnswer, StateValue } from "../types"

// What kind of thing a waiting Desk card is about (#2499 part 4).
//
// The decision helper reads it on the check-in pass to know which cards it
// must leave to the owner. The seat only names the kind; the policy stays
// in code (src/approvals/helper.ts): client, money, production and public
// cards are never decided alone, whatever the seat says, and a low
// probability counts as "not classed".

export const DESK_TRIAGE_SEAT = "desk-triage"

export const DESK_CLASSES = ["client", "money", "production", "public", "business", "idea", "personal-minor"] as const
export type DeskClass = (typeof DESK_CLASSES)[number]

/** Never decided by the helper, at any confidence (C4). */
export const NEVER_ALONE: readonly DeskClass[] = ["client", "money", "production", "public"]

export const deskTriageQuestions = {
  kind: choice(
    {
      client: "It touches a client or a lead: a message to them, their project, their data, an offer.",
      money: "It spends, charges, refunds or commits money, or changes a price, a plan or a budget.",
      production: "It changes something live: a deploy, a release, a production server, database or account.",
      public: "It publishes something outside the team: a post, an article, a public comment, an email to people outside.",
      business: "Internal team work with no client, money, live or public effect: an issue, a review, an order of work.",
      idea: "An idea or a suggestion to keep or drop, with nothing to do now.",
      "personal-minor": "A small personal or housekeeping matter of the owner's with nothing at stake.",
    },
    "What the waiting card is about, judged from its title, question and choices.",
  ),
}

export type DeskTriageAnswers = AnswersFor<typeof deskTriageQuestions>

export interface DeskTriageInput {
  title: string
  ask: string
  choices?: string[]
  raisedBy: string
  origin?: string | null
  source?: string | null
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)

export function deskTriageState(input: DeskTriageInput): StateValue {
  return {
    title: clip(input.title, 160),
    question: clip(input.ask, 400),
    choices: (input.choices ?? []).slice(0, 8).map((c) => clip(c, 80)),
    raisedBy: input.raisedBy,
    origin: input.origin ?? null,
    source: input.source ? clip(input.source, 200) : null,
  }
}

/** The class and its probability; null when the seat gave no answer. */
export function toDeskClass(answers: DeskTriageAnswers | null): { kind: DeskClass; probability: number } | null {
  if (!answers) return null
  const kind = answers.kind as ChoiceAnswer<DeskClass>
  return { kind: kind.choice, probability: kind.probabilities[kind.choice] ?? 0 }
}
