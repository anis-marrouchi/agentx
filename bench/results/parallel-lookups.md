# Running independent lookups at the same time

Measured 2026-12-23 on a MacBook (8 GB, 8 cores), Claude Code 2.1.355,
Opus 5.6, `claude -p`, 8 runs at a time. Script: `bench/parallel-lookups.py`.
Every result was checked against known answers.

**The problem.** Asked for six pull requests, the agent loops over them one
by one inside a single Bash call, so the network waits add up.

**What was tested.** Today's coding instructions against the same text plus
`PARALLEL_LOOKUPS_INSTRUCTION`, 3 runs of each job each way:

| Job | Today, median | With the rule, median | Correct (both) | Ran in parallel with the rule |
|---|---|---|---|---|
| Six PR lookups | 18.0 s | **11.3 s** | 3/3 | 3/3 |
| Six PR lookups, one does not exist | 16.9 s | **12.6 s** | 3/3 | 3/3 |
| Small bug fix | 17.7 s | 17.7 s | 3/3 | 0/3 |
| Four scripts that need each other's output | 13.7 s | 15.7 s | 3/3 | 0/3 |

An earlier round without the other coding instructions, 4 runs each way:
lookups 22.5 s to 11.8 s, one missing 22.5 s to 13.5 s, bug fix 10.6 s to
11.1 s, dependent scripts 13.4 s to 13.2 s; all 32 correct.

**Read it as.** Lookups get about a quarter to a half faster. Other work does
not get faster, and dependent steps may cost up to about two seconds more
because the agent sometimes reads the scripts first. No run put dependent
steps in parallel or hid the failed lookup.

**Limits.** Few runs, one model, small jobs. Not tested on Codex, so Codex
does not get the rule.
