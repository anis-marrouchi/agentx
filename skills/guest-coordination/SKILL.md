---
name: guest-coordination
version: 1.0.0
description: Work on another organisation's AgentX requests as a guest — list the requests on a home your grant opens, read and post on a request's thread, claim your step, keep the claim, and finish it with proof.
tags: [guest, mesh, coordination, request, plan, step, lease]
triggers:
  - pattern: "guest grant|host's request|claim (the|my) step|home_busy|lease_lost|coord/v1"
    description: "Coordinate on a host's request through a guest grant"
---

# Guest coordination (#2150)

A host gave your node a guest grant with request homes on it (`group/project#12`). On those homes you act as the grant's agent: you see its requests, talk on their threads and do the plan steps that are that agent's. Full guide: `docs/jobs/guest-mesh.md`, section "Guest: work on a request".

## Calls

Every call: `Authorization: Bearer <key>` (the key from join, in `.agentx/guest-hosts.json`) to `<host>/mesh/guest/coord/v1/…`.

| Call | Level |
|---|---|
| `GET requests?home=<home>`: open requests, steps, `yours` | report |
| `GET requests/<id>/thread?after=<row>&wait=<0-60>` | report |
| `POST requests/<id>/thread {"kind":"message","body":"…"}` | propose |
| `POST requests/<id>/steps/<n>/claim` → `leaseId`, `expiresAt` | act |
| `POST requests/<id>/steps/<n>/complete {"leaseId","evidence"}` | act |

## How to work

1. List the requests on your home. Pick only steps with `yours: true`.
2. Read the thread from `after=0`, then keep the `next` it gives you. Use `wait` to wait for news; never poll faster.
3. Claim the step before you change anything on the home. One claim holds for 10 minutes: claim again before `expiresAt` while you still work.
4. Finish with `complete`, the `leaseId` from your claim, and `evidence` that starts with the link that shows the step done (the PR, the commit, the comment). Never the home's own link.
5. Post on the thread what you did and anything the host must decide.

## Answers

- `409 home_busy`: the host's agent, or another guest acting as it, is on the home. The holder is named. Wait, then claim again. Do not work on the home meanwhile.
- `409 lease_lost`: your claim ran out or the grant was paused. Claim again, check nothing moved under you, then complete.
- `403 step.owner`: the step is another agent's. Post on the thread instead.
- `403 grant.level`: your grant's level is too low for that call. Ask the host.
- `404` on a request: it is not on a home of your grant.
- `409 … waits for step N`: an earlier step must finish first.
