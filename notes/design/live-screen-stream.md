# Live screen stream: capture design (#3458)

Status: design input, not built. Written 2026-12-18 after the 2048 key-burst fix.

## Today

The helper captures with `CGWindowListCreateImage`: one capture per call
(`screenshot`, `grid`, the `buffer` verb at a set fps, and the key burst's
stall check, now a 48×48 grey grid about 4 times a second). Each look the
model takes is a fresh screenshot, so one look costs about 2 s (#3458).

## What Freefall does

Freefall (`app/Sources/FreefallClient/Capture.swift` in
walidboulanouar/freefall) keeps one ScreenCaptureKit stream open:

- `SCStream` with an `SCContentFilter` of one display (its own windows
  left out) or one app (`including: [app]`).
- `SCStreamConfiguration`: `minimumFrameInterval` from `maxFPS`
  (default 4, about 1 to 2.5 fps in practice), `queueDepth = 3`, frame
  size capped by `maxEdge`, `sourceRect` to crop to a region.
- Each frame: the `SCFrameStatus` (idle frames are skipped by the system),
  a cheap luma diff, downscale, JPEG at quality 0.7, with a changed rect
  and the window list as metadata.

## Proposal for AgentX

1. A long-lived `stream` verb in the helper, like `buffer`, on `SCStream`
   instead of a timer and `CGWindowListCreateImage` (deprecated on
   macOS 15 and slower per frame).
2. Filter to the app the person is working in (the window under the orb,
   `Target.resolve`), AgentX's own windows left out.
3. Send on change only: drop `.idle` frames, then a grid diff (the
   `Burst.moved` rule: any cell past a bar, not the window mean, which
   misses a small change on a big window). Downscale to 512 px JPEG.
4. A frame goes to the model only while a stream session is open, with a
   timeout; frames and tokens counted per session (#3458 criteria).
5. The key burst can read the same stream for its stall check instead of
   capturing on its own.

Open question: animated content (adverts, video) counts as change. Crop
to the target window region (`sourceRect`) or mask regions that change
on every frame before the diff.
