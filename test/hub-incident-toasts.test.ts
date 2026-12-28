import { describe, expect, it } from "vitest"
import { key, planToasts, toastText, type IncidentLite } from "../src/hub/incident-toasts"

const disk: IncidentLite = { id: "machine.disk_low@2026-12-09T15:00:00Z", name: "machine.disk_low", summary: "3.1 GB free on /", status: "with-owner", owners: ["devops-agent"], why: "" }
const queue: IncidentLite = { id: "queue.held@2026-12-09T15:01:00Z", name: "queue.held", summary: "1 run held 22 min", status: "unhandled", owners: [], why: "no agent listens for queue.held" }

describe("incident toasts", () => {
  it("says what is wrong and who has it", () => {
    expect(toastText(disk)).toEqual({ id: disk.id, title: "Disk space low", body: "3.1 GB free on /\ndevops-agent is handling it\nDelete or move large files to free space.", tone: "warning" })
    // Its run has not started: nobody handles it yet (#3901).
    expect(toastText({ ...disk, waiting: true }).body).toContain("Waiting for devops-agent to start")
    expect(toastText(queue).tone).toBe("error")
    expect(toastText(queue).body).toContain("No agent has it: no agent listens for queue.held")
    expect(toastText({ ...disk, status: "handled", owner: { kind: "handled", agentId: "devops-agent" } }).body).toContain("devops-agent fixed it")
  })

  it("says what to do for a channel down (#3182)", () => {
    const ch: IncidentLite = { id: "channel.down@2026-12-09T15:02:00Z", name: "channel.down", summary: "whatsapp down (logged out)", status: "unhandled", owners: [], why: "no agent listens for channel.down" }
    const t = toastText(ch)
    expect(t.title).toBe("A channel is down")
    expect(t.body.split("\n")).toEqual(["whatsapp down (logged out)", "No agent has it: no agent listens for channel.down", "Messages on it are not sent until it is back: fix the reason above (often a login to renew)."])
  })

  it("shows new ones, leaves unchanged ones, removes cleared ones", () => {
    const first = planToasts([disk, queue], new Map(), new Set())
    expect(first.show.map((t) => t.id)).toEqual([disk.id, queue.id])
    const shown = new Map(first.show.map((t) => [t.id, key(t)]))
    expect(planToasts([disk, queue], shown, new Set())).toEqual({ show: [], remove: [] })
    // Disk recovered: the sensor's _ok closed it, so it is no longer open.
    expect(planToasts([queue], shown, new Set())).toEqual({ show: [], remove: [disk.id] })
  })

  it("updates a toast whose owner changed and skips dismissed ones", () => {
    const shown = new Map([[queue.id, key(toastText(queue))]])
    const taken = { ...queue, status: "with-owner" as const, owners: ["devops-agent"] }
    expect(planToasts([taken], shown, new Set()).show[0]!.body).toContain("devops-agent is handling it")
    expect(planToasts([disk], new Map(), new Set([disk.id]))).toEqual({ show: [], remove: [] })
  })
})
