// --- Settings › General › Add agent (#2101 ST1, R6) ---
//
// The short new-agent form: id and name, a picture, the computer it runs
// on, wake words, engine and model, with instructions and the public API
// under Advanced. Labels, help and checks come from the one agent form
// (src/agents/agent-form.ts). The agent is made first; its picture goes up
// after, to the same machine. Another computer is reached through the
// dashboard's peer proxy (X-Agentx-Peer), so the agent is saved in that
// machine's agentx.json and its picture in that machine's folder.
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { apiFetch } from "../api"
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "../ui"
import { ENGINE_CHOICES, engineName, initials } from "./data"
import { Disclosed, EngineLogo } from "./parts"
import {
  INSTRUCTIONS_MAX, agmComputerHeaders, agmField, agmFieldProblem, agmPicturePath, agmPictureProblem, type AgmComputer,
} from "../../agents/agent-form"
import { atList } from "../../daemon/ui/pages/wall-agent-templates"

const TEMPLATES = atList()
const BLANK_TEMPLATE = "blank"
const RESTART = "agentx daemon restart --when-idle"
/** The Select's value for this machine (a Radix item cannot be ""). */
const HERE = "__here"

export interface AddForm { id: string; name: string; triggerWords: string; tier: string; model: string; personality: string; public: boolean; computer: string }
export const EMPTY: AddForm = { id: "", name: "", triggerWords: "", tier: "claude-code", model: "", personality: "", public: false, computer: "" }

/** One call: method, path, body (JSON, or the picture file) and headers. */
export type Call = (method: string, path: string, body: unknown, headers: Record<string, string>) => Promise<unknown>

/** A call through the Hub's API client: JSON, or the file as it is. */
export const hubCall: Call = (method, path, body, headers) => {
  const file = typeof Blob !== "undefined" && body instanceof Blob
  return apiFetch(path, {
    method,
    body: file ? (body as Blob) : JSON.stringify(body),
    headers: { ...headers, "Content-Type": file ? (body as Blob).type || "application/octet-stream" : "application/json" },
  })
}

/** Makes the agent on the picked computer, then its public access and its
 *  picture there. A refused picture leaves the agent made and says so in
 *  `warning`. */
export async function addAgent(v: AddForm, picture: Blob | null, call: Call): Promise<{ warning: string }> {
  const to = agmComputerHeaders(v.computer)
  await call("POST", "/api/admin/wall/settings/agents", {
    id: v.id, name: v.name || undefined, triggerWords: v.triggerWords, tier: v.tier,
    model: v.model || undefined, personality: v.personality || undefined,
  }, to)
  if (v.public) await call("POST", "/api/admin/wall/settings/agents/access", { id: v.id, access: "public" }, to)
  if (!picture) return { warning: "" }
  try {
    await call("PUT", agmPicturePath(v.id), picture, to)
    return { warning: "" }
  } catch (e) {
    return { warning: `Its picture was not saved: ${(e as Error).message} Set it again on its profile, on the machine it runs on.` }
  }
}

/** The sentence once the agent is made. */
export function addedText(id: string, computer: AgmComputer | undefined, warning: string): string {
  const where = computer && !computer.here ? ` on ${computer.name}` : ""
  return `Added @${id}${where}. It starts after ${RESTART}${where ? " there" : ""}.` + (warning ? " " + warning : "")
}

