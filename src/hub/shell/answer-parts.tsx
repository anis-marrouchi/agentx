// The Hub parts an agent's answer may draw with OpenUI Lang (#3081). Each
// part is ours and follows orca-design (grey chrome, hairlines, colour only
// for state); OpenUI only reads the arguments and places the parts. A part's
// arguments are positional, in the order of its props below, so the order
// is part of the language the agent writes: add new props at the end.
import { createElement, useContext, useRef, useState } from "react"
import { createLibrary, defineComponent, steps, useIsStreaming, z } from "./openui"
import { AnswerSendContext, askedBy, formMessage, sendGate } from "./answer-send"
import { cn } from "../ui/cn"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip"
import { DataView, UsageMeter, type UsageWindowPart } from "../ui/views"
import type { FC, FormEvent, ReactNode } from "react"
import type { Schema } from "./openui"

type Draw<P> = FC<{ props: P; renderNode: (value: unknown) => ReactNode }>

/** A part draws only once its arguments fit its props: while a reply
 *  streams, a part can arrive half written (a chart series with no values
 *  yet), and it waits instead of breaking the answer. */
function part<P>(config: { name: string; description: string; props: Schema; component: Draw<P> }) {
  // An action arrives already turned into a plan of steps, which is not
  // the shape its schema describes, so it is left out of the check.
  const fits = (v: unknown) => {
    const { action: _plan, ...rest } = (v ?? {}) as Record<string, unknown>
    return (config.props as unknown as { safeParse(v: unknown): { success: boolean } }).safeParse(rest).success
  }
  const Whole = config.component
  const component: Draw<P> = (a) => (fits(a.props) ? <Whole {...a} /> : null)
  return defineComponent<P>({ ...config, component })
}

const Text = part<{ text: string }>({
  name: "Text",
  description: "A line of plain text",
  props: z.object({ text: z.string() }),
  component: ({ props }) => <p className="text-sm">{props.text}</p>,
})

const Usage = part<{ windows: UsageWindowPart[]; title?: string }>({
  name: "UsageMeter",
  description: "Share of each usage window used, with a forecast to its reset",
  props: z.object({
    windows: z.array(z.object({
      id: z.string(),
      label: z.string().describe("The account and the window, in words"),
      used: z.number().min(0).max(1).describe("Share used, 0 to 1"),
      startAt: z.number().describe("Window start, ms since epoch"),
      resetsAt: z.number().describe("Window reset, ms since epoch"),
      active: z.boolean(),
    })),
    title: z.string().optional(),
  }),
  component: ({ props }) => <UsageMeter windows={props.windows} now={Date.now()} title={props.title} />,
})

const MetricsRow = part<{ items: { label: string; value: string; change?: string }[] }>({
  name: "MetricsRow",
  description: "Two to four key numbers side by side",
  props: z.object({
    items: z.array(z.object({
      label: z.string(),
      value: z.string().describe("The number with its unit, as it should read"),
      change: z.string().optional().describe("A short change, e.g. +12% on last week"),
    })).min(1).max(4),
  }),
  component: ({ props }) => (
    // Hairlines are the 1px gaps over the border colour.
    <dl data-slot="metrics-row" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none">
      {props.items.map((m, i) => (
        <div key={i} data-slot="metric" className="flex min-w-0 flex-col gap-0.5 bg-background p-3 max-sm:odd:last:col-span-2">
          <dt className="truncate text-xs text-muted-foreground">{m.label}</dt>
          <dd className="text-lg font-medium tabular-nums [overflow-wrap:anywhere]">{m.value}</dd>
          {m.change && <dd className="text-[11px] text-muted-foreground">{m.change}</dd>}
        </div>
      ))}
    </dl>
  ),
})

type Series = { name: string; values: number[] }
const TONES = ["bg-foreground/70", "bg-foreground/35", "bg-foreground/15"]
const STROKES = ["stroke-foreground/80", "stroke-foreground/45", "stroke-foreground/20"]
const num = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 })

function chartSummary(labels: string[], series: Series[]): string {
  let best: { s: string; l: string; v: number } | null = null
  for (const s of series) s.values.forEach((v, i) => { if (!best || v > best.v) best = { s: s.name, l: labels[i] ?? "", v } })
  const b = best as { s: string; l: string; v: number } | null
  return b ? "Highest: " + b.l + (series.length > 1 ? " (" + b.s + ")" : "") + ", " + num(b.v) : "No numbers"
}

