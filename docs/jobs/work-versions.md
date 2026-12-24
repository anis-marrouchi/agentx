# Record which version you approved

You say "yes, go with this one". A week later another agent picks up the work, finds two drafts, and builds the wrong one.

AgentX keeps a record of **which exact version you were shown, and what you answered**. The next agent on that work reads it in its [resume brief](/jobs/resume-brief): the version, the date, your words and where you said them.

There is nothing to turn on. To also keep a version you have not approved from going live, see [Stop an unapproved version from going live](/jobs/publish-stop).

## What counts as an approval

- **Your answer on an approval card** that names a version. It is recorded by itself, with your note.
- **Your own words in a chat or a voice talk.** The agent that heard you saves them. AgentX checks them against the message you really sent, and refuses words you did not say.

A comment that says "approved" is never an approval. Nor is a card that expired, or one its agent closed.

## What a version is

| Part | Example |
|---|---|
| Work item | `your-org/your-app#7` |
| Link | Where you can see it |
| Hash | A fingerprint of the content: a full git commit, or the SHA-256 of a file |

The hash makes the approval exact. A file edited after your yes has another hash, so it is a new version that you have not approved.

If you answer twice about the same version, the last answer counts.

## When the agent asks you again

- **Two versions wait for your answer.** The agent asks which one you mean. It does not pick.
- **You spoke before you saw it.** An answer given before this version was shown does not count for it.

## For agents

Name the version on the card, when you ask with one:

```json
{
  "title": "Landing page, second draft",
  "ask": "Go with this draft?",
  "version": {
    "work": "your-org/your-app#7",
    "link": "https://example.com/preview/7",
    "file": "drafts/landing.html"
  }
}
```

AgentX works out the hash from `file`. Pass `hash` instead for a git commit.

In a chat or a talk, use the `agentx_version` tool:

| Action | When | Needs |
|---|---|---|
| `shown` | You put a version in front of the owner | `work`, `link`, and `hash` or `file` |
| `answer` | The owner says yes or no here | The same, plus `answer` (`yes` or `no`) and `words`, their exact words |
| `list` | You want to see what is recorded | `work` |

`words` must quote the owner, not sum up what they meant. The tool refuses words that are not in the owner's recorded message.

## Limits

- A live talk that runs on Gemini or Qwen does not keep your words, so an answer there cannot be saved from the talk. The agent raises an approval card instead.
- A message you forward is someone else's words, so it does not count.
- A message you send while the agent is still working on your last one is added to that work, and its words are not kept on their own. Say it again once the agent has answered.
- Answers given before this was added are not recorded.

## Check it worked

1. Ask an agent to show you a draft for an issue and to raise an approval card that names the version.
2. Answer **Yes** on the card.
3. Ask the agent: "What is recorded for this issue?" It names the version, today's date and your answer.

## If something is wrong

- **"These words are not in the owner's recorded messages":** the agent changed your words, or you said them in another chat. Say it again in the chat where the agent works, or answer on a card.
- **"The owner could mean more than one version":** tell the agent which one, for example by its link.
- **"The owner did not start this turn":** the agent was working for another agent or a scheduled job. It has to raise an approval card.
- **Nothing is recorded after a card:** the card named no version. Ask the agent to name one next time.
