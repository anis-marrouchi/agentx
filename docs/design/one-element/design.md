# One element: the ball, the words and the picture are one shape

Design for #3941, with the control that #3942 will use. Built into the desktop app in #3946; the two typing rules (4 and 5 below) came after it, on macOS.

Open `prototype.html` in a browser to try it: buttons for every size, place and film, and the pointer works. `check.mjs` checks every frame and records the films.

## What you see

One dark glass shape. It grows out of the ball and goes back into it.

| Size | What it shows | When |
| --- | --- | --- |
| Ball | The ball alone. Under the pointer it stretches, with the microphone and the speaker inside | At rest |
| Words | What you said, the answer, and the state | In a talk |
| Picture | The drawing, with the words under it | The answer has a drawing |
| Full | The drawing on the whole screen | You ask for it |

- **The ball stays where it is** when the size changes. The shape opens inwards: up from the lower half of the screen, down from the upper half.
- **To change side or screen** the shape closes into the ball, the ball travels, and it opens there. It is never half on two screens.
- **A hand on the picture, or on the bar under it,** moves the whole shape as it is, open and at its size, and the talk goes on. Let go, it glides to the nearest side at that height. It crosses to another screen when the hand does.
- **Every move can be cut in on.** A new order starts from the present place and speed. With Reduce motion on, it changes at once, without movement.
- **The glass is dark in the light and the dark theme**, because the drawings are made for a dark ground. Its colour is set in one place: the `--glass` lines at the top of `orb.css`.

## The controls

- **One microphone button and one speaker button**, always beside the ball, at the same distance in every size. Off is red and stays in view.
- **One way to talk and end:** press the ball to talk, press it again to end, in every size.
- **Three window buttons**, in the far corner, in sight for as long as a drawing is open: close, shrink to the ball, full screen. Beside plain words only the size button shows, under the pointer.
- **Shrink and close never end a live talk.** Only the ball does: a press on it, or Escape on it with no drawing open.
- **Gone:** the Mute and End buttons beside the words. The `M` key stays.
- Play, back and seek belong to the drawing. They show inside it, under the pointer.

## One frame, owned by the desktop app

Before, the ball and the drawing were two apps with two windows, and the drawing app guessed where the ball was. That is why they overlapped.

