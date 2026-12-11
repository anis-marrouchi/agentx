# Move a chat to another computer

A long piece of work keeps your laptop busy. You can move one chat to a second computer in your **mesh** (computers running AgentX that are [linked to each other](/reference/config-operations)), such as an always-on server. The conversation goes with it, and the next messages in that chat are answered there.

![How a chat moves to another computer, and how a kept copy is taken over](/diagrams/move-session.svg)

You move it by hand, when it is idle. Nothing moves by itself. A chat runs on one computer at a time, never on both.

## What moves, and what stays

| | |
|---|---|
| The conversation Claude Code remembers (its **transcript**) | Copied to the other computer. |
| New messages in the chat | Sent there. The answer arrives in the same chat, all at once rather than word by word. |
| The chat's [task worktree](/jobs/task-worktrees) (its own folder and branch), if it ran in one | Made again on the other computer, on the same branch and commit. Uncommitted changes arrive uncommitted. Commits not pushed yet are sent with it. |
| Files in the agent's main folder (its **workspace**) | **Stay here.** Commit and push first, and update the clone on the other computer. |
| Logins, tokens, `.env` files | **Stay here.** The other computer uses its own. |

A transcript can hold anything that was said or read in the chat, a pasted password included. Move chats only to a computer you control.

## Before you start

1. Both computers are in one mesh, with a mesh token set, and both run this version of AgentX or later.
2. The other computer has an agent with the **same id**, on the `claude-code` tier, with its own `workspace` and its own Claude Code login.
3. If the chat ran in a task worktree: the other computer has [worktrees turned on](/jobs/task-worktrees#turn-it-on-for-a-coding-agent) for that agent, and a clone of the same repository (the agent's `workspace` or the project file's `runbook`).
4. You know the chat's **channel** and **chat id**. For an issue on GitHub the channel is `github` and the chat id looks like `example-org/example-repo#12`. For other chats, **Terminal:** open a run's file under `.agentx/task-history/<agent id>/`: both values are in its first lines.

## Move it

1. Wait until the agent has finished answering in that chat.
2. **Terminal:** on the computer where the chat runs now:

   ```sh
   agentx sessions move coder-agent github "example-org/example-repo#12" --to server
   ```

   `server` is the other computer's name in your mesh.

## Check it worked

- The command prints `coder-agent's chat now runs on server.` A chat that ran in a task worktree adds `, in its worktree on <branch>`.
- In the Hub, the chat's **Session** tab starts with `Runs on server`.
- Send a message in the chat. The daemon log on this computer says `this chat runs on "server", sending the run there`.

## Bring it back

**Terminal:**

```sh
agentx sessions move coder-agent github "example-org/example-repo#12" --here
```

This asks the other computer to give the chat back. The chat runs here again, from where it was when you moved it. What was said on the other computer stays there.

If the other computer is gone for good, add `--force`: the chat runs here without asking it. Use it only when that computer will not run the chat again.

## Keep a copy on another computer

Your laptop sleeps; the server does not. You can have the laptop send a copy of a chat to the server after each answer, so the server can carry on while the laptop is closed.

1. **Terminal:** on the laptop, add `stageSessionsTo` to the agent in `agentx.json`, with the server's name in your mesh:

   ```json
   { "id": "coder-agent", "tier": "claude-code", "stageSessionsTo": "server" }
   ```

2. **Terminal:** restart the daemon: `agentx restart`.
3. Use the chat as usual. After each answer, the laptop sends the session (and its task worktree) to the server, which keeps it and does not run it.
4. When the laptop is asleep and you want the chat to go on, **Terminal:** on the server:

   ```sh
   agentx sessions take coder-agent github "example-org/example-repo#12"
   ```

The server refuses while the laptop answers (move the chat from the laptop instead), and for 10 minutes after the laptop's last answer. In those 10 minutes the laptop may still be running the chat. `--force` skips both checks; use it only when you are sure the laptop is off.

When the laptop wakes up, it asks the server before its next run of that chat. The server says it took the chat, so the run goes there. What the laptop said after its last copy is not on the server. If the laptop cannot reach the server more than 10 minutes after its last copy, it does not run the chat: the server may have taken it.

Limits:

- Once a chat is staged, the laptop stops answering it whenever the server has been unreachable for more than 10 minutes. If the laptop never managed to send a copy (the server was off, or `stageSessionsTo` names no peer), the chat keeps running on the laptop.
- If the laptop sleeps in the middle of an answer that lasts longer than 10 minutes, and the server takes the chat meanwhile, the laptop can still finish that answer when it wakes. Its next message then goes to the server.

## If something is wrong

| The command or the chat says | What to do |
|---|---|
| `a run is going on this chat` | Wait for the answer, then run the command again. |
| `this chat has no Claude Code session to move` | The chat has not had a run on the `claude-code` tier today or yesterday. Send a message, then move it. |
| `the session's transcript was not found on this computer` | The session was deleted or made by another Claude Code login. Send a message to start a new one, then move it. |
| `the session's worktree cannot be sent: … has no origin` or `… is on no branch` | The worktree's clone needs an `origin` and a branch. Check `git -C <worktree> status`. |
| `the worktree could not be made there: turn on worktrees for coder-agent on this computer` | On the other computer, turn on [task worktrees](/jobs/task-worktrees) for that agent. |
| `the worktree could not be made there: no checkout of …` | The other computer has no clone of that repository. Clone it into the agent's `workspace`, or point the project file's `runbook` at a clone. |
| `the worktree could not be made there: … has uncommitted changes` or `… has commits the sending computer does not have` | The worktree folder already exists there with other work. Commit and push it, or remove the folder, then move again. |
| `server is on: move the chat from there` | You ran `sessions take` while the laptop answers. Run `sessions move … --to server` on the laptop instead. |
| `server ran this chat less than 10 minutes ago` | Wait the minutes it says, or add `--force` if you are sure the laptop is off. |
| `This chat is staged on server, which could not be reached to check that it did not take the chat` | Turn the server on and send the message again. If the server is gone for good, run the `--here --force` command the message shows. |
| `This chat runs on laptop, not on this computer.` | The chat was brought back to that computer. Send messages there, or move it here again from there with `--to`. |
| The daemon log says `server took this chat; its runs go there now` | The server took the chat while this computer was asleep. Nothing to do: its next messages are answered there. |
| `did not take the session: it cannot be reached now` | Check that the other computer is on: `agentx mesh list` shows it as `healthy`. |
| `did not take the session: no agent "coder-agent" there` | Add an agent with that id on the other computer. |
| `did not take the session: set a mesh token on this computer before it takes sessions` | Set a mesh token on the other computer, for example with `agentx connect mesh invite`. |
| `This chat runs on server, and it could not be reached` | The message was not answered. Turn the other computer on and send it again, or bring the chat back with `--here`. |
