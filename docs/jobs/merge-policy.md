# Let agents merge only edge changes

Some folders of a codebase are its **core**: the parts where a mistake breaks everything else, such as the engine, the database schema or the security checks. Other folders are **edges**: pages, docs, tests and small tools, where a mistake stays small.

The **merge policy** lets agents keep merging edge changes as soon as the checks pass, and makes a change to the core wait for a person. You decide which paths are core. Until you list some, nothing is core and nothing changes.

## What it does

For each pull request (a proposed change on GitHub), AgentX reads the list of changed files and posts a status named `agentx/merge-policy` on its latest commit:

| The pull request | Status | Description starts with |
|---|---|---|
| changes no core path | **success** | "edge only" |
| changes a core path and a person approved it | **success** | "core paths changed … approved by …" |
| changes a core path and was opened by a person | **success** | "core paths changed … opened by …" |
| changes a core path, no approval yet, **required** mode | **pending** | "core paths changed … waiting for a person" |
| changes a core path, no approval yet, **advisory** mode | **success** | "[advisory] core paths changed" |
| changes a core path and someone requested changes | **pending** | "core paths changed … requested changes" |
| its changed files could not be read | **error** | "could not read the changed files" |

- "Opened by a person" means opened by a GitHub account that AgentX does not post with. A person's own pull request passes without a second review, because it is their change rather than an agent's. The accounts AgentX posts with (its GitHub App, the owner of its personal token, any account listed for an agent, and the accounts your other AgentX machines post with) always count as agents. So if one account both runs AgentX and opens your own pull requests, every core pull request from it needs an approval: the card or a review from someone else.
- A renamed file counts at its old path too, so moving a file out of a core folder is a core change. A pull request with 3,000 changed files or more counts as core, because GitHub may not list them all.

- A pull request that changes a core path also gets a **label**, `core-change` unless you choose another, so you can find these in the pull request list. The label comes off again when a later push no longer touches a core path.
- Every pull request still runs the full CI (the automatic tests GitHub runs). The policy adds a check; it never skips one.
- The policy never merges anything and never changes your branch settings. The status only blocks a merge once you make it a required check (below).

## How a person approves

An approval belongs to one commit. A new push needs a new approval.

- **On GitHub:** an **Approve** review on the latest commit, from someone other than the pull request's author and other than the accounts AgentX posts with, who is an owner, member or collaborator of the repository. If you set `approvers`, only those logins count. Each person's latest review is the one that counts: a later "Request changes" or a dismissal takes their approval back, and a standing "Request changes" from anyone who counts holds the pull request.
- **On your approvals card:** in required mode, AgentX also raises a card for you (the same cards as in [Approvals](/dashboard/approvals)) that asks whether to approve the pull request at that commit. **YES** approves it; within about a minute the status turns green. This is the way to approve when one GitHub account opens every pull request, because GitHub does not let an author approve their own pull request.

## Before you start