- The desktop app owns the only window. The drawing page is shown inside the shape, so one shape clips and moves both.
- The drawing engine and its local server stay as they are.
- The window is see-through, lets clicks pass, and is as large as the screen. It never changes size, because a window that changes size makes the ball jump on a Mac (#3920).
- Measured on one Mac with the built orb (1440 × 900 screen): at rest the large window costs no more than a small one, or than no orb at all. While it thinks it costs about one percent of a processor core more. The numbers are on #3941.
- The drawing app starts the engine and its server. When it is set to join the orb, it opens no window of its own, and the orb shows its page.
- On Linux and Windows the window is only as large as the shape, and there is no drawing engine.
- Without the drawing engine, people get the ball and the words.
- The separate drawing app stays as the way back until the owner has said yes.

## One control

Everything that changes the element goes through one call. It answers what changed, or why not.

```js
element({
  state: "speaking",                                  // rest, listening, thinking, speaking
  size: "picture",                                    // orb, words, picture, full
  at: { screen: 0, side: "right", height: 0.8 },      // height: 0 is the top, 1 the bottom
  content: { kind: "picture", you: "…", text: "…" },  // none, words, picture
}, "side");                                           // who asks: voice, person, agent, side
```

`at: { near: { x, y } }` puts the ball beside a point for now, and `at: { near: null }` takes it back to its own place ([Follow, or beside the thing](#follow-or-beside-the-thing)).

Every field can be left out. These rules sit in code, before anyone's choice:

1. Only the voice sets the state.
2. An unknown size, side or screen is refused.
3. A picture with nothing to draw becomes words. Words with nothing to say become the ball.
4. It never covers the text cursor: it takes the other side, or stays a ball. Beside something, the ball keeps its place and the words open another way.
5. When you type, it becomes the ball, and comes back when you stop.
6. A size or place you chose stays until the talk ends. That also ends following: the orb stays where it is, and does not follow again in that talk.
7. The side model moves it at most once in 4 seconds (a first guess, to tune). Starting to follow is such a move. The small steps after it are free.
8. Only the side model follows something, only during a talk, and never from full screen. In full screen no choice of the side model moves it: not a step, not a freer place, not the way home. They wait until you leave it.

For #3942 the side model makes this same call, as `side`. Rules in code choose the place, where the least is covered; the model chooses, from the words of the talk, only the size and one of three: stay, follow the pointer, or go beside the thing. Measured on 20 made-up screens, the best model only agreed with the rules on the place, so windows and pointer never leave the Mac. The talk never waits for it: if it is late or fails, the rules decide alone.

## Follow, or beside the thing

When something is shown or explained, the orb goes along (#3942). Vision, Anis by voice, 2027-01-01: the side model also decides whether the orb follows the cursor, "above all when something is being demonstrated or explained", and highlights the thing being explained.

![The orb at its own place, then beside the pointer, then beside a marked button](./beside.png)

- **Stay** is the normal case. **Follow** is for a demo, or steps you do now. **Beside** is for an answer about one thing on your screen.
- **The thing** is found on your Mac. The words the voice says now are compared with the names in the front window. The one that is named gets the blue frame computer use already draws. The frame goes when the voice says the next words or stops.
- **No mark rather than a wrong one.** A short word such as "Save" counts only when it is said as a name. Two things with the same name get no mark. Private windows and apps you excluded are not read.
- **An agent that points** at something has its own highlight. The orb goes beside that, and nothing else is marked.
- **Calm.** It keeps still while it is near enough (260 px). Otherwise it waits until the pointer rests, or takes one step in 0.7 seconds. It is never on the pointer, and when you reach for the orb it does not run away. These numbers are first guesses, to tune.
- **Its own place is never changed by this.** The place beside something is not saved. When the talk ends it goes home.
- **Drag it, or choose a size,** while it follows, and it stays where you left it until the talk ends. A dragged place is saved; after a size it goes home.
- **A press that moves nothing changes nothing**, on the ball or on the ring around it: it saves no place, and the orb goes on following.
- **No sure answer** from the model: it goes on as it was. At the start of a talk that is its own place.

## Out of the way of typing

Rules 4 and 5 run on a Mac only. Both change what is shown, never what was asked for, so everything comes back by itself.

- **What is known.** AgentX Helper counts key presses and asks the app in front where its text cursor is. It never learns which key, and never asks for the text. It says one line for each change: `{"typing": true, "caret": {"x": 205, "y": 418, "width": 1, "height": 18}}`. The desktop app passes it to the orb. The side model (#3942) hears that you type too: it asks nothing and moves nothing until you stop.
- **Typing** is two key presses within one second. It ends 1.5 seconds after the last one. Both are first guesses, to tune.
- **The other side is not saved.** The place you chose stays yours: the ball goes back when the cursor has left.
- **A call** shows while you type. It takes the free side when there is one.
- **The pointer on the ball** keeps it on its side.
- **Full screen** covers the cursor, because you asked for it. Typing makes it the ball.
- **Typing into the orb or its drawing** changes nothing.
- **Keys AgentX presses for you** count too, so the ball also steps aside while an agent types.
- **On an empty last line,** some apps do not say which of two lines the cursor is on. Then the box is two lines high and covers both.
- **When an app does not say where its cursor is,** only rule 5 works there: the orb is the ball while you type, but it can cover the cursor while you do not. Web pages in Chrome and apps made with Electron (VS Code, Slack) say it only after another program has asked them to open up for assistive tools. AgentX Helper does not ask just for the orb, because some of these apps then change how they work: VS Code turns on its screen reader mode. After an agent has read the app's screen, the cursor is known there too.

![The orb in the real app: a drawing is open, only the ball while someone types, and the other side when the text cursor was under it](./steps-aside.png)

The ball is red in these pictures because the test app had no AgentX to talk to.

## What is left

- The owner tries it. Only then does the separate drawing window go.

## Check it worked

1. Open `prototype.html` in a browser.
2. Press the size buttons quickly, one after the other. The shape turns back from where it is, and the ball stays in place.
3. Point at the ball and press the microphone. It turns red, and stays at the same place in every size.

`check.mjs` does this for every frame of six films, and for every change between sizes and places on one and two screens. The ball, the buttons and the words never overlap, never leave the shape, and the shape never leaves the screen.

This checks the prototype. The app has the same checks as tests: `apps/desktop/test/orb-shape.test.mjs`. The typing rules are in the app only, tested there and in `orb-page.test.mjs` and `typing.test.mjs`.

## If something is wrong

- **Nothing moves:** Reduce motion is on in your system settings, so every change is instant. The `calm` film shows the same.
- **`check.mjs` does not start:** it needs `PLAYWRIGHT` (the folder of the `playwright-core` package) and `CHROME` (the path of a Chrome program) set in the terminal. Recording also needs `ffmpeg`.
