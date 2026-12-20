// Bench target for #3626: a small floating window. Its top part flips black
// and white on every key down and mouse down, so a checked press has an
// effect to see; its grey bottom strip ignores clicks, so a checked click
// there must come back "no change".
import AppKit
let quietHeight: CGFloat = 160
final class Flip: NSView {
  var on = false, keys = 0, clicks = 0, quiet = 0
  override var acceptsFirstResponder: Bool { true }
  func flip() { on.toggle(); layer?.backgroundColor = (on ? NSColor.white : NSColor.black).cgColor }
  override func keyDown(with e: NSEvent) { keys += 1; flip() }
  override func mouseDown(with e: NSEvent) {
    if convert(e.locationInWindow, from: nil).y < quietHeight { quiet += 1 } else { clicks += 1; flip() }
  }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let screen = NSScreen.main!.visibleFrame
let frame = NSRect(x: screen.maxX - 340, y: screen.minY + 40, width: 300, height: 200 + quietHeight)
let w = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
w.title = "agentx bench 3626"; w.level = .floating
let v = Flip(frame: NSRect(origin: .zero, size: frame.size)); v.wantsLayer = true; v.flip()
let strip = CALayer(); strip.frame = CGRect(x: 0, y: 0, width: frame.width, height: quietHeight)
strip.backgroundColor = NSColor.gray.cgColor; v.layer?.addSublayer(strip)
w.contentView = v; w.makeKeyAndOrderFront(nil); w.makeFirstResponder(v)
app.activate(ignoringOtherApps: true)
DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
  // Screen points, top-left origin: the flipping part, then the quiet strip.
  let top = NSScreen.screens[0].frame.maxY
  let r = w.convertToScreen(v.convert(v.bounds, to: nil))
  let flipH = r.height - quietHeight
  print("{\"x\":\(r.minX),\"y\":\(top - r.maxY),\"w\":\(r.width),\"h\":\(flipH),\"quiet\":{\"x\":\(r.minX),\"y\":\(top - r.maxY + flipH),\"w\":\(r.width),\"h\":\(quietHeight)}}"); fflush(stdout)
}
DispatchQueue.global().async {
  while readLine() != nil {}
  DispatchQueue.main.async { print("{\"keys\":\(v.keys),\"clicks\":\(v.clicks),\"quiet\":\(v.quiet)}"); fflush(stdout); exit(0) }
}
Timer.scheduledTimer(withTimeInterval: 120, repeats: false) { _ in exit(0) }
app.run()
