// The catalog's agent parts (#2755 wave 1): every state of the plan, tool
// call, thinking and approval parts, on invented data.
import { useState } from "react"
import { AgentPlan, ApprovalCard, Icon, Reasoning, ToolCall, planProgress, type PlanStepPart, type ToolCallPart } from "../ui"

const DEMO_PLAN: PlanStepPart[] = [
  { id: "1", title: "Read the failing test", state: "done", owner: "Coder", proof: { href: "https://example.com/pr/12", text: "Proof" }, counts: { adds: 48, dels: 112 } },
  { id: "2", title: "Fix the login redirect", state: "running", owner: "Coder", doneWhen: "the test passes" },
  { id: "3", title: "Review the change", state: "waiting", owner: "Reviewer", note: "Waits for the fix" },
  { id: "4", title: "Old screenshot step", state: "skipped", owner: "Coder" },
  { id: "5", title: "Deploy to staging", state: "pending", owner: "DevOps" },
]
const DEMO_CALLS: ToolCallPart[] = [
  { id: "a", name: "files.read", state: "done", input: { path: "src/login.ts" }, output: "export function login() { … }", durationMs: 300 },
  { id: "b", name: "tests.run", state: "running", input: { file: "test/login.test.ts" } },
  { id: "c", name: "issues.comment", state: "failed", input: { issue: 12, text: "Fixed in #13" }, error: "403 Forbidden: the token cannot comment here", durationMs: 1200 },
  { id: "d", name: "deploy.staging", state: "waiting", input: { branch: "fix-login" } },
]

export function AgentParts() {
  const [answer, setAnswer] = useState<string | null>(null)
  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <p className="text-xs text-muted-foreground">Plan <span className="tabular-nums">{planProgress(DEMO_PLAN)}</span></p>
      <AgentPlan steps={DEMO_PLAN} />
      <div className="flex flex-col gap-2">
        {DEMO_CALLS.map((c, i) => <ToolCall key={c.id} call={c} defaultOpen={i === 2} />)}
      </div>
      <Reasoning reasoning={{ text: "The redirect reads the old cookie name. Rename it in one place and the test should pass.", durationMs: 4000 }} defaultOpen />
      <Reasoning reasoning={{ text: "Looking at the session code…", streaming: true }} />
      <ApprovalCard
        approval={{ id: "q1", title: "Deploy fix-login to staging", facts: [["Suggests", "Yes, the tests pass"], ["If no answer", "It waits until tomorrow"]] }}
        due={<span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Icon name="hourglass" className="size-3.5" />Expires in 4h</span>}
        choices={[{ id: "no", label: "Deny" }, { id: "yes", label: "Approve", primary: true }]}
        onAnswer={(id) => setAnswer(id === "yes" ? "Approved" : "Denied")}
        answer={answer ?? undefined}
      />
      <ApprovalCard approval={{ id: "q2", title: "Send the weekly report", facts: [] }} answer="Approved" />
    </div>
  )
}
