// The frame every data view shares (#2755): a title, a one-line summary that
// answers the view's question even when folded, and a Chart/Table switch so
// every chart has a table one click away (V10).
import { useState } from "react"
import { cn } from "../cn"
import { Icon } from "../icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip"

export interface ViewTable { columns: string[]; rows: { key: string; cells: React.ReactNode[] }[] }

function ViewSwitch({ table, onChange, chartIcon = "chart-line" }: { table: boolean; onChange: (table: boolean) => void; chartIcon?: string }) {
  const item = (on: boolean, icon: string, label: string, value: boolean) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-pressed={on} onClick={() => onChange(value)}
          className={cn("inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 can-hover:hover:text-foreground", on && "bg-background text-foreground shadow-xs")}>
          <Icon name={icon} className="size-3.5" /><span className="sr-only">{label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
  return (
    <div data-slot="data-view-switch" className="flex shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5">
      {item(!table, chartIcon, "Show as chart", false)}
      {item(table, "table", "Show as table", true)}
    </div>
  )
}

export function DataView({ name, title, summary, tone, table, chartIcon, children, className }: {
  /** data-slot of the view inside the frame. */
  name: string
  title: string
  summary: React.ReactNode
  /** The summary needs the reader (V4). */
  tone?: "warn" | "err"
  table: ViewTable
  /** Icon name for the chart toggle button (default "chart-line"). */
  chartIcon?: string
  children: React.ReactNode
  className?: string
}) {
  const [asTable, setAsTable] = useState(false)
  return (
    <section data-slot="data-view" data-view-name={name} aria-label={title} className={cn("flex w-full min-w-0 flex-col gap-3 rounded-xl border border-border bg-card/50 p-4 shadow-xs", className)}>
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-[13px] font-medium">{title}</h3>
          <p role="status" className={cn("text-xs text-muted-foreground [overflow-wrap:anywhere]", tone === "warn" && "text-warn-ink", tone === "err" && "text-err-ink")}>{summary}</p>
        </div>
        <ViewSwitch table={asTable} onChange={setAsTable} chartIcon={chartIcon} />
      </header>
      {asTable ? <DataTable table={table} /> : <div data-slot={name}>{children}</div>}
    </section>
  )
}

/** The table a data view switches to, also drawn alone by an answer's Table part (#3081). */
export function DataTable({ table }: { table: ViewTable }) {
  return (
    <div className="overflow-x-auto">
      <table data-slot="data-view-table" className="w-full text-left text-xs">
        <thead><tr className="text-muted-foreground">{table.columns.map((c, i) => <th key={i} scope="col" className="py-1.5 pr-4 font-normal">{c}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-border">
          {table.rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={i} className="py-1.5 pr-4 tabular-nums [overflow-wrap:anywhere]">{c}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  )
}
