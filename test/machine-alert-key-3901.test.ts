import { describe, it, expect } from "vitest"
import { machineAlertKey } from "../src/incidents/sensors"

// #3901: only the machine-alert senders get the alert lane.
describe("machineAlertKey", () => {
  it("names the watchdog and the disk watch, critical only", () => {
    expect(machineAlertKey("watchdog", "critical", "devops-agent")).toBe("alert:watchdog:devops-agent")
    expect(machineAlertKey("script:disk-watch", "critical", "devops-agent")).toBe("alert:disk-watch:devops-agent")
    expect(machineAlertKey("watchdog-mac", "critical", "atlas")).toBe("alert:watchdog-mac:atlas")
  })
  it("leaves every other sender and any non-critical send alone", () => {
    expect(machineAlertKey("watchdog", undefined, "devops-agent")).toBeUndefined()
    expect(machineAlertKey("coder-agent", "critical", "devops-agent")).toBeUndefined()
    expect(machineAlertKey("watchdogger", "critical", "devops-agent")).toBeUndefined()
    expect(machineAlertKey(undefined, "critical", "devops-agent")).toBeUndefined()
  })
})
