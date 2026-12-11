# Move a chat to another computer

A long piece of work keeps your laptop busy. You can move one chat to a second computer in your **mesh** (computers running AgentX that are [linked to each other](/reference/config-operations)), such as an always-on server. The conversation goes with it, and the next messages in that chat are answered there.

You move it by hand, when it is idle. Nothing moves by itself.

## What moves, and what stays

| | |
|---|---|
| The conversation Claude Code remembers (its **transcript**) | Copied to the other computer. |
| New messages in the chat | Sent there. The answer arrives in the same chat, all at once rather than word by word. |
| Files, uncommitted changes, branches | **Stay here.** Commit and push first, and update the clone on the other computer. |
| Logins, tokens, `.env` files | **Stay here.** The other computer uses its own. |

A transcript can hold anything that was said or read in the chat, a pasted password included. Move chats only to a computer you control.

## Before you start

1. Both computers are in one mesh, with a mesh token set, and both run this version of AgentX or later.
2. The other computer has an agent with the **same id**, on the `claude-code` tier, with its own `workspace` and its own Claude Code login.
3. You know the chat's **channel** and **chat id**. For an issue on GitHub the channel is `github` and the chat id looks like `example-org/example-repo#12`. For other chats, **Terminal:** open a run's file under `.agentx/task-history/<agent id>/`: both values are in its first lines.

## Move it

1. Wait until the agent has finished answering in that chat.
2. **Terminal:** on the computer where the chat runs now:

   ```sh
   agentx sessions move coder-agent github "example-org/example-repo#12" --to server
   ```

   `server` is the other computer's name in your mesh.

## Check it worked

- The command prints `coder-agent's chat now runs on server.`
- In the Hub, the chat's **Session** tab starts with `Runs on server`.
- Send a message in the chat. The daemon log on this computer says `this chat runs on "server", sending the run there`.

## Bring it back

**Terminal:**

```sh
agentx sessions move coder-agent github "example-org/example-repo#12" --here
```

The chat runs here again, from where it was when you moved it. What was said on the other computer stays there.

## If something is wrong

| The command or the chat says | What to do |
|---|---|
| `a run is going on this chat` | Wait for the answer, then run the command again. |
| `this chat has no Claude Code session to move` | The chat has not had a run on the `claude-code` tier today or yesterday. Send a message, then move it. |
| `the session's transcript is not in the agent's workspace folder` | The chat ran in a [task worktree](/jobs/task-worktrees) or another folder. Such a chat cannot be moved yet. |
| `did not take the session: it cannot be reached now` | Check that the other computer is on: `agentx mesh list` shows it as `healthy`. |
| `did not take the session: no agent "coder-agent" there` | Add an agent with that id on the other computer. |
| `did not take the session: set a mesh token on this computer before it takes sessions` | Set a mesh token on the other computer, for example with `agentx connect mesh invite`. |
| `This chat runs on server, and it could not be reached` | The message was not answered. Turn the other computer on and send it again, or bring the chat back with `--here`. |
