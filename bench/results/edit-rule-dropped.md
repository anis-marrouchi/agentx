# Dropping the edit-tool rule

Measured 2026-12-23, Opus 5.6, `claude -p`, 6 runs of each job each way,
every result checked against a known answer. "Token cost" is
5 x output + 0.1 x input.

**The rule.** Since #455 every `claude-code` agent was told to change files
with the Edit tool, one exact replacement per edit, never with `sed`, `awk`
or a script.

**Why it goes.** On a change in many places it forces one tool call per place:

| Job | Token cost, with / without | Seconds, with / without | Correct, with / without |
|---|---|---|---|
| Change across many places (currency) | 28,164 / 8,561 | 29.1 / 7.4 | 6/6, 6/6 |
| Booking change | 14,460 / 9,110 | 14.9 / 8.1 | 6/6, 6/6 |
| Incident lookup | 10,579 / 8,822 | 8.2 / 8.0 | 6/6, 6/6 |
| GitHub lookup | 11,102 / 9,854 | 16.8 / 13.6 | 6/6, 6/6 |

"Without" also has the parallel-lookups rule, which alone gave a cost ratio
of 0.95 (95% interval 0.898 to 1.009). Without the edit rule and with that
one, the ratio over the four jobs is 0.614 (0.585 to 0.648) for cost and
0.574 (0.543 to 0.607) for time.

**What speaks against it.** The rule was added on Sonnet 5.5, where 7 of 20
bug-fix runs needed extra calls without it and 0 of 20 with it
(`jev-and-edit-followups.md`). That has not been measured again, so Sonnet
agents may go back to some retries.

**Limits.** Small files, one model. A test on two real source files of about
6,500 and 11,800 lines decides between dropping the rule and a narrower one.
