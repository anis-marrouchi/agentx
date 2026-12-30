// --- Saved talks in the simple shell (#2979) ---
//
// `#page=home&pane=talks`: every saved live talk, newest first, one row
// each (who it was with, when, how long). `&open=<talk id>` shows one talk
// as it was said: who spoke, in order, with the time of each line, so the
// owner can read it back and act on what was agreed. Read only.
import { useQuery } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { apiGet, HubApiError } from "../api"
import { Ago } from "../settings/parts"
import { NOTHING_HEARD, ownerHeard, talkEnd, talkHeadline, talkLength, talksHref, TALKS_QUERY_KEY, TALKS_URL, type TalkRecord, type TalkSummary } from "../talks"
import { AfSkeletonRows, EmptyState, Icon } from "../ui"

export const TALKS_HELP = "Each live talk is saved when it ends: who spoke, what was said and when."

const errText = (e: unknown) => (e instanceof Error ? e.message : "The daemon did not answer.")

function Header({ title, back, phoneBar }: { title: string; back?: boolean; phoneBar?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
      {phoneBar}
      {back ? (
        <a href={talksHref()} aria-label="All talks" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted">
          <Icon name="arrow-left" />
        </a>
      ) : <Icon name="mic" className="size-4 text-muted-foreground" />}
      <h1 className="min-w-0 truncate text-sm font-medium">{title}</h1>
    </header>
  )
}

function TalkRow({ t }: { t: TalkSummary }) {
  return (
    <a href={talksHref(t.id)} data-talk={t.id} className="block border-b border-border px-3 py-2.5 last:border-b-0 hover:bg-accent">
      <p className="truncate text-[13px]">{talkHeadline(t)}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <Ago iso={t.startedAt} />
        <span>{talkLength(t.startedAt, t.endedAt)}</span>
        {t.via === "phone" ? <span>On the phone</span> : null}
        {t.heard ? null : <span>{NOTHING_HEARD}</span>}
      </p>
    </a>
  )
}

function TalkList({ phoneBar }: { phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: TALKS_QUERY_KEY, queryFn: () => apiGet<{ talks: TalkSummary[] }>(TALKS_URL), refetchInterval: 30_000 })
  const talks = q.data?.talks
  return (
    <section aria-label="Talks" data-shell="talks" className="flex h-full min-h-0 flex-col">
      <Header title="Talks" phoneBar={phoneBar} />
      <div className="mx-auto flex min-h-0 w-full max-w-[784px] flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        <p className="text-xs text-muted-foreground">{TALKS_HELP}</p>
        {q.isError ? (
          <EmptyState icon="unplug" title="Could not read the saved talks">{errText(q.error)}</EmptyState>
        ) : !talks ? <AfSkeletonRows /> : talks.length === 0 ? (
          <EmptyState icon="mic" title="No saved talks yet">Start a live talk from the orb or the phone. It shows here when it ends.</EmptyState>
        ) : (
          <div className="rounded-md border border-border">{talks.map((t) => <TalkRow key={t.id} t={t} />)}</div>
        )}
      </div>
    </section>
  )
}

function TalkView({ id, phoneBar }: { id: string; phoneBar?: ReactNode }) {
  const q = useQuery({ queryKey: [...TALKS_QUERY_KEY, id], queryFn: () => apiGet<{ talk: TalkRecord }>(`${TALKS_URL}/${encodeURIComponent(id)}`), retry: false })
  const t = q.data?.talk
  const gone = q.error instanceof HubApiError && q.error.status === 404
  return (
    <section aria-label="Saved talk" data-shell="talk" className="flex h-full min-h-0 flex-col">
      <Header title={t ? talkHeadline(t) : "Talk"} back phoneBar={phoneBar} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5 sm:px-6">
          {gone ? (
            <EmptyState icon="mic" title="This talk is not saved">It may be older than 90 days. <a href={talksHref()} className="text-link hover:underline">See all talks</a></EmptyState>
          ) : q.isError ? (
            <EmptyState icon="unplug" title="Could not read this talk">{errText(q.error)}</EmptyState>
          ) : !t ? <AfSkeletonRows /> : (
            <>
              <p data-talk="where" className="text-xs leading-relaxed text-muted-foreground">
                <Ago iso={t.startedAt} prefix="Started " /> · {talkLength(t.startedAt, t.endedAt)}{t.via === "phone" ? " · on the phone" : ""} · {talkEnd(t.reason)}.
              </p>
              {ownerHeard(t) ? null : (
                <p data-talk="nothing-heard" className="text-sm">{NOTHING_HEARD}. No words from you reached the agent. Check that your microphone is on, then start a new talk.</p>
              )}
              <ol className="flex flex-col gap-3">
                {t.lines.map((l, i) => (
                  <li key={l.at + ":" + i} data-talk="line" data-speaker={l.speaker} className="flex flex-col gap-0.5">
                    <p className="flex items-baseline gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{l.name}</span>
                      <time dateTime={l.at}>{new Date(l.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">{l.text}</p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

export function TalksPane({ open, phoneBar }: { open: string | null; phoneBar?: ReactNode }) {
  return open ? <TalkView key={open} id={open} phoneBar={phoneBar} /> : <TalkList phoneBar={phoneBar} />
}
