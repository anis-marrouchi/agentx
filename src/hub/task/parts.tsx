// --- The Task page's parts (#2101 T1) ---
//
// What TaskPage draws, each from task-data.ts: the stage strip, a folding
// section, the facts, the links, the thread and the skeleton.
// orca-design: grey chrome, colour only for state (recipes §9), hairlines
// between rows, lucide icons, one relative time format in a <time> with
// its full stamp in a tooltip.
import { useState, type ReactNode } from "react"
import { markdownToHtml } from "../../utils/markdown-html"
import { Icon, Skeleton, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"
import { CopyButton } from "../settings/fields"
import {
  EVENT_WORD, eventFailed, foldEvents, shortAgo,
  type Fact, type TaskEvent, type TaskLink, type TaskPost,
} from "./task-data"

/** The full stamp a time's tooltip shows. */
export const stamp = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

/** "5m" in a <time>, the full stamp in its tooltip (C17). */
export function Ago({ at, now, className }: { at: number; now: number; className?: string }) {
  // No time known (a run only its address names): nothing to say.
  if (!at) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={new Date(at).toISOString()} className={cn("tabular-nums", className)}>{shortAgo(at, now)}</time>
      </TooltipTrigger>
      <TooltipContent>{stamp(at)}</TooltipContent>
    </Tooltip>
  )
}

