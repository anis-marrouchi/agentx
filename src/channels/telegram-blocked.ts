// --- Telegram: the senders a bot refused lately (#2487 C1) ---
//
// Settings shows them under "Who may write" with an Add button, so the owner
// gets a person's id without asking for it. Memory only, never written to
// disk, at most BLOCKED_MAX per account, newest first, one row per sender.
// Never the message text.

export const BLOCKED_MAX = 20

export interface BlockedSender {
  id: string
  username?: string
  firstName?: string
  /** The chat it came from, when that is a group (its id differs). */
  chatId?: string
  at: string
}

export class BlockedSenders {
  private byAccount = new Map<string, BlockedSender[]>()

  constructor(private readonly max = BLOCKED_MAX, private readonly now: () => number = Date.now) {}

  record(accountId: string, from: { id?: number | string; username?: string; first_name?: string } | undefined, chatId?: number | string): void {
    if (from?.id == null) return
    const id = String(from.id)
    const row: BlockedSender = { id, at: new Date(this.now()).toISOString() }
    if (from.username) row.username = from.username
    if (from.first_name) row.firstName = from.first_name.slice(0, 64)
    if (chatId != null && String(chatId) !== id) row.chatId = String(chatId)
    const list = (this.byAccount.get(accountId) ?? []).filter((r) => r.id !== id)
    list.unshift(row)
    this.byAccount.set(accountId, list.slice(0, this.max))
  }

  list(accountId: string): BlockedSender[] {
    return [...(this.byAccount.get(accountId) ?? [])]
  }

  /** Drop an account's rows (it was removed). */
  forget(accountId: string): void {
    this.byAccount.delete(accountId)
  }
}
