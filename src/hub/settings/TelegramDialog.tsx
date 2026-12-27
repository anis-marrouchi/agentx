// --- Settings › Channels › Telegram: add or edit an account (#2487 C1) ---
//
// Connecting a bot needs no hand edit: the token from BotFather is pasted
// here (the daemon checks it with Telegram, writes it to this machine's .env
// and never sends it back), and "Who may write" is the account's allowFrom.
// The .env variable name is under Advanced for people who keep .env
// themselves. Design note: #2487 comment 7270997691, review PASS 7271017677.
// orca-design: one primary action, Tabs as the two-way choice (as in
// ActionDialog), one line of help per field, empty states with a next step.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { TELEGRAM_ALLOW_EVERYONE, allowEntryProblem, tidyAllowEntry } from "@/channels/telegram-allow"
import { apiFetch, apiGet } from "../api"
import { Button, Icon, Tabs, TabsList, TabsTrigger, toast } from "../ui"
import { allowModeOf, blockedEntry, secretName, type TgAccount, type TgAllowMode, type TgBlockedReply, type TgSaved } from "./channels-data"
import { AgentSelect, ChipList, CopyButton, Field, SETTINGS_API, STATE_KEY, dialogInput } from "./fields"
import { FormDialog, relTime, type Invalid } from "./parts"
import { ENV_NAME } from "./work-data"

const mono = dialogInput + " font-mono"
const TOKEN_SHAPE = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/
export const blockedKey = (account: string) => ["settings", "tg-blocked", account] as const
export const blockedUrl = (account: string) => `${SETTINGS_API}channels/telegram/blocked?account=${encodeURIComponent(account)}`

interface Form { id: string; agent: string; token: string; replacing: boolean; env: string; user: string; mode: TgAllowMode; list: string[] }

