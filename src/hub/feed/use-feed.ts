// --- What the feed and the List read and do (#2101) ---
//
// One read for both views: the posts (the same query key, so Feed | List
// switches without a new read), the live snapshot, a clock that ticks the
// relative times, and the row actions both views hand their rows through
// FeedActionsContext. Writes go to the old Hub's guarded routes.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo, useState } from "react"
import { apiGet, apiPost } from "../api"
import { useLiveSnapshot } from "../live-react"
import type { WallOwnerCard } from "../../daemon/wall-api"
import { FEED_STALE_MS, FEED_URL, agentNames, liveRunOf, postHash, type FeedLive, type FeedPost, type FeedReply } from "./model"
import type { DecideAction, FeedActions } from "./parts"

export const FEED_KEY = ["feed-posts"] as const

export function useFeed() {
  const client = useQueryClient()
  const posts = useQuery({
    queryKey: FEED_KEY,
    queryFn: () => apiGet<FeedReply>(FEED_URL),
    // A quick read says when more is on its way: ask again soon, else every 30 s.
    refetchInterval: (q) => (q.state.data?.pending ? 3_000 : 30_000),
  })
  const live = useLiveSnapshot<FeedLive>()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t) }, [])
  useEffect(() => { setNow(Date.now()) }, [posts.dataUpdatedAt])

  const all = useMemo(() => posts.data?.posts ?? [], [posts.data])
  const names = useMemo(() => agentNames(live.data), [live.data])

  // --- What a row can do ---
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [said, setSaid] = useState<Record<string, string>>({})
  const [copied, setCopied] = useState("")
  const say = (id: string, text: string) => setSaid((s) => ({ ...s, [id]: text }))
  const hold = (id: string, v: boolean) => setBusy((b) => { const n = { ...b }; if (v) n[id] = true; else delete n[id]; return n })
  const refresh = () => client.invalidateQueries({ queryKey: FEED_KEY })
  const nameOf = (id: string) => names[id] || id
  const run = async (key: string, id: string, start: string, call: () => Promise<unknown>, done: string, failed: string) => {
    hold(key, true); say(id, start)
    try { await call(); say(id, done); void refresh() } catch (e) { say(id, failed + ((e as Error).message || "")) }
    hold(key, false)
  }
  const actions: FeedActions = {
    nameOf,
    owner: posts.data?.owner !== false,
    busy, copied, said,
    open: (p) => { location.hash = postHash(p.id) },
    copy: (p) => {
      const url = location.origin + location.pathname + postHash(p.id)
      void navigator.clipboard?.writeText(url).then(() => {
        setCopied(p.id)
        window.setTimeout(() => setCopied((c) => (c === p.id ? "" : c)), 2000)
      }, () => {})
    },
    retry: (p) => {
      const why = p.lastFailure ? ` The last run (${p.lastFailure.taskId}) failed: ${p.lastFailure.error}` : ""
      void run(p.id, p.id, `Asking ${nameOf(p.owner)} to try again…`,
        () => apiPost("/api/admin/wall/comment", { id: p.id, text: "Please try this again." + why }, p.node?.peer),
        `Asked ${nameOf(p.owner)} to try again.`, "Not sent: ")
    },
    stop: (p) => {
      const r = liveRunOf(p, live.data)
      if (!r) return
      void run(p.id, p.id, "Stopping…",
        () => apiPost(`/api/task/action?node=${encodeURIComponent(r.node)}&task=${encodeURIComponent(r.task)}&kind=cancel`, { reason: "Stopped from the Hub" }),
        "Stopped.", "Could not stop it: ")
    },
    call: (p) => {
      void run(p.id, p.id, "Calling…", () => apiPost("/api/admin/wall/call", { id: p.id }, p.node?.peer),
        `${nameOf(p.owner)} is calling you on AgentX Voice.`, "No call: ")
    },
    decide: (p: FeedPost, c: WallOwnerCard, action: DecideAction) => {
      void run("card:" + c.id, p.id, "Sending your answer…",
        () => apiPost("/api/admin/wall/decide", { key: "card:" + c.id, action }, p.node?.peer),
        "Answer sent.", "Not answered: ")
    },
  }

  const owners = useMemo(() => [...new Set(all.map((p) => p.owner))].sort(), [all])
  const projects = useMemo(() => [...new Set(all.map((p) => p.project).filter((x): x is string => !!x))].sort(), [all])
  const stale = posts.isError || (posts.dataUpdatedAt > 0 && now - posts.dataUpdatedAt > FEED_STALE_MS)
  return { posts, all, live: live.data, now, nameOf, actions, owners, projects, stale, refresh }
}
