# Ideas inbox

The **Ideas** inbox is where you drop an idea before it is work: one line, saved at once, on the Hub or on your phone. When an idea is ready, **Start** gives it to one of your agents as a task, filed under a project if you pick one. The idea then links to its task, and the task links back to the idea.

![From an idea to a task: you drop an idea on the Hub or your phone, it waits in your inbox on the computer, you start it with an agent, a project and a Done when line; the agent gets a task within a minute, the task and the idea link to each other, and starting again opens the same task](/diagrams/idea-start.svg)

The inbox is yours alone: only the owner of the Hub sees it, and a phone sees it only once you allow it. Your ideas stay in one file on the computer, `.agentx/ideas.json`, and their words are never written to the logs.

![The Ideas page in the Hub: the line to drop an idea at the top, two open ideas with Start, and the started, done and dropped ones folded under them](/screenshots/hub-shell/ideas.png)

*Demo data; your ideas will differ.*

## Open Ideas

1. **Browser:** open the Hub as its owner and go to `/hub#page=home&pane=ideas`.
2. Or type **Ideas** in **Search agents and pages** at the top of the side menu, and press **Enter**.

If you saved your menu from the **Solo builder** or **Everything** preset in **Settings › Menu**, **Ideas** is in the side menu, with the number of open ideas next to it. With another preset, add it to your menu from the suggestions in **Settings › Menu**.

## Drop an idea

1. **Browser:** click the line at the top that reads **Drop an idea, Enter saves**.
2. Type the idea (up to 2000 characters).
3. Press **Enter**. The idea is saved and shows first in the list.

The list shows your open ideas, newest first. Ideas you started, marked done or dropped are folded under **Started, done and dropped**, with their number; click the header to see them. The inbox holds up to 500 open ideas.

## Start an idea

1. **Browser:** click **Start** on the idea's row.
2. Choose the **Agent** that does it. The list holds the agents on this computer.
3. Optional: choose a **Project**. The list holds the projects this computer knows: its project files, the projects on the Hub's [Projects](./hub.md#projects-in-the-shell) page, and the projects its open tasks are filed under.
4. Optional: write a **Done when** line (up to 300 characters), such as `the price list page is live`. It is added as the last line of the task.
5. Click **Start**.

![The Start dialog: the agent, the project and the Done when line](/screenshots/hub-shell/ideas-start.png)

The idea becomes a task owed to you, and the agent picks it up within a minute, as a task you post on the Hub. A line at the top of the page says **Started** with **Open the task**, which opens the task's page. The idea moves under **Started, done and dropped**, with its own **Open the task** link. On the task's page, the link back opens the idea in the inbox.

If you click **Start** again on the same idea, from another tab for example, no second task is made: the page says **Already started** and links the same task.

## Edit, finish or drop an idea

1. **Browser:** point at the idea's row and click **...** (**More actions**) at its right end.
2. Select **Edit** to change the words: press **Enter** to save, **Esc** to keep the old words. **Mark done** puts it under **Started, done and dropped**. **Drop** sets it aside.
3. To bring back an idea you marked done or dropped, open **Started, done and dropped**, click **...** on its row and select **Open again**.

An idea that became a task can't be edited or opened again: change the task instead. Dropped ideas, and ideas marked done without a task, leave the inbox 90 days after their last change. An idea that became a task stays, so the task's link back keeps working.

## Use Ideas on your phone

A phone uses the inbox only once you allow it, phone by phone.

1. **Terminal (computer):** from the folder that holds `agentx.json`, run `agentx app devices` and note the phone's id.
2. **Terminal (computer):** run `agentx app ideas tok_1a2b3c4d on` with that id. To pair a new phone with this permission, run `agentx app pair --ideas` instead.
3. **Phone:** open the app, tap **More**, then **Ideas**. Without the permission, **Ideas** is not in **More**.
4. **Phone:** tap the line at the top, type the idea and press **Enter** (or **Go** on the keyboard).
5. **Phone:** to start an idea, tap **Start** on its row, choose the agent, and if you like a project and a **Done when** line, then tap **Start** under them. Tap **...** on a row for **Mark done** and **Drop**.

![Ideas on the phone: the line to drop an idea and the open ideas with Start](/screenshots/mobile-app/ideas.png)

To take the permission away, run `agentx app ideas tok_1a2b3c4d off`. See [`agentx app ideas`](../reference/cli-commands.md#agentx-app-ideas-id-on-off).

## Check it worked

1. **Browser:** open `/hub#page=home&pane=ideas`, type `Test idea` in the top line and press **Enter**: it shows first in the list.
2. Click **Start** on it, choose an agent and click **Start**: the line at the top says **Started**, and **Open the task** opens a task with the words `Test idea`.
3. Click **Start** on the same idea again, from **...** › **Open the task** or a second tab: no second task shows on the Hub.
4. **Phone (with the permission):** open **More** › **Ideas**: `Test idea` is listed under **Started, done and dropped**.

## If something is wrong

- **"This idea is no longer in the inbox."** The idea was dropped or marked done more than 90 days ago and left the inbox. Its task, if it had one, is still on the Hub.
- **"… is not a project on this computer"**: pick a project from the list, or add the project on the Hub's **Projects** page first, then start the idea again.
- **"Requests are off on this computer"**: nothing would give the agent the task. In **Settings** › **Approvals**, turn on **Record and follow my requests**, then start the idea again.
- **"Start did not finish"** on an idea: the computer made the task but could not save the inbox (a full disk, for example). Click **Start** again: it opens the same task, never a second one.
- **"The inbox was changed somewhere else"**: the idea was changed on another page or on your phone while you edited it. The list reloads; make your change again.
- **"The ideas file can't be read"**: `.agentx/ideas.json` on the computer is damaged. The inbox changes nothing until you fix or remove that file.
- **No Ideas under More on the phone**: the phone does not have the permission. Run `agentx app ideas <id> on` on the computer, then reopen the app.
- **"Could not read the ideas"**: the Hub could not reach the computer, or your sign-in ended. Click **Try again**.
