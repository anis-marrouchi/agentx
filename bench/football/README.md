# Football bench (Harmonious Agents, tactical layer)

Issue #2567, phase 1. A small turn-based football game used as a
controlled, repeatable experiment for agent coordination. Minutes long,
fast to rerun.

```bash
pnpm bench:football                                  # free-talk (A) vs cue (B), seed 1, 200 ticks
pnpm bench:football --experiment --seed 7            # free talk vs cues against the same opponent, same seed
pnpm bench:football --home cue --away free-talk --budget 1 --ticks 300
pnpm bench:football --out match.json                 # keep every message and move
pnpm bench:football --replay match.json              # re-apply the record on its seed, check, rescore
```

With the scripted policies no model is called: they are baselines that
check the bench works, not research evidence. Agent seats (below) put one
agent in each position.

## Pieces

| File | What it does |
|---|---|
| `engine.ts` | Grid pitch (12×8 by default), one ball, 3–5 players a side. One decision per player per tick: `stay`, `move`, `pass`, `shoot`. Every chance (pass, shot, tackle, loose ball) comes from a random stream fixed by seed and tick. |
| `referee.ts` | Asks each seat for its move, holds the message budget per team per tick (the rest is dropped and counted), applies the rules, records every message and move. `replayMatch` re-applies a record and names the first tick that differs. |
| `measures.ts` | Reads a record and scores each team. |
| `policies.ts` | `free-talk` (everyone chases, keeps asking in words) and `cue` (typed events only when something changes, no asking). |
| `format.ts` | Match formats as config: `baseline` (the scripted runs) and `phase1` (15×9, keeper, defender and striker a side, 80 turns, one move or one message per turn, $10 per team hard stop). |
| `seats.ts` | Agent seats: one light model call per player per turn, parsed into one move or one message. |

A seat is `(view) => { action, say? }`, sync or async, so an agent behind
a mesh can take a seat without changing the engine or the referee.
Teammates hear a message on the next tick; the other team never does.

## Measures

| Measure | Reads as | Harmonious Agents term |
|---|---|---|
| passes landed / tried | handoffs that land | pass = handoff |
| goals per 100 messages | result per unit of talk | Composition's goal |
| collisions | ticks where 2+ teammates chase a ball the team does not have | Crowded Room |
| awareness (ticks) | after losing the ball, mean ticks until each player steps toward the ball or back toward its goal (cap 10) | Tuning |

## Same seed, before and after

The random stream depends only on seed and tick, not on what happened
before. Two matches on the same seed with the same moves are identical;
a fix that changes the moves changes only what follows from them. Compare
a fix by running the same seeds before and after, over several seeds, not
one.

## Agent seats

```bash
pnpm bench:football --format phase1 --seed 7 --concurrency 1 \
  --home agent:cue --home-agents keeper-agent,defender-agent,striker-agent \
  --away agent:free-talk --away-agents keeper-b,defender-b,striker-b \
  --broadcast A --out out/match-b.json
```

- **What a seat is:** one decision call made in the agent's name, with its
  role, view and inbox. It is not a full agent session. The call is a bare
  `claude -p` (no tools, MCP, hooks or session, no extended thinking) on
  `claude-haiku-5-5`, the same model for both teams. On the subscription
  login each call is one short CLI process, so `phase1` asks the seats one
  at a time (`concurrency: 1`).
- The answer must be one JSON object: a move, a pass, a shot, stay, or one
  message (free text in `free-talk`, a cue such as `mine` or `open` in
  `cue`). An answer that cannot be read, or a call that fails or times out,
  makes the player stay and is marked `fallback` in the record. No scripted
  move ever stands in for the agent's.
- `--broadcast A` gives team A the referee's ball position every turn.
- The record keeps, per seat per turn, the raw answer, tokens, cost, time,
  where the call ran and who paid (`billing`: `subscription` or `key`).
  `cost` sums it per team; once a team reaches its money budget (`--usd`,
  $10 in `phase1`) the match stops after that turn. A stopped match is not
  scored.
- `fallbacks` counts seat turns and fallbacks per team. Above 10% of a
  team's seat turns the log is marked `invalid` and the match is played
  again.
- Replay re-applies the recorded moves and never calls an agent, so a
  match played by agents replays exactly.

## A team on another node

`--away-peer <daemon url>` (or `--home-peer`) sends that team's seat calls
to the peer's `POST /mesh/bench/seat`. The peer's daemon makes the same
call on its own machine and login, one call at a time, and reports usage
and billing back.

- On the peer: `bench.seatRoute: true` in its config (off by default). The
  route sits behind the mesh token.
- The peer refuses a team (402) once that team's spend in the match reaches
  `bench.teamBudgetUsd` ($10, never more), whatever the calling referee
  counted.
- `bench.billing: "api"` bills the peer's `ANTHROPIC_API_KEY` instead of its
  subscription login; the key is read from the daemon's environment only.
- The caller reads the mesh token from `MESH_TOKEN`, never from a flag.