export function TelegramDialog({ account: a, agents, policy, onClose, onSaved }: {
  account: TgAccount | null | undefined; agents: readonly { id: string }[]; policy: readonly string[]
  onClose: () => void; onSaved: (r: TgSaved) => void
}) {
  const open = a !== undefined
  const client = useQueryClient()
  const secret = secretName(a?.botTokenRef)
  const [f, setF] = useState<Form>({ id: "", agent: "", token: "", replacing: false, env: "", user: "", mode: "list", list: [] })
  useEffect(() => {
    if (open) setF({
      id: a?.id ?? "", agent: a?.agentBinding || agents[0]?.id || "", token: "", replacing: false,
      env: "", user: a?.botUsername ?? "", mode: allowModeOf(a, policy), list: (a?.allowFrom ?? []).filter((x) => x !== TELEGRAM_ALLOW_EVERYONE),
    })
  }, [open, a]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }))
  const blocked = useQuery({
    queryKey: blockedKey(a?.id ?? ""), queryFn: () => apiGet<TgBlockedReply>(blockedUrl(a!.id)),
    enabled: open && !!a && f.mode === "list", refetchInterval: 5000,
  })
  const fresh = (blocked.data?.blocked ?? []).filter((b) => !f.list.includes(blockedEntry(b)) && !f.list.includes(b.id)).slice(0, 5)
  const showToken = !a || !secret.set || f.replacing

  const submit = async (): Promise<Invalid> => {
    const token = f.token.trim(), env = f.env.trim()
    if (!a && !f.id.trim()) return { field: "id", text: "Give the account a name." }
    if (token && !TOKEN_SHAPE.test(token)) return { field: "token", text: "That does not look like a bot token. It looks like 123456789:AA…" }
    if (!a && !token && !env) return { field: "token", text: "Paste the bot token from BotFather." }
    if (env && !ENV_NAME.test(env)) return { field: "env", text: "Type the variable name, such as TG_SUPPORT_BOT_TOKEN, not the token." }
    for (const e of f.list) { const why = allowEntryProblem(e); if (why) return { field: "allow", text: why } }
    const allowFrom = f.mode === "anyone" ? [TELEGRAM_ALLOW_EVERYONE] : f.mode === "shared" ? null : f.list
    const fields = {
      agentBinding: f.agent, allowFrom,
      ...(token ? { botToken: token } : {}),
      ...(env ? { botTokenEnv: env } : {}),
      ...(env && !token ? { botUsername: f.user.trim() } : {}),
    }
    const body = a ? { id: a.id, patch: fields } : { id: f.id.trim(), ...fields, ...(allowFrom === null ? { allowFrom: undefined } : {}) }
    try {
      const r = await apiFetch<TgSaved>(SETTINGS_API + "channels/telegram", { method: a ? "PATCH" : "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })
      void client.invalidateQueries({ queryKey: STATE_KEY })
      const bot = r.botUsername ? "@" + r.botUsername : a?.id ?? f.id.trim()
      toast(r.daemonDown ? "Saved. The daemon is not answering; it applies when it starts." : r.restartRequired ? `Saved. Restart needed to start ${bot}.` : "Saved. Live now.")
      onSaved(r)
      return undefined
    } catch (e) {
      const text = (e as Error).message
      return { field: /token/i.test(text) ? "token" : undefined, text }
    }
  }

  return (
    <FormDialog
      open={open} onOpenChange={(v) => { if (!v) onClose() }}
      title={a ? `Edit ${a.id}` : "Add a Telegram account"}
      description={a ? (a.botUsername ? <span className="font-mono">@{a.botUsername}</span> : undefined) : "Create the bot with BotFather in Telegram, then paste its token here."}
      submit={f.mode === "anyone" && allowModeOf(a, policy) !== "anyone" ? "Save, open to anyone" : a ? "Save" : "Add account"}
      onSubmit={submit}
      advanced={
        <div className="flex flex-col gap-3 pt-2">
          <Field label="Use a .env variable instead" help={secret.literal ? "This account keeps its token in agentx.json. Type a name to move it to .env." : "For a token you keep in .env yourself."}>
            <input className={mono} value={f.env} onChange={(e) => set("env", e.target.value)} placeholder={secret.name || "TG_SUPPORT_BOT_TOKEN"} autoComplete="off" spellCheck={false} data-field="env" />
          </Field>
          {f.env.trim() && !f.token.trim() && (
            <Field label="Bot username" help="Optional. Filled in for you when you paste the token.">
              <input className={mono} value={f.user} onChange={(e) => set("user", e.target.value)} placeholder="support_bot" autoComplete="off" spellCheck={false} />
            </Field>
          )}
        </div>
      }
    >
      {!a && <Field label="Account name" help="Lowercase"><input className={mono} value={f.id} onChange={(e) => set("id", e.target.value)} placeholder="support" autoComplete="off" spellCheck={false} data-field="id" /></Field>}
      <Field label="Agent"><AgentSelect label="Agent" value={f.agent} onChange={(v) => set("agent", v)} agents={agents} /></Field>
      {showToken ? (
        <Field label="Bot token" help="Saved to this machine's .env. It is not shown again.">
          <input type="password" className={dialogInput} value={f.token} onChange={(e) => set("token", e.target.value)} placeholder="Paste the token from BotFather" autoComplete="off" spellCheck={false} data-field="token" autoFocus={!!a} />
        </Field>
      ) : (
        <div className="flex flex-col gap-1 text-sm">
          Bot token
          <div className="flex h-9 items-center justify-between gap-2 rounded-md border border-border px-3">
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
              <Icon name="key-round" className="size-3.5 shrink-0" />Token set<span aria-hidden>·</span><span className="truncate font-mono text-xs">{secret.literal ? "in agentx.json" : secret.name}</span>
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={() => set("replacing", true)}>Replace</Button>
          </div>
        </div>
      )}
      <div className="flex flex-col gap-2 text-sm" data-field="allow">
        Who may write
        <Tabs value={f.mode} onValueChange={(v) => set("mode", v as TgAllowMode)}>
          <TabsList aria-label="Who may write" className="w-full">
            <TabsTrigger value="list" className="flex-1">Only these people</TabsTrigger>
            <TabsTrigger value="anyone" className="flex-1">Anyone</TabsTrigger>
            {policy.length > 0 && <TabsTrigger value="shared" className="flex-1">Machine list</TabsTrigger>}
          </TabsList>
        </Tabs>
        {f.mode === "list" && <>
          <ChipList values={f.list} label="Who may write" addLabel="Add @handle or id" onChange={(next) => set("list", next.map(tidyAllowEntry).filter(Boolean))} />
          <span className="text-xs text-muted-foreground">
            {f.list.length === 0 ? "Nobody can write yet. " : ""}{a ? "Send the bot a message; you show up below to add." : "After you add it, send the bot a message and open Edit to add yourself."}
          </span>
          {a && blocked.data?.running && (fresh.length === 0 ? (
            <span className="text-xs text-muted-foreground">No one else has written to the bot lately.</span>
          ) : (
            <div className="flex flex-col" role="list" aria-label="Recently blocked">
              <span className="pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Recently blocked</span>
              {fresh.map((b) => (
                <div key={b.id} role="listitem" className="flex h-8 items-center justify-between gap-2 border-t border-border text-[13px]">
                  <span className="min-w-0 truncate">
                    {b.firstName || "Someone"}{b.username && <span className="ml-1.5 font-mono text-xs text-muted-foreground">@{b.username}</span>}
                    <span className="ml-1.5 font-mono text-xs text-muted-foreground">{b.id}</span>
                    <time dateTime={b.at} title={new Date(b.at).toLocaleString()} className="ml-1.5 text-xs text-muted-foreground">{relTime(Date.parse(b.at))}</time>
                  </span>
                  <Button type="button" variant="ghost" size="xs" onClick={() => set("list", [...f.list, blockedEntry(b)])}>Add</Button>
                </div>
              ))}
            </div>
          ))}
        </>}
        {f.mode === "anyone" && (
          <span className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Icon name="triangle-alert" className="mt-px size-3.5 shrink-0" />
            <span>Anyone on Telegram can wake <span className="font-mono">@{f.agent || "the agent"}</span> and spend its budget.</span>
          </span>
        )}
        {f.mode === "shared" && <>
          <span className="font-mono text-xs">{policy.join(", ")}</span>
          <span className="text-xs text-muted-foreground">The machine-wide list in agentx.json applies to this bot.</span>
        </>}
      </div>
    </FormDialog>
  )
}

/** "Restart needed" for the first bot on a machine (#2487 C1): shown only
 *  while Telegram has accounts but the daemon runs no Telegram adapter (its
 *  own answer, so it clears by itself after the restart, and survives a
 *  page reload). Restart when idle is the Live page's restart. */
export function TelegramRestartNotice({ account, daemonUrl, bot }: { account?: string; daemonUrl?: string; bot?: string }) {
  const [asked, setAsked] = useState(false)
  const [err, setErr] = useState("")
  const q = useQuery({ queryKey: blockedKey(account ?? ""), queryFn: () => apiGet<TgBlockedReply>(blockedUrl(account!)), enabled: !!account, refetchInterval: 5000 })
  if (!account || !q.data || q.data.running) return null
  const restart = () => {
    setErr("")
    apiFetch(`/api/admin/wall/live/restart?node=${encodeURIComponent(daemonUrl || "http://127.0.0.1:18800")}`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })
      .then(() => setAsked(true), (e) => setErr((e as Error).message))
  }
  return (
    <div role="status" data-row="tg-restart" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
      <span className="flex min-w-0 items-center gap-2">
        <Icon name="rotate-ccw" className="size-3.5 shrink-0 text-muted-foreground" />
        {asked ? "Restarting when idle. The bot starts after it." : `Restart needed to start ${bot ? "@" + bot : "the Telegram bot"}.`}
        {err && <span className="text-destructive">{err}</span>}
      </span>
      <span className="flex items-center gap-1">
        {!asked && <Button type="button" variant="outline" size="sm" onClick={restart}>Restart when idle</Button>}
        <CopyButton text="agentx daemon restart --when-idle" label="Copy the restart command" />
      </span>
    </div>
  )
}