/** Markdown from an agent, escaped first (src/utils/markdown-html.ts). */
export function Prose({ text, className }: { text: string; className?: string }) {
  return (
    <div
      data-slot="task-prose"
      className={cn(
        "min-w-0 break-words text-sm leading-6 [&_a]:text-link [&_a]:underline-offset-4 [&_a]:can-hover:hover:underline [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[12.5px]",
        "[&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc [&_p+*]:mt-2 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: markdownToHtml(text) }}
    />
  )
}

// --- A section that folds from its header (C22) ---

export function TaskSection({ id, title, count, action, defaultOpen = true, children }: {
  id: string; title: string; count?: ReactNode; action?: ReactNode; defaultOpen?: boolean; children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section data-slot="task-section" data-section={id} data-state={open ? "open" : "closed"} aria-labelledby={"task-h-" + id} className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center gap-2">
        <button
          type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
          className="-ml-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring can-hover:hover:text-foreground"
        >
          <Icon name="chevron-down" className={cn("size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none", !open && "-rotate-90")} />
          <span id={"task-h-" + id}>{title}</span>
          {count != null && <span className="font-normal normal-case tabular-nums tracking-normal">{count}</span>}
        </button>
        {action && <div className="ml-auto flex items-center gap-1.5">{action}</div>}
      </div>
      {open && children}
    </section>
  )
}

/** Rows split by hairlines inside one bordered box (C4, C7). */
export function Rows({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("overflow-hidden rounded-xl border border-border bg-card/50 shadow-xs [&>*+*]:border-t [&>*+*]:border-border", className)}>{children}</div>
}

// --- Where the work was taken up ---

const VERSION_LINK = "min-w-0 underline underline-offset-2 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring can-hover:hover:text-foreground"

/** The last version the owner approved or was shown; every one on record
 *  opens under it (#3727). */
export function ResumedFrom({ from }: { from: NonNullable<TaskPost["resumedFrom"]> }) {
  return (
    <details data-slot="task-resumed-from" className="text-[13px] text-muted-foreground">
      <summary className="cursor-pointer rounded-sm [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Resumed from: {from.text}
      </summary>
      <ul aria-label="Versions on record" className="mt-1.5 flex flex-col gap-1 pl-4">
        {from.versions.map((v, i) => <li key={i}><a href={v.link} target="_blank" rel="noreferrer" className={VERSION_LINK}>{v.text}</a></li>)}
      </ul>
    </details>
  )
}

// --- The facts ---

export function FactList({ facts, now }: { facts: Fact[]; now: number }) {
  return (
    <Rows>
      <dl data-slot="task-facts" className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 px-4 py-1 max-sm:grid-cols-1">
        {facts.map((f) => (
          <div key={f.label} className="contents">
            <dt className="py-1.5 text-[13px] text-muted-foreground max-sm:pb-0">{f.label}</dt>
            <dd className={cn("min-w-0 break-words py-1.5 text-[13px] max-sm:pt-0", f.mono && "font-mono text-xs leading-5")}>
              {f.at ? <><Ago at={f.at} now={now} /><span className="text-muted-foreground"> · {stamp(f.at)}{f.note ? " · " + f.note : ""}</span></>
                : f.more ? <details><summary className="cursor-pointer text-muted-foreground">{f.more.summary}</summary>
                  <ul className="mt-1 flex flex-col gap-0.5">{f.more.rows.map((r, i) => <li key={i}>{r.at ? stamp(r.at) + ", " : ""}{r.text}</li>)}</ul></details>
                : f.copy ? <span className="inline-flex max-w-full items-start gap-1"><span className="min-w-0 break-all">{f.value}</span><CopyButton text={f.value} label={"Copy " + f.label.toLowerCase()} /></span>
                : f.agent ? <Tooltip><TooltipTrigger asChild><span>{f.value}</span></TooltipTrigger><TooltipContent><code className="font-mono text-xs">{f.agent}</code></TooltipContent></Tooltip>
                : f.value}
            </dd>
          </div>
        ))}
      </dl>
    </Rows>
  )
}

// --- Links out ---

const LINK_ICON: Record<TaskLink["kind"], string> = { home: "git-pull-request", proof: "circle-check", comment: "message-square", run: "history" }

export function LinkRow({ links }: { links: TaskLink[] }) {
  return (
    <ul data-slot="task-links" aria-label="Links" className="flex flex-wrap gap-1.5">
      {links.map((l, i) => {
        const body = <><Icon name={LINK_ICON[l.kind]} className="size-3.5 text-muted-foreground" /><span className="truncate">{l.label}</span></>
        const cls = "inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-border px-2 text-xs"
        return (
          <li key={l.kind + i} className="min-w-0 max-w-full">
            {l.href
              ? <a href={l.href} target={l.href.startsWith("#") ? undefined : "_blank"} rel="noreferrer" title={l.title} className={cn(cls, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring can-hover:hover:bg-muted")}>{body}</a>
              : <span title={l.title} className={cn(cls, "text-muted-foreground")}>{body}</span>}
          </li>
        )
      })}
    </ul>
  )
}

// --- The thread ---

/** `nameOf` gives an agent's display name, so a line never shows its id (#2557 W5). */
export function Thread({ events, now, nameOf = (id) => id }: { events: TaskEvent[]; now: number; nameOf?: (id: string) => string }) {
  const folded = foldEvents(events)
  if (!folded.length) return <p className="px-1 text-[13px] text-muted-foreground">Nothing yet. A comment below starts the thread.</p>
  return (
    <ol data-slot="task-thread" aria-label="Thread" className="flex flex-col">
      {folded.map(({ event: e, count }, i) => {
        const failed = eventFailed(e)
        return (
          <li key={e.at + ":" + i} data-kind={e.kind} className="flex gap-3 border-b border-border/60 py-2.5 last:border-b-0">
            <span className={cn("mt-1 size-1.5 shrink-0 rounded-full", failed ? "bg-destructive" : "bg-muted-foreground/50")} aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{e.who ? nameOf(e.who) : "Hub"}</span>
                <span>{EVENT_WORD[e.kind] ?? e.kind}</span>
                {e.route && <span>→ {nameOf(e.route.to)}</span>}
                {(e.mentions ?? []).map((m) => <span key={m}>→ {nameOf(m)}</span>)}
                {failed && <span className="inline-flex items-center gap-1 text-err-ink"><Icon name="circle-alert" className="size-3" />{e.status === "timeout" ? "Timed out" : "Failed"}</span>}
                {count > 1 && <span className="tabular-nums">×{count}</span>}
                <Ago at={e.at} now={now} className="ml-auto" />
              </div>
              {e.text && <p className="whitespace-pre-wrap break-words text-[13px] leading-5">{e.text}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

// --- Loading: shaped like the page, so nothing moves when it lands ---

export function TaskSkeleton() {
  return (
    <div data-slot="task-skeleton" aria-busy="true" aria-label="Loading the task" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-8 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
      <div className="grid grid-cols-4 gap-2">{[0, 1, 2, 3].map((i) => <div key={i} className="flex flex-col gap-1.5"><Skeleton className="h-1" /><Skeleton className="h-4 w-16" /><Skeleton className="h-3 w-20" /></div>)}</div>
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  )
}
