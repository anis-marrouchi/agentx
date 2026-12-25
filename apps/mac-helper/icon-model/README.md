# The icon model

A small network that names the icon in a 48×48 picture: one of 74 names, or
"other". The Mac helper runs it for `icons` (#3806), on the computer, with no
library. `../Resources/icons.bin` holds its weights (340 KB).

Files:

- `classes.py`: the names, and the files in each icon set that show them
- `prep.py`: downloads the icon sets and draws them
- `train.py`: trains the network and writes `icons.bin`, and the sample the
  Swift tests compare with

## Train it again

Needs a Mac with Python 3 and `rsvg-convert` (`brew install librsvg`).

1. Make an empty folder outside the repository, for example `/tmp/icons`.
2. `python3 -m venv /tmp/icons/venv && /tmp/icons/venv/bin/pip install torch numpy pillow`
3. `/tmp/icons/venv/bin/python prep.py /tmp/icons`
4. `/tmp/icons/venv/bin/python train.py /tmp/icons 480 ../Resources/icons.bin`
5. `../test.sh` checks that the Swift code gives the trained answers.
6. When you add or rename a name, change `ICON_WORDS` in
   `src/computer-use/icons.ts` too. A test compares the two.

Training stops after the seconds given, so the weights differ a little each
time. Read the scores it prints before you keep them.

## How good it is

On four icon sets it never saw in training (Heroicons, Ionicons, Codicons,
Feather), for the weights in the repository:

| Sure at least | Right | Wrong | An icon it does not know, given a name |
|---|---|---|---|
| 0.5 | 86.5% | 1.0% | 5.3% |
| 0.8 (used to press) | 80.6% | 0.5% | 3.4% |
| 0.9 | 73.2% | 0.3% | 2.6% |

These are clean drawings. Icons on a real screen can do worse: a gear drawn as
a text symbol came out as "sun", 96% sure, so a sun is never pressed.

## Where the icons come from

Only drawings from these packages were used for training. No screenshot was.

| Set | Package | Licence | Used for |
|---|---|---|---|
| Tabler | `@tabler/icons` 3.62.0 | MIT | training |
| Phosphor | `@phosphor-icons/core` 2.1.1 | MIT | training |
| Bootstrap Icons | `bootstrap-icons` 1.13.2 | MIT | training |
| Fluent | `@fluentui/svg-icons` 1.1.348 | MIT | training |
| Material | `@material-design-icons/svg` 0.14.15 | Apache-2.0 | training |
| Heroicons | `heroicons` 2.2.0 | MIT | test only |
| Ionicons | `ionicons` 8.1.1 | MIT | test only |
| Codicons | `@vscode/codicons` 0.0.46-24 | CC-BY-4.0 | test only |
| Feather | `feather-icons` 4.29.2 | MIT | test only |

The icons themselves are not in this repository, except eight test pictures in
`../Tests/Capture/icon-sample.bin`, drawn from the test sets.
