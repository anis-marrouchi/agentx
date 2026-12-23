# Show agents what was already decided

Agents start each session fresh, so a new piece of work can quietly undo something you settled weeks ago, or bring back a question you already closed.

**Precedent cards** fix that. A precedent card is one line about a decision already taken: a pull request that was merged, a request that was closed, or a founding rule in your repository's `CLAUDE.md`. AgentX writes the cards itself. When an agent gets new work (an issue, a request, or a hand-off from another agent), the cards about the same part of the product are added to its brief, along with the open issues there. Two pieces of work on the same thing meet before either one is built.

## What gets a card

- **A merged pull request** on a repository you list. The card holds the pull request's title, its link, and the **areas** (parts of the product) its changed files touch.
- **A closed request.** The line starts with how it ended: `Done:`, `Declined:` or `Dropped:`. A dropped request never reads as a decision that was taken.
- **A founding rule**: every `##` section of the repository's `CLAUDE.md` whose heading contains the word "Rule". Other headings, and `###` or deeper headings, do not become cards.

AgentX writes a card as soon as the merge or close happens. Once a minute after it starts, and then once a day, it also looks for merges and closes it missed (for example while it was restarting) and writes those cards too. The first time it does this, it reads the last 30 days, so the cards are not empty on day one.

## What a new brief is shown

1. AgentX reads the brief's words and the file paths it names, and works out which areas it touches.
2. It picks up to 6 cards from those areas, newest first. At most 2 of the 6 are founding rules, and rules are only shown for work on their own repository.
3. It adds up to 5 open issues from the same areas, never the issue being worked on.

When a hand-off names the issue or merge request it is about (its **home**), that decides which project the work belongs to, whatever other projects the message mentions. If the home is a link AgentX cannot read, no cards are given.

Only work on a repository listed in `precedents.repos` is given cards, and only the cards of that repository. A chat with no project, or with a project that is not listed (a client chat, for example), gets none. Scheduled jobs are not given cards either: they are not new work.

## Turn it on

1. **In a text editor:** open `agentx.json` in your install folder.
2. Add the repositories whose pull requests should get cards:

   ```json
   {
     "precedents": {
       "repos": ["your-org/your-app"]
     }
   }
   ```

3. **In a terminal:** restart the daemon with `agentx daemon restart`.

The GitHub channel must be set up for these repositories: AgentX uses its token to read pull requests and issues.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `precedents.enabled` | `true` | Writes cards and shows them. Request cards are written even with no repository listed. |
| `precedents.repos` | `[]` | GitHub repositories (`owner/repo`) whose merged pull requests, rules and open issues are kept. |
| `precedents.seedDays` | `30` | How far back the first sweep reads. |
| `precedents.briefs` | `true` | Adds the matching cards to new briefs. |
| `precedents.resume` | `true` | Starts a hand-off or issue work with [where that work stands](/jobs/resume-brief). |
| `precedents.publishStop` | `[]` | Projects (`group/project`) where [an unapproved version cannot go live](/jobs/publish-stop), each with its deploy commands if it has any. |

To record which exact version of a design you approved, see [Record which version you approved](/jobs/work-versions).

## Commands

All are run **in a terminal**, in the install folder.

| Command | What it shows |
|---|---|
| `agentx precedents list` | How many cards there are, and the 10 newest. |
| `agentx precedents replay your-org/your-app#12` | The cards and open issues that issue's brief would be given, without starting a run. Reads the issue with `GITHUB_TOKEN`, or pass `--text`. Add `--before 2026-11-19` to use only the cards written before that date, as when the issue was opened. |
| `agentx precedents counts` | Three approximate counts for the last 7 days (`--since YYYY-MM-DD` for another start): fixes in an area another pull request changed in the two weeks before; briefs that raised a closed item by its number; reviews that failed a change on Rule A, Rule B or Orca. Also how many [publishes were stopped](/jobs/publish-stop), and how many of them you marked as for nothing. Add `--until YYYY-MM-DD` to end the window on that day (not included), as the weekly communication report does for its Monday-to-Monday week; `--json` for a script. |
| `agentx precedents compare <approved> <other>` | What differs between two versions of a page: headings, words, images, animations, prices and links. Each side is a file or a web address. |
| `agentx precedents sweep` | Writes the missed cards now, as the daily sweep does. |
| `agentx precedents export` | Writes the merged pull request and rule cards to `docs/precedents/` in a repository checkout, one file per month. Request cards are never exported: their words can name people or money. |

The daemon never commits the export. Someone runs `agentx precedents export` in a checkout and opens a pull request with the result.

## Check it worked

1. Merge a pull request on a listed repository.
2. **In a terminal:** run `agentx precedents list`. The pull request is the newest card.
3. Run `agentx precedents replay your-org/your-app#<an open issue about the same part>`. The card is in the list.

## If something is wrong

- **No cards from pull requests:** check that the repository is in `precedents.repos`, spelled `owner/repo`, and that the GitHub channel has a token for it. The daemon log has lines starting with `[precedents]`.
- **A card is missing after a restart:** the sweep writes it within a minute of the start. Run `agentx precedents sweep` to write it now.
- **A hand-off gets cards of the wrong project:** name the issue it is about as its home. With no home, AgentX goes by the one project the message names.
- **A brief gets cards about the wrong part of the product:** the areas are listed in `src/precedents/areas.ts`. Change their words or paths in a pull request.
