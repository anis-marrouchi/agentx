// What a live provider's error means (#3797). Told by the codes the providers
// document, never by loose words of the message: "failed to generate audio"
// has "rate" in it, and ended talks as a rate limit.
//   Qwen:   https://www.alibabacloud.com/help/en/model-studio/error-code
//   Gemini: https://aistudio.google.com/docs/api-errors

export type LiveErrorKind = "auth" | "rate" | "config" | "network" | "server" | "billing"

const CODES: Array<[LiveErrorKind, string[]]> = [
  // Unpaid or used up: waiting a minute does not help, only the owner can.
  ["billing", [
    "arrearage", "prepaidbilloverdue", "postpaidbilloverdue", "commoditynotpurchased", "budgetlimitexceeded",
    "allocationquota.freetieronly", "isv.out_of_service", "payment_required", "402",
  ]],
  ["rate", [
    "limitrequests", "limit_requests", "insufficient_quota", "rate_limit_exceeded", "limit_burst_rate",
    "resourceexhausted", "resource_exhausted", "quota_exceeded", "too_many_requests", "429",
  ]],
  ["auth", [
    "invalidapikey", "invalid_api_key", "accessdenied", "access_denied", "unauthenticated", "permission_denied", "401", "403",
  ]],
  ["config", ["modelnotfound", "model_not_found", "not_found", "failed_precondition", "400", "404"]],
]

const KIND = new Map(CODES.flatMap(([kind, codes]) => codes.map((c) => [c, kind] as const)))

function kindOfCode(value: unknown): LiveErrorKind | undefined {
  const code = String(value ?? "").trim().toLowerCase()
  if (!code) return undefined
  const known = KIND.get(code)
  if (known) return known
  // "Throttling.RateQuota" and the rest of its family, with
  // "Throttling.ConcurrentConnectionQuota", seen live and not on the page (#3767).
  if (/^throttling(\.|$)/.test(code)) return "rate"
  if (/^invalid/.test(code)) return "config"
  return undefined
}

/** What an error event means. An unknown code is a client error when the
 *  provider says so, and a server error otherwise. */
export function liveErrorKind(error: any): LiveErrorKind {
  return kindOfCode(error?.code) ?? kindOfCode(error?.status) ?? kindOfCode(error?.type) ?? "server"
}

/** What a closed connection's reason says, when it says anything: a close has
 *  no error code of its own, so a documented code or sentence inside its text counts. */
export function liveCloseKind(reason: string): LiveErrorKind | undefined {
  if (/account is in good standing|credit balance is depleted/i.test(reason)) return "billing"
  const kinds = reason.split(/[^\w.]+/).map((w) => kindOfCode(w.replace(/\.+$/, "")))
  return (["billing", "rate", "auth"] as const).find((k) => kinds.includes(k))
}

/** The end reason of an open talk for an error that ends it; a client error does not. */
export function endReasonOf(kind: LiveErrorKind | undefined): string | undefined {
  return kind === "billing" ? "no_balance" : kind === "rate" ? "rate_limited" : kind === "server" ? "server_error" : undefined
}

const RAW_MAX = 500

/** Takes our key, and anything else shaped like one, out of a provider's words. */
export function maskKeys(text: string, key: string): string {
  return (key ? text.split(key).join("[key]") : text)
    .replace(/\b(sk-|AIza)[\w*-]{6,}/g, "[key]").replace(/\bBearer\s+\S+/gi, "Bearer [key]")
}

/** The provider's own words for the log, on one line, with no key in them. */
export function rawError(error: any, mask: (s: string) => string): string {
  const part = (v: unknown) => v == null || v === "" ? "none" : clean(String(v), mask)
  return `provider error: type ${part(error?.type)}, code ${part(error?.code ?? error?.status)}, message: ${part(error?.message)}`
}

/** How an open connection was closed, for the log. */
export function rawClose(e: { code?: number; reason?: string } | undefined, mask: (s: string) => string): string {
  return `provider closed the connection: code ${e?.code ?? "none"}, reason: ${e?.reason ? clean(e.reason, mask) : "none"}`
}

function clean(text: string, mask: (s: string) => string): string {
  return mask(text).replace(/\s+/g, " ").trim().slice(0, RAW_MAX)
}