export function AddAgentDialog({ open, onOpenChange, taken, computers }: {
  open: boolean; onOpenChange: (v: boolean) => void; taken: string[]; computers: AgmComputer[]
}) {
  const client = useQueryClient()
  const [done, setDone] = useState("")
  const [key, setKey] = useState(0)
  const close = (v: boolean) => { onOpenChange(v); if (!v) { setDone(""); setKey((k) => k + 1) } }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add agent</DialogTitle>
          <DialogDescription>An agent is a role with its own wake words and workspace.</DialogDescription>
        </DialogHeader>
        {done ? (
          <>
            <p role="status" className="text-sm">{done}</p>
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </>
        ) : (
          <AddAgentForm
            key={key} taken={taken} computers={computers} onCancel={() => close(false)}
            onAdded={(text) => { setDone(text); void client.invalidateQueries({ queryKey: ["settings"] }) }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

export function AddAgentForm({ taken, computers, onCancel, onAdded, call = hubCall }: {
  taken: string[]; computers: AgmComputer[]; onCancel: () => void; onAdded: (text: string) => void; call?: Call
}) {
  const [f, setF] = useState<AddForm>(EMPTY)
  const [templateKey, setTemplateKey] = useState(BLANK_TEMPLATE)
  const template = TEMPLATES.find((item) => item.key === templateKey)
  const [picture, setPicture] = useState<File | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<{ field?: keyof AddForm | "picture"; text: string } | null>(null)
  const chooseTemplate = (key: string) => {
    const preset = TEMPLATES.find((item) => item.key === key)
    const tier = preset?.engine ?? EMPTY.tier
    setTemplateKey(key)
    setF((current) => ({
      ...current,
      id: preset?.id ?? EMPTY.id,
      name: preset?.name ?? EMPTY.name,
      triggerWords: preset?.triggers ?? EMPTY.triggerWords,
      tier,
      model: tier === current.tier ? current.model : EMPTY.model,
      personality: preset?.purpose ?? EMPTY.personality,
    }))
    setError(null)
  }
  const add = useMutation({
    mutationFn: (v: AddForm) => addAgent(v, picture, call),
    onSuccess: (r, v) => onAdded(addedText(v.id, computers.find((c) => c.id === v.computer), r.warning)),
    onError: (e) => setError({ text: "Not added: " + (e as Error).message }),
  })
  const set = <K extends keyof AddForm>(k: K, v: AddForm[K]) => { setF((x) => ({ ...x, [k]: v })); setError(null) }
  const pick = (file: File | null) => {
    const bad = agmPictureProblem(file)
    if (bad) return setError({ field: "picture", text: bad })
    setError(null)
    setPicture(file)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const id = f.id.trim()
    // The one agent form's checks (#2144), the same sentences the Hub's Agents page and the server use.
    if (!id) return setError({ field: "id", text: "Give the agent an id." })
    const bad = agmFieldProblem("id", id)
    if (bad) return setError({ field: "id", text: bad })
    // Only this machine's agents are known here; another machine refuses a taken id itself.
    if (!f.computer && taken.includes(id)) return setError({ field: "id", text: `@${id} already exists.` })
    const long = agmFieldProblem("instructions", f.personality)
    if (long) return setError({ field: "personality", text: long })
    add.mutate({ ...f, id, name: f.name.trim(), triggerWords: f.triggerWords.trim(), model: f.model.trim(), personality: f.personality.trim() })
  }
  const input = "h-9 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  const here = computers.find((c) => c.here)
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-3" noValidate>
      <div data-slot="agent-template" className="flex flex-col gap-1 text-sm">
        <label htmlFor="agent-template">Start from a template</label>
        <Select value={templateKey} onValueChange={chooseTemplate} disabled={add.isPending}>
          <SelectTrigger id="agent-template" className="h-9 w-full"><SelectValue>{template?.label ?? "Blank"}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectItem value={BLANK_TEMPLATE}>Blank</SelectItem>
            {TEMPLATES.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div aria-live="polite" className="empty:hidden">
          {template && (
            <div className="mt-1 border-l border-border pl-3 text-xs text-muted-foreground">
              <p className="mb-1 font-medium text-foreground">After you add it</p>
              <ul className="space-y-1">
                <li>First thing to ask: {template.firstAction}</li>
                <li>Skills to add: {template.skills.join(", ") || "None needed"}</li>
                <li>Connections to set up: {template.connections.map(({ label }) => label).join(", ") || "None needed"}</li>
              </ul>
            </div>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">Agent id
          <input autoFocus className={input + " font-mono"} value={f.id} onChange={(e) => set("id", e.target.value)} placeholder="sales" autoComplete="off" aria-invalid={error?.field === "id"} />
          <span className="text-xs text-muted-foreground">{agmField("id").help.replace(/^From the name if empty: /, "")}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">Name
          <input className={input} value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Sales Desk" />
        </label>
      </div>
      <PictureField file={picture} name={f.name || f.id} invalid={error?.field === "picture"} onPick={pick} />
      <div className="flex flex-col gap-1 text-sm">{agmField("computer").label}
        <Select value={f.computer || HERE} onValueChange={(v) => set("computer", v === HERE ? "" : v)} disabled={computers.length < 2}>
          <SelectTrigger className="h-9 w-full" aria-label={agmField("computer").label} data-field="computer"><SelectValue /></SelectTrigger>
          <SelectContent>
            {computers.map((c) => <SelectItem key={c.id || HERE} value={c.id || HERE}>{c.here ? `${c.name} (this computer)` : c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{computers.length < 2 ? `Only ${here?.name || "this computer"} is linked. Link more in Settings › Mesh.` : "The machine it runs on. Its workspace is made there."}</span>
      </div>
      <label className="flex flex-col gap-1 text-sm">Wake words
        <input className={input} value={f.triggerWords} onChange={(e) => set("triggerWords", e.target.value)} placeholder="@sales, sales" />
        <span className="text-xs text-muted-foreground">Comma or space separated.</span>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 text-sm">AI engine
          <Select value={f.tier} onValueChange={(v) => set("tier", v)}>
            <SelectTrigger className="h-9 w-full" aria-label="AI engine"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ENGINE_CHOICES.map((t) => <SelectItem key={t} value={t}><span className="flex items-center gap-2"><EngineLogo tier={t} />{engineName(t)}</span></SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <label className="flex flex-col gap-1 text-sm">Model
          <input className={input + " font-mono"} value={f.model} onChange={(e) => set("model", e.target.value)} placeholder="The engine's default" />
        </label>
      </div>
      <Disclosed open={more} onOpenChange={setMore}>
        <label className="flex flex-col gap-1 text-sm">Instructions
          <textarea rows={3} maxLength={INSTRUCTIONS_MAX} className={input + " h-auto py-2"} value={f.personality} onChange={(e) => set("personality", e.target.value)} placeholder="You answer pricing questions and pass support questions to @cx." />
        </label>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span className="flex flex-col gap-0.5">Answer on the public API<span className="text-xs text-muted-foreground">A token with agent:&lt;id&gt; scope can reach it.</span></span>
          <Switch checked={f.public} onCheckedChange={(v) => set("public", v)} aria-label="Answer on the public API" />
        </div>
      </Disclosed>
      {error && <p role="alert" className="text-xs text-destructive">{error.text}</p>}
      <DialogFooter className="items-center">
        <span className="mr-auto text-xs text-muted-foreground">Starts after a daemon restart</span>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={add.isPending}>{add.isPending ? "Adding…" : "Add agent"}</Button>
      </DialogFooter>
    </form>
  )
}

/** The picture row: the initials until a file is picked, then the picture,
 *  with Choose and Remove. */
function PictureField({ file, name, invalid, onPick }: { file: File | null; name: string; invalid: boolean; onPick: (f: File | null) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [url, setUrl] = useState("")
  useEffect(() => {
    if (!file) { setUrl(""); return }
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file])
  const def = agmField("picture")
  return (
    <div className="flex items-center gap-3 text-sm" data-field="picture">
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted text-xs font-semibold text-muted-foreground">
        {url ? <img src={url} alt="" className="size-full object-cover" /> : initials(name || "?")}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {def.label}
        <span className="truncate text-xs text-muted-foreground">{file ? file.name : def.help + "."}</span>
      </span>
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label={def.label} aria-invalid={invalid}
        onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = "" }} />
      {file && <Button type="button" variant="ghost" size="sm" onClick={() => onPick(null)}>Remove</Button>}
      <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()}>{file ? "Change" : "Choose"}</Button>
    </div>
  )
}
