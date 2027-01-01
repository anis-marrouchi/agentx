// --- The desktop helper contract (#1594) ---
//
// The daemon and the CLI talk to the desktop helper by subcommand, flags as
// `--name value`, and one JSON object on stdout. A failure exits non-zero
// and prints {"ok":false,"error":"..."}. Long-lived verbs read lines on
// stdin until EOF, so they never outlive the process that started them.
//
// A flag's value is always the argument right after it, even when that
// value starts with `--` ("--help" as a banner message is text). A helper
// reads flags left to right by position; it never searches argv for a
// flag's name, which would match a value spelled like one.
//
// Every helper, whatever the OS, answers these verbs with the same output.
// The macOS helper (apps/mac-helper) is the reference; a Windows helper
// answers the same verbs, so src/computer-use, point, teach and live-teach
// do not change. test/computer-use/helper-contract.test.ts holds this table
// and apps/mac-helper/Sources/AgentXHelper/main.swift to the same list.
//
// Coordinates are screen points with a top-left origin, across all
// displays, in the same convention for every verb, so a rect from `read`
// or `ocr` can go straight to `point` or `click`. On Windows that means the
// helper is per-monitor DPI aware and reports logical (scaled) pixels.

export type HelperTier = "read" | "act" | "overlay" | "notify" | "check"

export interface HelperVerb {
  verb: string
  tier: HelperTier
  /** What it does, in a few words. */
  does: string
  /** True for verbs that run until stdin closes. */
  longLived?: boolean
  /** What the macOS helper uses. */
  macos: string
  /** What a Windows helper is expected to use. */
  windows: string
}

