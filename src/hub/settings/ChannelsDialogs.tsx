// --- Settings › Channels: add a mailbox (#2101 ST3a) ---
//
// The old Channels forms (wall-settings-channels.client.ts) in FormDialogs.
// A secret field takes the .env variable's NAME (passwordEnv); a value that
// does not look like a name is refused before it is sent. The Telegram
// dialog takes the token itself: TelegramDialog.tsx (#2487 C1).
import { useEffect, useState } from "react"
import { Switch } from "../ui"
import { AgentSelect, Field, FieldRow, dialogInput, type Send } from "./fields"
import { FormDialog, type Invalid } from "./parts"
import { ENV_NAME } from "./work-data"

const mono = dialogInput + " font-mono"

export function MailboxDialog({ open, onOpenChange, agents, send }: { open: boolean; onOpenChange: (v: boolean) => void; agents: readonly { id: string }[]; send: Send }) {
  const blank = () => ({ id: "", agent: agents[0]?.id ?? "", address: "", imap: "", smtp: "", env: "", imapPort: "993", smtpPort: "465", allow: "*" })
  const [f, setF] = useState(blank)
  const [auto, setAuto] = useState(false)
  useEffect(() => { if (open) { setF(blank()); setAuto(false) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof ReturnType<typeof blank>, v: string) => setF((x) => ({ ...x, [k]: v }))
  const submit = async (): Promise<Invalid> => {
    if (!f.id.trim()) return { field: "id", text: "Give the mailbox an account name." }
    if (!f.address.includes("@")) return { field: "address", text: "Type the full address." }
    if (f.env.trim() && !ENV_NAME.test(f.env.trim())) return { field: "env", text: "Type the variable name, such as EMAIL_SUPPORT_PASSWORD, not the password." }
    await send("POST", "channels/email", {
      id: f.id.trim(), agent: f.agent, address: f.address.trim(), imapHost: f.imap.trim(), imapPort: f.imapPort.trim(), smtpHost: f.smtp.trim(), smtpPort: f.smtpPort.trim(),
      passwordEnv: f.env.trim(), allowFrom: f.allow, send: auto ? "auto" : "approve",
    })
  }
  const text = (k: keyof ReturnType<typeof blank>, label: string, ph: string, help?: string) => (
    <Field label={label} help={help}><input className={mono} value={f[k]} onChange={(e) => set(k, e.target.value)} placeholder={ph} autoComplete="off" spellCheck={false} /></Field>
  )
  return (
    <FormDialog
      open={open} onOpenChange={onOpenChange} title="Add a mailbox"
      description="Only new mail is answered, and the mailbox is never changed. To check the login first, run agentx connect email."
      submit="Add mailbox" onSubmit={submit}
      advanced={<>
        <FieldRow>{text("imapPort", "IMAP port", "993")}{text("smtpPort", "SMTP port", "465")}</FieldRow>
        {text("allow", "Who may write", "*", "Addresses, @domain, or * for anyone")}
      </>}
    >
      <FieldRow>
        {text("id", "Account name", "support")}
        <Field label="Answered by"><AgentSelect label="Answered by" value={f.agent} onChange={(v) => set("agent", v)} agents={agents} /></Field>
      </FieldRow>
      {text("address", "Address customers write to", "hello@example.com")}
      <FieldRow>{text("imap", "IMAP server (incoming)", "imap.example.com")}{text("smtp", "SMTP server (outgoing)", "smtp.example.com")}</FieldRow>
      {text("env", "Password, as a .env variable name", "EMAIL_SUPPORT_PASSWORD")}
      <div className="flex items-center justify-between gap-4 text-sm">
        <span className="flex flex-col gap-0.5">Send replies at once<span className="text-xs text-muted-foreground">Off: each reply waits in Needs you for your approval.</span></span>
        <Switch checked={auto} onCheckedChange={setAuto} aria-label="Send replies at once" />
      </div>
    </FormDialog>
  )
}
