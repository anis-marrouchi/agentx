// The labels of an issue, pull request or merge request, as its event
// carried them (#3342). The daemon keeps them, so work that names the issue
// is labelled from them when it comes in, without asking the forge.

type Keep = (home: string, labels: string[]) => void
let keep: Keep | null = null

export function setIssueLabelKeeper(fn: Keep | null): void {
  keep = fn
}

/** `raw` is what the event carries: names, or objects with a name (GitHub)
 *  or a title (GitLab). Undefined: the event says nothing about labels. */
export function noteIssueLabels(home: string, raw: unknown): void {
  if (!keep || !Array.isArray(raw)) return
  const names = raw.map((l) => (typeof l === "string" ? l : l?.name ?? l?.title)).filter((n): n is string => typeof n === "string" && !!n)
  keep(home, names)
}