function Bars({ labels, series }: { labels: string[]; series: Series[] }) {
  const max = Math.max(1e-9, ...series.flatMap((s) => s.values.map((v) => Math.max(0, v))))
  return (
    <div className="flex h-40 items-end gap-1.5 sm:gap-3">
      {labels.map((l, i) => (
        <div key={i} className="flex h-full min-w-0 flex-1 items-end justify-center gap-0.5">
          {series.map((s, k) => {
            const v = s.values[i] ?? 0
            const sentence = l + (series.length > 1 ? ", " + s.name : "") + ": " + num(v)
            return (
              <Tooltip key={k}>
                <TooltipTrigger asChild>
                  <button type="button" data-slot="chart-bar" aria-label={sentence}
                    className={cn("w-full max-w-10 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", TONES[k])}
                    style={{ height: (Math.max(0, v) / max) * 100 + "%", minHeight: 2 }} />
                </TooltipTrigger>
                <TooltipContent>{sentence}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function Lines({ labels, series, summary }: { labels: string[]; series: Series[]; summary: string }) {
  const all = series.flatMap((s) => s.values)
  const lo = Math.min(0, ...all)
  const hi = Math.max(lo + 1e-9, ...all)
  // Each point sits over the middle of its label below.
  const x = (i: number) => ((i + 0.5) / labels.length) * 100
  const y = (v: number) => 40 - ((v - lo) / (hi - lo)) * 40
  return (
    <svg data-slot="chart-lines" role="img" aria-label={summary} viewBox="0 0 100 40" preserveAspectRatio="none" className="h-40 w-full overflow-visible">
      {series.map((s, k) => (
        s.values.length === 1
          ? <line key={k} data-slot="chart-dot" x1={x(0)} y1={y(s.values[0])} x2={x(0)} y2={y(s.values[0])} strokeWidth={6} strokeLinecap="round" vectorEffect="non-scaling-stroke" className={STROKES[k]} />
          : <polyline key={k} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" className={STROKES[k]}
              points={s.values.map((v, i) => x(i) + "," + y(v)).join(" ")} />
      ))}
    </svg>
  )
}

const Chart = part<{ title: string; kind: "bar" | "line"; labels: string[]; series: Series[]; summary?: string }>({
  name: "Chart",
  description: "Numbers over a few labels, as bars (compare) or a line (trend); a table is one click away",
  props: z.object({
    title: z.string(),
    kind: z.enum(["bar", "line"]),
    labels: z.array(z.string()).min(1),
    series: z.array(z.object({ name: z.string(), values: z.array(z.number()) })).min(1).max(3),
    summary: z.string().optional().describe("One line that answers the question the chart is for"),
  }),
  component: ({ props }) => {
    const summary = props.summary ?? chartSummary(props.labels, props.series)
    const table = {
      columns: ["", ...props.series.map((s) => s.name)],
      rows: props.labels.map((l, i) => ({ key: String(i), cells: [l, ...props.series.map((s) => (s.values[i] == null ? "-" : num(s.values[i])))] })),
    }
    return (
      <DataView name="answer-chart" title={props.title} summary={summary} table={table} chartIcon={props.kind === "bar" ? "chart-column" : "chart-line"}>
        <div className="flex flex-col gap-2">
          {props.kind === "bar" ? <Bars labels={props.labels} series={props.series} /> : <Lines labels={props.labels} series={props.series} summary={summary} />}
          <div className="flex gap-1.5 sm:gap-3">
            {props.labels.map((l, i) => <span key={i} className="min-w-0 flex-1 truncate text-center text-[11px] text-muted-foreground">{l}</span>)}
          </div>
          {props.series.length > 1 && (
            <ul aria-label="Key" className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              {props.series.map((s, k) => <li key={k} className="inline-flex items-center gap-1.5"><span className={cn("size-2 rounded-sm", TONES[k])} />{s.name}</li>)}
            </ul>
          )}
        </div>
      </DataView>
    )
  },
})

const Cards = part<{ items: { title: string; body?: string; meta?: string }[] }>({
  name: "Cards",
  description: "A few options or items to compare, one short card each",
  props: z.object({
    items: z.array(z.object({
      title: z.string(),
      body: z.string().optional(),
      meta: z.string().optional().describe("A short fact line, e.g. price or rating"),
    })).min(1),
  }),
  component: ({ props }) => (
    <ul data-slot="answer-cards" className="grid gap-2 sm:grid-cols-2">
      {props.items.map((c, i) => (
        <li key={i} data-slot="answer-card" className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3 shadow-xs">
          <span className="text-[13px] font-medium [overflow-wrap:anywhere]">{c.title}</span>
          {c.body && <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{c.body}</span>}
          {c.meta && <span className="text-[11px] tabular-nums text-muted-foreground">{c.meta}</span>}
        </li>
      ))}
    </ul>
  ),
})

const FIELD = "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none disabled:cursor-not-allowed disabled:opacity-60 md:text-sm"

type FormProps = { title: string; fields: { label: string; kind: "text" | "number" | "date" | "select"; options?: string[]; placeholder?: string }[]; submit?: string; action?: unknown }

const FORM_NOTE = { idle: "", sending: "Sending…", sent: "Sent to the chat.", failed: "Not sent. Try again.", off: "Answer in the chat for now." }

/** Sending (#3081 PR 3): the button sends the answers as the next message
 *  of the chat, once. The lead line is the @ToAssistant message, or the
 *  form's title. Where the page gives no send, or while the answer is
 *  still written, the form is drawn only. */
function AnswerForm({ props }: { props: FormProps }) {
  const send = useContext(AnswerSendContext)
  const streaming = useIsStreaming()
  const gate = useRef(sendGate()).current
  const [note, setNote] = useState<keyof typeof FORM_NOTE>("idle")
  const live = !!send && !streaming
  const locked = !live || note === "sending" || note === "sent"
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    // A second tap before the button locks sends nothing (sendGate).
    if (!send || gate.state !== "idle") return
    const data = new FormData(e.currentTarget)
    const asked = askedBy(props.action)
    const message = formMessage(asked?.message ?? props.title, props.fields.map((f, i) => [f.label, String(data.get("f" + i) ?? "")]), asked?.context)
    setNote("sending")
    void gate.run(() => send(message)).then((ok) => setNote(ok ? "sent" : "failed"))
  }
  const shown = live ? FORM_NOTE[note] : FORM_NOTE.off
  return (
    <form data-slot="answer-form" aria-label={props.title} onSubmit={onSubmit} className="flex flex-col gap-3 rounded-xl border border-border p-4 shadow-xs">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-[13px] font-medium">{props.title}</h3>
        <p role="status" className="text-xs text-muted-foreground empty:hidden">{shown}</p>
      </div>
      {props.fields.map((f, i) => (
        <label key={i} className="flex flex-col gap-1.5 text-xs">
          <span>{f.label}</span>
          {f.kind === "select"
            ? <select name={"f" + i} disabled={locked} className={FIELD}>{(f.options ?? []).map((o) => <option key={o}>{o}</option>)}</select>
            : <input name={"f" + i} disabled={locked} type={f.kind} placeholder={f.placeholder} className={FIELD} />}
        </label>
      ))}
      <button type="submit" disabled={locked} className="inline-flex h-9 items-center justify-center self-start rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50">
        {props.submit ?? "Send"}
      </button>
    </form>
  )
}

const Form = part<FormProps>({
  name: "Form",
  description: "Fields the user should fill in; the button sends the answers as the user's next message",
  props: z.object({
    title: z.string(),
    fields: z.array(z.object({
      label: z.string(),
      kind: z.enum(["text", "number", "date", "select"]),
      options: z.array(z.string()).optional().describe("The choices, for kind select"),
      placeholder: z.string().optional(),
    })).min(1),
    submit: z.string().optional().describe("The button's words, default Send"),
    action: z.union([steps.ToAssistant.ref]).optional().describe("The first line of the message sent, default the title"),
  }),
  component: ({ props }) => <AnswerForm props={props} />,
})

const PARTS = [Text, Usage, MetricsRow, Chart, Cards, Form]

const Stack = defineComponent<{ children: unknown[] }>({
  name: "Stack",
  description: "Parts one under the other",
  props: z.object({ children: z.array(z.union(PARTS.map((p) => p.ref))) }),
  component: ({ props, renderNode }) => createElement("div", { className: "flex flex-col gap-3" }, renderNode(props.children)),
})

/** The only parts an answer may use. */
export const answerLibrary = createLibrary({ components: [Stack, ...PARTS], root: "Stack" })

/** Builds the system-prompt rule block from answerLibrary.prompt() (local,
 *  no cloud: true). Checked in via `pnpm gen:openui-prompt` so the daemon
 *  never imports @openuidev/react-lang at runtime (#3081 PR 2). */
export function buildHubUiPrompt(): string {
  return answerLibrary.prompt({
    preamble: [
      "[Hub UI replies]",
      "Markdown is the default on the Hub. Include a fenced ```openui block only when the answer is data-shaped (key numbers, comparisons, charts, dashboards, or a form to fill in); otherwise reply in plain markdown. You may write normal markdown before and after the block. Put a dashboard in one ```openui block (for example MetricsRow, Chart and Cards under one Stack), not separate blocks.",
    ].join("\n"),
    additionalRules: [
      "Wrap every OpenUI program in a ```openui ... ``` fenced block (never ```openui-lang or bare code).",
      "Use UI only for data-shaped answers (numbers, comparisons, charts, dashboards, forms); use plain markdown for prose, explanations, code, and short replies.",
      "Never invent data: only draw numbers, labels or options from the conversation, tools or user request.",
    ],
  })
}
