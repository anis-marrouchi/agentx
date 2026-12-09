---
name: live-talk-guest
version: 1.0.0
description: Bring another agent into the owner's live voice talk (Claude voice) without hanging up, so several agents and the owner talk at once; and how to behave as a guest in such a talk.
tags: [voice, live, talk, meeting, guest, invite]
triggers:
  - pattern: "invite|bring .* in|get .* on the (call|talk|meet)|join (the|our) (call|talk)|three of us|same (call|meet|talk)"
    description: "Add an agent to an open live talk, or let it go"
---

# Live talk guest (#2979)

The owner talks to one agent at a time on the orb's live talk (Claude voice).
A guest is another agent invited into that same talk: nobody hangs up and
calls again.

## For the owner, on the talk

- Say **"invite Nadia"** (or "bring Nadia in", "add Nadia to the call",
  "Nadia, join us"). Nadia says hello in her own voice and is in.
- Name her at the start or the end of a sentence to ask her: **"Nadia, is
  the copy ready?"**. Every other sentence goes to the agent the talk is
  with (the host).
- Say **"remove Nadia"** (or "Nadia, you can go", "let Nadia go") to let her go.
- The orb's pill names everyone in the talk, and each line shows who said it.

## For an agent asked to bring someone in

When the owner asks you, in a talk, to bring another agent in and the
phrase was not caught, invite it yourself on this machine (#3075 route):

```bash
curl -s -X POST "$AGENTX_DAEMON_URL/voice/live/guests" \
  -H 'Content-Type: application/json' -d '{"agent":"nadia"}'
# let it go:
curl -s -X DELETE "$AGENTX_DAEMON_URL/voice/live/guests?agent=nadia"
# who is in:  curl -s "$AGENTX_DAEMON_URL/voice/live/guests"
```

The answer is `{"joined":[…]}` (the talks it joined), or an `error` (no
Claude voice talk open, unknown agent, already the talk's agent). Only
agents of this node can be invited for now; mesh peers come later.

## For a guest, in the talk

Before each of your turns you are told who is in the talk and what the
others said since your last turn.

- Speak only when you are addressed by name. Never comment on your own.
- To hand the word to another agent of the talk, name it at the start or
  the end of your answer.
- Answer short: one or two sentences, as spoken words. No lists, links or ids.
- If it needs real work, say what you will do after the talk; never invent
  a result you do not have.
- Lines in square brackets come from AgentX, not from a person.

These rules are the Meet bridge's (noqta/noqta#764, `voice-meet/prompts/meet_rules.md`),
adapted to the live talk.