1. **Browser:** make sure the [GitHub channel](/reference/config-channels#github) already works: an issue in the repository reaches an agent and gets a comment.
2. **Browser:** on GitHub, open the AgentX GitHub App's settings, then **Permissions**. Give it **Commit statuses: Read and write**, **Pull requests: Read** and **Issues: Read and write** (labels are issue labels). With a personal token instead, it needs the `repo` scope.
3. **Browser:** in the repository's **Settings › Webhooks**, open the AgentX webhook and tick **Pull requests** and **Pull request reviews**.

## Turn it on

1. **Terminal:** open `agentx.json` and add your core paths under `quality.mergePolicy`. Start in `advisory` mode. The paths below are only an example; list your own:

   ```json
   "quality": {
     "mergePolicy": {
       "enabled": true,
       "mode": "advisory",
       "corePaths": ["src/engine/**", "src/auth/**", "db/migrations/**"],
       "edgePaths": ["src/engine/fixtures/**"]
     }
   }
   ```

   `*` stays inside one folder, `**` crosses folders, and a folder name on its own covers everything under it. A file that matches `edgePaths` is edge even inside a core folder.

2. **Terminal:** restart the daemon with `agentx daemon restart --when-idle`.
3. **Browser:** open or push to a pull request and look at its checks list.

### From advisory to required

In advisory mode a core change is marked but never held. Run it like this for a few days to see which pull requests count as core, and adjust the paths.

To make core changes wait for a person, once the repository owner agrees:

1. **Terminal:** set `"mode": "required"` in `agentx.json` and restart the daemon.
2. **Browser:** in the repository's **Settings › Branches**, edit the rule for `main` and add `agentx/merge-policy` to the required status checks. Turn on **Do not allow bypassing the above settings**, or an admin account (which agents may use) can merge anyway.

## Settings

Under `quality.mergePolicy`:

| Key | Type | Default | What it does |
|---|---|---|---|
| `enabled` | boolean | `false` | Turns the policy on. Off, no status or label is posted. |
| `mode` | `"advisory"` or `"required"` | `"advisory"` | Advisory passes an unapproved core change with "[advisory]". Required leaves it **pending** until a person approves. |
| `corePaths` | list of patterns | `[]` | Files that count as core. Empty: nothing is core, every pull request is "edge only". |
| `edgePaths` | list of patterns | `[]` | Exceptions carved out of `corePaths`. |
| `label` | text | `"core-change"` | The label put on a core pull request. |
| `approvers` | list of GitHub logins | `[]` | Only these logins' reviews count. Empty: owners, members and collaborators of the repository, except the author and AgentX's own accounts. |
| `ownerCard` | boolean | `true` | In required mode, raise an approvals card for each unapproved core commit. |

## Merge-ready cue

The merging agent should not wait for someone to tell it "this one passed review". When a GitHub pull request is **Ready** (open, not a draft) and its review has **passed on its head commit**, AgentX sends one `pr.merge_ready` event for that commit. It needs no merge-policy setting and sends nothing to GitHub.

A review passes in either of these ways:

- **A reviewer agent writes PASS.** The comment carries the mark of an agent listed in `quality.mergeReady.reviewers` and is posted by an AgentX GitHub account (its App bot, a token owner or a mapped agent login). A comment from any other login is ignored even if it has the mark, since anyone can type it. Its first three lines say `PASS` in capitals and name the head commit (at least 7 characters of it). For example: `**Review: PASS** on head \`9fdd8901\``. If those lines also say NOT READY, FAIL, BLOCKED or CHANGES NEEDED, it is not a pass.
- **A person approves on GitHub.** The approval is on the head commit, from someone who is not the author and not an AgentX account.

A pass on an older commit does not count, so after a new push the pull request needs a new pass. If the pass comes while the pull request is still a draft, AgentX keeps it and sends the event when the pull request is marked Ready on that same commit. Each commit gets at most one event, and the record survives a restart.

The event summary names the pull request, who passed it and the commit to merge. It also tells the merging agent to wait until CI and `agentx/merge-policy` are green: a core change still needs a person's approval. Its `ref` is the pull request's link. Subscribe the merging agent with `wake`. Anyone who only wants a copy can subscribe with `digest` or `notice`:

```json
"devops-agent": { "subscriptions": [
  { "kinds": ["pr.merge_ready"], "delivery": "wake", "prompt": "Merge the named head on green CI, or say on the PR why not." }
] },
"pm-agent": { "subscriptions": [
  { "kinds": ["pr.merge_ready"], "delivery": "digest" }
] }
```

When the pull request is merged, the daemon writes how many minutes passed between the review pass and the merge. Each event and each merge is one line in `.agentx/quality/merge-ready.jsonl`.

| Key | Type | Default | What it does |
|---|---|---|---|
| `quality.mergeReady.enabled` | boolean | `true` | Sends the event. |
| `quality.mergeReady.reviewers` | list of agent ids | `[]` | Agents whose PASS comment counts. Empty: only a person's GitHub approval counts. |

**Check it worked.** **Browser:** on a Ready pull request, have a reviewer agent write a PASS that names the head commit. The Hub's **Events** page shows `pr.merge_ready` with that pull request's link, and under it the merging agent's wake. **Terminal:** the daemon log has the line `[merge-ready] owner/repo#N@abc1234: pr.merge_ready sent`.

**If no event comes:** the log says "PASS does not name head" when the comment names an older commit or none at all. The agent must also be listed in `reviewers`, and the webhook must send **Issue comments** events (for PASS comments) or **Pull request reviews** events (for approvals). A "PASS mark from non-agent login" line means the comment was not posted by an AgentX account.

**Known limit:** a pass given on a draft is held in memory only. If the daemon restarts before the pull request is marked Ready, the reviewer has to pass it again.

## Check it worked

1. **Browser:** have an agent open a pull request that changes only an edge file. Its checks list shows `agentx/merge-policy` green with "edge only".
2. **Browser:** have an agent open a pull request that changes a core file. It gets the `core-change` label, and `agentx/merge-policy` reads "core paths changed" with the file names.
3. **Required mode:** the status is pending, and a card "Core change waiting: …" is in your approvals. Answer **YES**. Within about a minute the status turns green with "approved by".
4. **Browser:** push a new commit to that pull request. The status is pending again and a new card asks about the new commit.

## If something is wrong

- **No `agentx/merge-policy` status.** Check that `quality.mergePolicy.enabled` is `true` and that the webhook sends **Pull requests** events. Drafts are skipped until they are marked ready. **Terminal:** look for `[merge-policy]` lines in the daemon log.
- **The log says "check failed: GitHub POST …/statuses/…: 403".** The App or token cannot write commit statuses. Give it **Commit statuses: Read and write**.
- **The log says "label failed".** The App or token cannot write labels. Give it **Issues: Read and write**. The status is still posted.
- **A GitHub approval does not turn the status green.** The approval must be on the latest commit, from someone who is not the author and not an AgentX account, and the webhook must send **Pull request reviews** events. If `approvers` is set, the login must be in it.
- **No card in required mode.** `ownerCard` may be `false`, or the agent routed to the repository already has the most cards waiting allowed. The log says "owner card not raised" and why. Approve on GitHub, or answer older cards first.
- **Every pull request is "edge only".** `corePaths` is empty, or its patterns do not match. Paths are relative to the repository root, without a leading `/`.
- **A core change was merged anyway.** The status is only advisory until `agentx/merge-policy` is a required check on the branch and admins cannot bypass it.
