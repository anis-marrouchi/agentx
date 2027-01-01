# One element: the ball, the words and the picture are one shape

Design for #3941, with the control that #3942 will use. Nothing here is built into the app yet.

Open `prototype.html` in a browser to try it: buttons for every size, place and film, and the pointer works. `check.mjs` checks every frame and records the films.

## What you see

One dark glass shape. It grows out of the ball and goes back into it.

| Size | What it shows | When |
| --- | --- | --- |
| Ball | The ball alone. Under the pointer it stretches, with the microphone and the speaker inside | At rest, and while you type |
| Words | What you said, the answer, and the state | In a talk |
| Picture | The drawing, with the words under it | The answer has a drawing |
| Full | The drawing on the whole screen | You ask for it |

- **The ball stays where it is** when the size changes. The shape opens inwards: up from the lower half of the screen, down from the upper half.
- **To change side or screen** the shape closes into the ball, the ball travels, and it opens there. It is never half on two screens.
- **Every move can be cut in on.** A new order starts from the present place and speed. With Reduce motion on, it changes at once, without movement.
- **The glass is dark in the light and the dark theme**, because the drawings are made for a dark ground. Today the words follow the theme.

## The controls

- **One microphone button and one speaker button**, always beside the ball, at the same distance in every size. Off is red and stays in view.
- **One way to talk and end:** press the ball to talk, press it again to end, in every size.
- **One size button**, in the far corner, only under the pointer.
- **Gone:** the Mute and End buttons beside the words. The `M` key stays.
- Play, back and seek belong to the drawing. They show inside it, under the pointer.

## One frame, owned by the desktop app

Today the ball and the drawing are two apps with two windows, and the drawing app guesses where the ball is. That is why they overlap.

- The desktop app owns the only window. The drawing page is shown inside the shape, so one shape clips and moves both.
- The drawing engine and its local server stay as they are.
- The window is see-through, lets clicks pass, and is as large as the screen. It never changes size, because a window that changes size makes the ball jump on a Mac (#3920).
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

Every field can be left out. These rules sit in code, before anyone's choice:

1. Only the voice sets the state.
2. An unknown size, side or screen is refused.
3. A picture with nothing to draw becomes words. Words with nothing to say become the ball.
4. It never covers the text cursor: it takes the other side, or stays a ball.
5. When you type, it becomes the ball, and comes back when you stop.
6. A size or place you chose stays until the talk ends.
7. The side model moves it at most once in 4 seconds (a first guess, to tune).

For #3942 the side model makes this same call, as `side`. The talk never waits for it: if it is late or fails, the rules above decide alone.

## Build order

1. **Measure the large window first:** processor and graphics use at rest, and clicks passing through. If it costs too much, use a window of a few fixed sizes, changed only while it is a ball.
2. The shape, its motion and the one control, with the checks as tests.
3. Words in the shape; the second Mute and End go.
4. The drawing inside the shape, tried against a copy of the drawing app.
5. Two screens, typing and the text cursor.
6. The owner tries it. Only then does the separate drawing window go.

## Still open

- What the large window costs at rest. Not measured.
- Noticing that you type without reading what you type. To be proven.
- Who starts the drawing server once its own app is gone.

## Check it worked

1. Open `prototype.html` in a browser.
2. Press the size buttons quickly, one after the other. The shape turns back from where it is, and the ball stays in place.
3. Point at the ball and press the microphone. It turns red, and stays at the same place in every size.

`check.mjs` does this for every frame of six films, and for every change between sizes and places on one and two screens. The ball, the buttons and the words never overlap, never leave the shape, and the shape never leaves the screen.

This proves the shape and the rules. It does not prove the Mac window.

## If something is wrong

- **Nothing moves:** Reduce motion is on in your system settings, so every change is instant. The `calm` film shows the same.
- **`check.mjs` does not start:** it needs `PLAYWRIGHT` (the folder of the `playwright-core` package) and `CHROME` (the path of a Chrome program) set in the terminal. Recording also needs `ffmpeg`.
