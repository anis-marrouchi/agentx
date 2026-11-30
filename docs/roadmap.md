# Roadmap

What is being built now, what comes next, and what was done recently. The live list is on GitHub: the [milestones](https://github.com/anis-marrouchi/agentx/milestones) and the issues labelled `priority: p1` and `priority: p2`. This page follows them; the weekly maintainer review checks the two match.

Last checked: 30 November 2026.

## Now

The open `priority: p0` issues (milestone [2026-11](https://github.com/anis-marrouchi/agentx/milestones) is due 30 November and still has open issues):

- Talk to AgentX while agents work: the voice and chat layer split from the workers ([#2654](https://github.com/anis-marrouchi/agentx/issues/2654)).
- The desktop and phone app adopt the Orca layout and style ([#2101](https://github.com/anis-marrouchi/agentx/issues/2101)), and reach Orca's score where AgentX scores lower ([#2106](https://github.com/anis-marrouchi/agentx/issues/2106)).
- First-run setup in the app without outside help ([#2143](https://github.com/anis-marrouchi/agentx/issues/2143)).
- Google Gemini CLI or Antigravity as a third engine ([#2348](https://github.com/anis-marrouchi/agentx/issues/2348)).
- Workers an agent starts shown under that agent in the Hub ([#2145](https://github.com/anis-marrouchi/agentx/issues/2145)).
- Merge to live faster in CI and release ([#2227](https://github.com/anis-marrouchi/agentx/issues/2227)).
- Contributors, stars and visible releases ([#2105](https://github.com/anis-marrouchi/agentx/issues/2105)).

## Next

The open `priority: p1` issues, by area (full list: [p1 issues](https://github.com/anis-marrouchi/agentx/issues?q=is%3Aopen+label%3A%22priority%3A+p1%22)):

- Daemon stability and upgrades: frozen event loop on task scans ([#2319](https://github.com/anis-marrouchi/agentx/issues/2319)), drain the run queue on upgrade ([#2360](https://github.com/anis-marrouchi/agentx/issues/2360), [#2502](https://github.com/anis-marrouchi/agentx/issues/2502)), Hub layout kept on upgrade ([#2466](https://github.com/anis-marrouchi/agentx/issues/2466)).
- Agent start cost: cache-friendly prefix, smaller start context, cheaper models for routine jobs, warm sessions ([#2000](https://github.com/anis-marrouchi/agentx/issues/2000), [#2009](https://github.com/anis-marrouchi/agentx/issues/2009), [#2012](https://github.com/anis-marrouchi/agentx/issues/2012), [#2010](https://github.com/anis-marrouchi/agentx/issues/2010), [#1999](https://github.com/anis-marrouchi/agentx/issues/1999)).
- Desktop app and orb: voice in the app, floating orb, desktop control, account switch ([#2108](https://github.com/anis-marrouchi/agentx/issues/2108), [#2265](https://github.com/anis-marrouchi/agentx/issues/2265), [#2564](https://github.com/anis-marrouchi/agentx/issues/2564), [#2113](https://github.com/anis-marrouchi/agentx/issues/2113)).
- Requests and jobs: jobs ledger at creation, request project, proof links opened ([#2555](https://github.com/anis-marrouchi/agentx/issues/2555), [#2587](https://github.com/anis-marrouchi/agentx/issues/2587), [#2122](https://github.com/anis-marrouchi/agentx/issues/2122)).
- Hub: React app with one extension registry, menu per user, Ideas inbox ([#2218](https://github.com/anis-marrouchi/agentx/issues/2218), [#2149](https://github.com/anis-marrouchi/agentx/issues/2149), [#2156](https://github.com/anis-marrouchi/agentx/issues/2156)).
- Channels and safety: Slack ([#2118](https://github.com/anis-marrouchi/agentx/issues/2118)), guardrails for Codex and OpenCode ([#2119](https://github.com/anis-marrouchi/agentx/issues/2119)), nightly memory tidy ([#2117](https://github.com/anis-marrouchi/agentx/issues/2117)).
- Docs: remove old pages and re-take screenshots ([#2463](https://github.com/anis-marrouchi/agentx/issues/2463)), an interactive app demo ([#2639](https://github.com/anis-marrouchi/agentx/issues/2639)).

`priority: p2` issues follow these; see the [p2 list](https://github.com/anis-marrouchi/agentx/issues?q=is%3Aopen+label%3A%22priority%3A+p2%22).

## Done recently

**Late November:** one job ledger so assigned work is visible and keeps going ([#1861](https://github.com/anis-marrouchi/agentx/issues/1861)), and workflow step proof: ownership check, environment exposure and log leak ([#1852](https://github.com/anis-marrouchi/agentx/issues/1852)).

**Phase 1** ([milestone](https://github.com/anis-marrouchi/agentx/milestone/1)):

- A first reply in under five minutes from one command, timed in CI on Linux and macOS ([#1286](https://github.com/anis-marrouchi/agentx/issues/1286)).
- Money budgets per project, prices for other model providers, and pauses that survive a restart ([#1290](https://github.com/anis-marrouchi/agentx/issues/1290)).
- Ready-made teams for support, sales, content and dev, chosen in `agentx start` ([#1293](https://github.com/anis-marrouchi/agentx/issues/1293)).
- Schedules that report only exceptions, and named events that wake listeners ([#1289](https://github.com/anis-marrouchi/agentx/issues/1289), [#1284](https://github.com/anis-marrouchi/agentx/issues/1284)).

**Phase 2** ([milestone](https://github.com/anis-marrouchi/agentx/milestone/2)):

- Sales: lead research with a source for every fact, a daily brief and a competitor watch ([#1288](https://github.com/anis-marrouchi/agentx/issues/1288)).
- Content: drafts in your voice, a weekly calendar, and approval before posting ([#1291](https://github.com/anis-marrouchi/agentx/issues/1291)).

**Phase 3** ([milestone](https://github.com/anis-marrouchi/agentx/milestone/3)):

- Email as a channel, and a support queue that drafts replies from your documents ([#1287](https://github.com/anis-marrouchi/agentx/issues/1287)).
- An org chart in the dashboard, and owner approval before an agent-created agent starts ([#1169](https://github.com/anis-marrouchi/agentx/issues/1169)).

**Also done:** tracked numbers with readings, a Hub page and a funnel view ([#1826](https://github.com/anis-marrouchi/agentx/issues/1826)); a design study for the wiki query as the first place agents look ([#1820](https://github.com/anis-marrouchi/agentx/issues/1820)) and for agents that emit and listen to events ([#1817](https://github.com/anis-marrouchi/agentx/issues/1817)); an edge model per job and sub-agents ([#1858](https://github.com/anis-marrouchi/agentx/issues/1858)); urgent messages between agents no longer wait behind the admission gate ([#1807](https://github.com/anis-marrouchi/agentx/issues/1807)); the approvals popup records only answers the owner gave ([#1788](https://github.com/anis-marrouchi/agentx/issues/1788)); the claude-code tier's guard hook fails closed when it cannot check a call ([#1710](https://github.com/anis-marrouchi/agentx/issues/1710)); a fix for live status leaving a reopened issue open ([#1719](https://github.com/anis-marrouchi/agentx/issues/1719)); an [upgrade promise](reference/releases.md#upgrade-promise), an install matrix with its pass rate, and this roadmap; AgentX stays on 0.x for now, and 1.0 will get its own issue ([#1294](https://github.com/anis-marrouchi/agentx/issues/1294)); a worktree per coding task, a review gate on GitLab, and Linear and Jira ([#1292](https://github.com/anis-marrouchi/agentx/issues/1292)); the Hub view of every project; monthly budgets per agent; stop-all with resume after a restart; the CI checks are required before anything merges into `main` ([#989](https://github.com/anis-marrouchi/agentx/issues/989)); fewer same-day fixes on agent pull requests ([#987](https://github.com/anis-marrouchi/agentx/issues/987)); and a wiki with typed pages and links ([#811](https://github.com/anis-marrouchi/agentx/issues/811)). Place reminders closed without the real-phone check ([#681](https://github.com/anis-marrouchi/agentx/issues/681)).

Every change, release by release, is in [CHANGELOG.md](https://github.com/anis-marrouchi/agentx/blob/main/CHANGELOG.md). What a release may change, and how it is checked, is in [Releases, upgrades and security](./reference/releases.md).

## Check it worked

1. **Browser:** open the [milestones](https://github.com/anis-marrouchi/agentx/milestones). Each milestone that still has open issues is under **Now** above.
2. The **Last checked** date at the top is less than two weeks old.

## If something is wrong

- **This page and the milestones disagree:** the milestones are right. Open an issue, or a pull request that updates this page.
- **Something you need is not on the roadmap:** open an issue that says what you want to get done, not how. New issues are triaged on weekdays and get a priority label.
