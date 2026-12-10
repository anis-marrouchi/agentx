// Sensor incidents as toasts that stay (incident-toasts.ts). Reads
// /api/incidents every 20 s; a toast leaves by itself once its incident
// closes, or when the person dismisses it.
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import { apiGet } from "./api"
import { key, planToasts, type IncidentLite } from "./incident-toasts"
import { INCIDENTS_URL, openIncidentCount, queueHref } from "./queue"

const DISMISSED = "ax.incidentToasts.dismissed"

/** The open incidents, the Queue menu item's count (#3177): the same read,
 *  under the same key, as the toasts and the Queue page. */
export function useOpenIncidents(enabled: boolean): number {
  const { data } = useQuery({
    queryKey: ["incidents"],
    queryFn: () => apiGet<{ open: IncidentLite[] }>(INCIDENTS_URL),
    refetchInterval: 20_000,
    retry: false,
    enabled,
  })
  return openIncidentCount(data)
}

function loadDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED) ?? "[]") as string[]) } catch { return new Set() }
}

export function IncidentToasts() {
  const { data } = useQuery({
    queryKey: ["incidents"],
    queryFn: () => apiGet<{ open: IncidentLite[] }>(INCIDENTS_URL),
    refetchInterval: 20_000,
    refetchIntervalInBackground: true,
    retry: false,
  })
  const shown = useRef(new Map<string, string>())
  const dismissed = useRef(loadDismissed())

  useEffect(() => {
    if (!data) return
    const open = data.open ?? []
    // Forget dismissals of incidents that are gone, so the list stays small.
    const openIds = new Set(open.map((i) => i.id))
    for (const id of dismissed.current) if (!openIds.has(id)) dismissed.current.delete(id)
    try { localStorage.setItem(DISMISSED, JSON.stringify([...dismissed.current])) } catch { /* private mode */ }

    const plan = planToasts(open, shown.current, dismissed.current)
    // Off the map first: onDismiss then knows it was not the person.
    for (const id of plan.remove) { shown.current.delete(id); toast.dismiss(id) }
    for (const t of plan.show) {
      shown.current.set(t.id, key(t))
      const show = t.tone === "error" ? toast.error : toast.warning
      show(t.title, {
        id: t.id,
        description: <span style={{ whiteSpace: "pre-line" }}>{t.body}</span>,
        duration: Infinity,
        closeButton: true,
        // The toast opens the Queue page, where every incident is listed (#3177).
        // preventDefault keeps it up: it stays until the incident closes or is dismissed.
        action: { label: "Open queue", onClick: (e) => { e.preventDefault(); location.hash = queueHref() } },
        onDismiss: () => {
          // Fired for our own toast.dismiss too: only a toast still open counts as the person's.
          if (!shown.current.has(t.id)) return
          shown.current.delete(t.id)
          dismissed.current.add(t.id)
          try { localStorage.setItem(DISMISSED, JSON.stringify([...dismissed.current])) } catch { /* private mode */ }
        },
      })
    }
  }, [data])

  return null
}
