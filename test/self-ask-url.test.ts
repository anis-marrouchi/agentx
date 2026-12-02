import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { describe, it, expect } from "vitest"
import { selfAskUrl } from "../src/daemon/net-family"
import { liveAskAllowed } from "../src/daemon/mesh-auth"

describe("selfAskUrl: the daemon's own /ask address (#2825)", () => {
  it("IPv4 and hostname binds are used as they are", () => {
    expect(selfAskUrl("192.168.1.10", 7000)).toBe("http://192.168.1.10:7000/ask")
    expect(selfAskUrl("127.0.0.1", 7000)).toBe("http://127.0.0.1:7000/ask")
    expect(selfAskUrl("localhost", 7000)).toBe("http://localhost:7000/ask")
    expect(selfAskUrl("mac.tail1234.ts.net", 7000)).toBe("http://mac.tail1234.ts.net:7000/ask")
  })

  it("a wildcard or missing bind host calls 127.0.0.1", () => {
    for (const host of ["0.0.0.0", "::", "", undefined]) {
      expect(selfAskUrl(host, 7000)).toBe("http://127.0.0.1:7000/ask")
    }
  })

  it("one bound IPv6 address goes in brackets and parses", () => {
    expect(selfAskUrl("::1", 7000)).toBe("http://[::1]:7000/ask")
    const url = new URL(selfAskUrl("fd7a:115c:a1e0::1", 7000))
    expect(url.hostname).toBe("[fd7a:115c:a1e0::1]")
    expect(url.port).toBe("7000")
    expect(url.pathname).toBe("/ask")
  })

  it("a live task from a daemon bound to ::1 reaches /ask and may take the live slot", async () => {
    let seen: { path?: string; allowed?: boolean } = {}
    const server = createServer((req, res) => {
      seen = {
        path: req.url,
        allowed: liveAskAllowed(true, req.socket.remoteAddress || "", req.socket.localAddress || ""),
      }
      res.end("{}")
    })
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "::1", resolve)
      })
    } catch {
      return // this host has no IPv6 loopback; the URL cases above still ran
    }
    try {
      const { port } = server.address() as AddressInfo
      const res = await fetch(selfAskUrl("::1", port), { method: "POST", body: "{}" })
      expect(res.status).toBe(200)
      expect(seen).toEqual({ path: "/ask", allowed: true })
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })
})
