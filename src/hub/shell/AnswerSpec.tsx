// Hub parts inside an agent's answer (#2755): a fenced ```json-render block
// in the answer is a json-render spec (vercel-labs/json-render, Apache-2.0)
// and is drawn with real Hub parts instead of shown as code. The catalog
// below is the only list of parts an answer may use; a part not in it is
// shown as plain text, and a block that is not a valid spec stays code.
import { defineCatalog, type Spec } from "@json-render/core"
import { JSONUIProvider, Renderer, defineRegistry, type ComponentRenderProps } from "@json-render/react"
import { schema } from "@json-render/react/schema"
import { z } from "zod"
import { UsageMeter } from "../ui"

export const SPEC_FENCE = "json-render"

const usageWindow = z.object({
  id: z.string(),
  label: z.string(),
  used: z.number().min(0).max(1),
  startAt: z.number(),
  resetsAt: z.number(),
  active: z.boolean(),
})

const PARTS = {
  Stack: { props: z.object({}), description: "Parts one under the other" },
  Text: { props: z.object({ text: z.string() }), description: "A line of plain text" },
  UsageMeter: {
    props: z.object({ title: z.string().nullable(), windows: z.array(usageWindow) }),
    description: "Share of each usage window used, with a forecast to its reset",
  },
}

export const answerCatalog = defineCatalog(schema, { components: PARTS, actions: {} })

const { registry } = defineRegistry(answerCatalog, {
  components: {
    Stack: ({ children }) => <div className="flex flex-col gap-2">{children}</div>,
    Text: ({ props }) => <p className="text-sm">{props.text}</p>,
    UsageMeter: ({ props }) => <UsageMeter windows={props.windows} now={Date.now()} title={props.title ?? undefined} />,
  },
})

/** A part the catalog does not know: its type in words, nothing drawn. */
function Unknown({ element }: ComponentRenderProps) {
  return <p className="text-xs text-muted-foreground">({element.type} is not a Hub part)</p>
}

export type AnswerPart = { kind: "md"; text: string } | { kind: "spec"; spec: Spec }

const FENCE = new RegExp("^```" + SPEC_FENCE + "[ \\t]*\\n([\\s\\S]*?)\\n```[ \\t]*$", "gm")

/** Splits an answer into markdown and specs. Only a closed fence holding a
 *  valid spec becomes a spec; anything else stays in the markdown. */
export function splitAnswer(md: string): AnswerPart[] {
  const parts: AnswerPart[] = []
  let last = 0
  for (const m of md.matchAll(FENCE)) {
    const spec = parseSpec(m[1])
    if (!spec) continue
    const at = m.index ?? 0
    if (at > last) parts.push({ kind: "md", text: md.slice(last, at) })
    parts.push({ kind: "spec", spec })
    last = at + m[0].length
  }
  if (last < md.length) parts.push({ kind: "md", text: md.slice(last) })
  return parts.filter((p) => p.kind === "spec" || p.text.trim() !== "")
}

/** The spec in a block, or null when it is not JSON, not a spec, uses a part
 *  the catalog does not have or gives a part the wrong props. A leaf may
 *  leave out its empty children list. */
export function parseSpec(raw: string): Spec | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null // not JSON: the block stays code in the answer
  }
  const s = data as Partial<Spec> | null
  if (!s || typeof s.root !== "string" || !s.elements || typeof s.elements !== "object") return null
  if (!(s.root in s.elements)) return null
  const elements = Object.fromEntries(Object.entries(s.elements).map(([k, e]) => [k, { children: [], ...e }]))
  if (!answerCatalog.validate({ ...s, elements }).success) return null
  // The catalog check reads props only when it has one part, so each
  // element's props are checked against its own part here.
  const fits = Object.values(elements).every((e) => {
    const part = PARTS[(e as { type?: string }).type as keyof typeof PARTS]
    return part?.props.safeParse((e as { props?: unknown }).props).success === true
  })
  return fits ? ({ ...s, elements } as Spec) : null
}

export function AnswerSpec({ spec }: { spec: Spec }) {
  return (
    <div data-shell="answer-spec" className="my-2">
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} fallback={Unknown} />
      </JSONUIProvider>
    </div>
  )
}
