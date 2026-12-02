# Roadmap

What is being built now, what comes next, and what was done recently. The live list is on GitHub: the [milestones](https://github.com/anis-marrouchi/agentx/milestones) and the issues labelled `priority: p0`, `priority: p1` and `priority: p2`. This page follows them; the weekly maintainer review checks the two match.

Last checked: 2 December 2026.

## Now

The open `priority: p0` issues. Milestone [2026-11](https://github.com/anis-marrouchi/agentx/milestones) passed its due date (30 November) and has no open issues left; [2026-12](https://github.com/anis-marrouchi/agentx/milestones) is due 31 December, with 81 issues open.

- Talk to AgentX while agents work, and an event bus for agents ([#2654](https://github.com/anis-marrouchi/agentx/issues/2654)).
- The desktop and phone app adopt the Orca layout and style ([#2101](https://github.com/anis-marrouchi/agentx/issues/2101)), and reach Orca's score where AgentX scores lower ([#2106](https://github.com/anis-marrouchi/agentx/issues/2106)).
- Merge to live faster in CI and release ([#2227](https://github.com/anis-marrouchi/agentx/issues/2227)).
- Contributors, stars and visible releases ([#2105](https://github.com/anis-marrouchi/agentx/issues/2105)).

## Next

The open `priority: p1` issues, by area (full list: [p1 issues](https://github.com/anis-marrouchi/agentx/issues?q=is%3Aopen+label%3A%22priority%3A+p1%22)):

- Voice: Claude voice answers in 2 to 3 seconds ([#2902](https://github.com/anis-marrouchi/agentx/issues/2902)), room voices kept out of live talk ([#2848](https://github.com/anis-marrouchi/agentx/issues/2848)), the orb shows the spoken words in live talk on agent calls, not only the hint ([#2950](https://github.com/anis-marrouchi/agentx/issues/2950)).
- Phone app: agent calls that ring like a WhatsApp call ([#2713](https://github.com/anis-marrouchi/agentx/issues/2713)).
- Desktop app and orb: voice in the app, desktop control, running sessions view ([#2108](https://github.com/anis-marrouchi/agentx/issues/2108), [#2564](https://github.com/anis-marrouchi/agentx/issues/2564), [#2109](https://github.com/anis-marrouchi/agentx/issues/2109)).
- Token use and limits: cut token usage ([#2891](https://github.com/anis-marrouchi/agentx/issues/2891)), every model account under 80% of its weekly window ([#2920](https://github.com/anis-marrouchi/agentx/issues/2920)), smaller start context, warm sessions, resume gate in shadow ([#2009](https://github.com/anis-marrouchi/agentx/issues/2009), [#2010](https://github.com/anis-marrouchi/agentx/issues/2010), [#1999](https://github.com/anis-marrouchi/agentx/issues/1999)).
- Daemon stability: AgentX senses its machine and acts ([#2914](https://github.com/anis-marrouchi/agentx/issues/2914)), frozen event loop on task scans ([#2319](https://github.com/anis-marrouchi/agentx/issues/2319)), the desktop app when the daemon stalls ([#2648](https://github.com/anis-marrouchi/agentx/issues/2648)), a short drain on upgrade ([#2502](https://github.com/anis-marrouchi/agentx/issues/2502)).
- Hub and requests: React app with one extension registry ([#2218](https://github.com/anis-marrouchi/agentx/issues/2218)), a member tracks their own requests ([#2242](https://github.com/anis-marrouchi/agentx/issues/2242)), proof links opened ([#2122](https://github.com/anis-marrouchi/agentx/issues/2122)), coordination borrowed from Vercel Board ([#2150](https://github.com/anis-marrouchi/agentx/issues/2150)), a recap button on answers ([#2724](https://github.com/anis-marrouchi/agentx/issues/2724)).
- Channels and docs: Slack ([#2118](https://github.com/anis-marrouchi/agentx/issues/2118)), remove old doc pages and re-take screenshots ([#2463](https://github.com/anis-marrouchi/agentx/issues/2463)).

`priority: p2` issues follow these; see the [p2 list](https://github.com/anis-marrouchi/agentx/issues?q=is%3Aopen+label%3A%22priority%3A+p2%22).

## Done recently

**Late November and early December:** Google Gemini CLI or Antigravity as a third engine ([#2348](https://github.com/anis-marrouchi/agentx/issues/2348)); full-duplex live voice on the desktop orb ([#2796](https://github.com/anis-marrouchi/agentx/issues/2796)) and the orb saying what the agent is doing ([#2838](https://github.com/anis-marrouchi/agentx/issues/2838)); live talk in the phone app ([#2823](https://github.com/anis-marrouchi/agentx/issues/2823)) and its call hang-up ([#2878](https://github.com/anis-marrouchi/agentx/issues/2878)); a floating orb that calls back when a long request is done ([#2265](https://github.com/anis-marrouchi/agentx/issues/2265)), an orb you can move ([#2549](https://github.com/anis-marrouchi/agentx/issues/2549)) and room for its text ([#2625](https://github.com/anis-marrouchi/agentx/issues/2625)); Claude and Codex account switch with usage in the bottom bar ([#2113](https://github.com/anis-marrouchi/agentx/issues/2113)); a second message on a busy Codex chat no longer fails ([#2934](https://github.com/anis-marrouchi/agentx/issues/2934)); first-run setup in the app without outside help ([#2143](https://github.com/anis-marrouchi/agentx/issues/2143)); workers an agent starts shown under that agent ([#2145](https://github.com/anis-marrouchi/agentx/issues/2145)); a menu that fits each user ([#2149](https://github.com/anis-marrouchi/agentx/issues/2149)) and the Ideas inbox ([#2156](https://github.com/anis-marrouchi/agentx/issues/2156)); the Hub layout kept on upgrade ([#2466](https://github.com/anis-marrouchi/agentx/issues/2466)); a start prefix reused from cache ([#2000](https://github.com/anis-marrouchi/agentx/issues/2000)) and a cheaper model for routine jobs ([#2012](https://github.com/anis-marrouchi/agentx/issues/2012)); the jobs ledger at creation ([#2555](https://github.com/anis-marrouchi/agentx/issues/2555)) and requests sorted by project ([#2587](https://github.com/anis-marrouchi/agentx/issues/2587)); guardrails for Codex and OpenCode ([#2119](https://github.com/anis-marrouchi/agentx/issues/2119)); a nightly memory tidy ([#2117](https://github.com/anis-marrouchi/agentx/issues/2117)); an interactive demo of the apps on the docs site ([#2639](https://github.com/anis-marrouchi/agentx/issues/2639)); one job ledger ([#1861](https://github.com/anis-marrouchi/agentx/issues/1861)); and workflow step proof ([#1852](https://github.com/anis-marrouchi/agentx/issues/1852)).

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