export const HELPER_VERBS: readonly HelperVerb[] = [
  { verb: "read", tier: "read", does: "the focused window's accessibility tree", macos: "AXUIElement", windows: "UI Automation" },
  { verb: "focused", tier: "read", does: "what has keyboard focus", macos: "AXUIElement", windows: "UI Automation (FocusedElement)" },
  { verb: "hittest", tier: "read", does: "what is on top at a point", macos: "AXUIElement + window list", windows: "UI Automation (ElementFromPoint)" },
  { verb: "ocr", tier: "read", does: "text read off the screen", macos: "Vision", windows: "Windows.Media.Ocr" },
  { verb: "icons", tier: "read", does: "the front window's icons, named by a small on-device model, each with how sure it is; an app in --refuse is never captured", macos: "CGWindowListCreateImage + a small network on the CPU", windows: "Windows.Graphics.Capture + the same weights" },
  { verb: "capture", tier: "read", does: "a screenshot of a region", macos: "CGWindowListCreateImage", windows: "Windows.Graphics.Capture or DXGI" },
  { verb: "grid", tier: "read", does: "a region as a grid of average colours, one per cell", macos: "CGWindowListCreateImage + downscale", windows: "Windows.Graphics.Capture or DXGI + downscale" },
  { verb: "screens", tier: "read", does: "display geometry", macos: "NSScreen", windows: "EnumDisplayMonitors, per-monitor DPI" },
  { verb: "buffer", tier: "read", does: "the last seconds of a region, kept in memory", longLived: true, macos: "CGWindowListCreateImage", windows: "Windows.Graphics.Capture or DXGI" },
  { verb: "stream", tier: "read", does: "one app's windows on a live stream, the last seconds kept in memory", longLived: true, macos: "ScreenCaptureKit (SCStream)", windows: "Windows.Graphics.Capture per window" },
  { verb: "camera-hands", tier: "read", does: "the camera's last moment, read as rock, paper or scissors; no picture leaves the helper", longLived: true, macos: "AVCaptureSession + Vision hand pose", windows: "MediaCapture + a hand pose model" },
  { verb: "typing", tier: "read", does: "that the person types and where the text cursor is, sent to the desktop app; never which key or what text", longLived: true, macos: "CGEventSource key counter + AXUIElement", windows: "Raw Input, key presses only counted + UI Automation (TextPattern)" },
  { verb: "point", tier: "overlay", does: "move the cursor to a rect and highlight it", macos: "CGEvent + NSPanel", windows: "SendInput + layered window" },
  { verb: "click", tier: "act", does: "press where the cursor is", macos: "CGEvent", windows: "SendInput or UIA Invoke" },
  { verb: "press", tier: "act", does: "a plain click on the control at a point, without the pointer; refuses when it has no press", macos: "AXUIElement (AXPress)", windows: "UI Automation (InvokePattern)" },
  { verb: "bgclick", tier: "act", does: "a plain click sent to the app at a point, without the pointer and without bringing it to the front; refuses before sending when it cannot", macos: "CGEvent.postToPid", windows: "PostMessage to the window" },
  { verb: "scroll", tier: "act", does: "scroll where the cursor is", macos: "CGEvent", windows: "SendInput" },
  { verb: "drag", tier: "act", does: "drag from the cursor to a point, modifiers held", macos: "CGEvent", windows: "SendInput" },
  { verb: "mouse", tier: "act", does: "a mouse button down, a move (a drag while down) or up, at a point", macos: "CGEvent", windows: "SendInput" },
  { verb: "hold", tier: "act", does: "hold a key, or a mouse button where the cursor is, for some seconds", macos: "CGEvent", windows: "SendInput" },
  { verb: "type", tier: "act", does: "type text into the focused control", macos: "CGEvent", windows: "SendInput or UIA Value" },
  { verb: "key", tier: "act", does: "press one key with modifiers", macos: "CGEvent", windows: "SendInput" },
  { verb: "window", tier: "act", does: "minimize, maximize, full screen or close one app's main window, never a floating panel", macos: "AXUIElement", windows: "UI Automation (WindowPattern)" },
  { verb: "keys", tier: "act", does: "press several keys in one go, repeated for a while, and tell whether the window changed", macos: "CGEvent", windows: "SendInput" },
  { verb: "bgkeys", tier: "act", does: "the same keys, sent to a named app while another one is in front", macos: "CGEvent.postToPid", windows: "PostMessage to the window" },
  { verb: "serve", tier: "act", does: "stay running and answer key, click, press, bgclick, point, window, read, icons, scroll and held (keys, a button and steady movement kept until stop), one JSON line each, so an action does not start a process", longLived: true, macos: "CGEvent + NSPanel, stdin lines", windows: "SendInput + layered window, stdin lines" },
  { verb: "hud", tier: "overlay", does: "the lesson heads-up display", longLived: true, macos: "NSPanel", windows: "layered WS_EX_TRANSPARENT top-most window" },
  { verb: "presence", tier: "overlay", does: "the agent's own drawn cursor and name tag", longLived: true, macos: "NSPanel", windows: "layered WS_EX_TRANSPARENT top-most window" },
  { verb: "annotate", tier: "overlay", does: "marks drawn over the live screen, click-through, hidden from capture", longLived: true, macos: "NSPanel per display, sharingType none", windows: "layered WS_EX_TRANSPARENT top-most window per monitor, WDA_EXCLUDEFROMCAPTURE" },
  { verb: "notify", tier: "notify", does: "a banner under the helper's name", macos: "UNUserNotificationCenter", windows: "toast notification" },
  { verb: "notify-status", tier: "notify", does: "whether banners are allowed", macos: "UNUserNotificationCenter", windows: "ToastNotifier.Setting" },
  { verb: "trusted", tier: "check", does: "whether the helper may read and act, and capture the screen", macos: "Accessibility grant; Screen Recording preflight", windows: "always true at the same integrity level; elevated targets are refused (UIPI)" },
  { verb: "ask-access", tier: "check", does: "ask the OS for Accessibility or Screen Recording", macos: "AXIsProcessTrustedWithOptions prompt / CGRequestScreenCaptureAccess", windows: "nothing to ask; answers ok" },
]

/** The verbs a new helper needs first, so it can be built in steps:
 *  `agentx point` reads the screen and highlights; a lesson then clicks,
 *  types and shows the agent's cursor. */
export const POINT_VERBS = ["read", "ocr", "point"] as const
export const TEACH_VERBS = [...POINT_VERBS, "focused", "hittest", "click", "type", "key", "scroll", "hud", "presence"] as const
