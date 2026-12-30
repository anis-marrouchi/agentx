import AppKit

/// The floating widget itself.
///
/// NSPanel with .nonactivatingPanel so pressing the hotkey never pulls
/// focus out of whatever you were doing — the entire point of a voice
/// assistant is that you don't stop working to use it. It floats above
/// normal windows, joins every Space, and is deliberately small.
///
/// It is the one floating widget: a small live orb at its head (Orb.swift)
/// in the answering agent's palette, the state or the words beside it, and
/// a close button that shows on hover. When an answer has more to read
/// than was spoken, the pill grows into it (PanelAnswer.swift) and
/// collapses again after a while. Drag it anywhere; the place is
/// remembered across launches.
final class Panel: NSPanel {
    static let size = NSSize(width: 284, height: 54)
    /// The orb's diameter, and the square it draws in with room for its glow.
    private static let orbDiameter: CGFloat = 36
    private static let orbFrame: CGFloat = 52

    private let label = NSTextField(labelWithString: "")
    let orb = PillOrb(diameter: Panel.orbDiameter, frameSize: Panel.orbFrame)
    /// One small orb per busy agent while more than one is (MiniOrbs.swift).
    let miniOrbs = MiniOrbsHost()
    /// Busy agents shown in the mini row; 0 hides it.
    private(set) var busyCount = 0
    /// "1 new": answers not heard yet (#1455), before the mini orbs.
    private let newBadge = NSTextField(labelWithString: "")
    /// Answers not heard yet; 0 hides the badge.
    private(set) var newCount = 0
    private let closeButton = NSButton()
    /// Answer, Later and Decline while an agent rings; Hang up during the call.
    let callBar = CallBar(frame: NSRect(x: 0, y: 15, width: 0, height: 24))
    /// The orb, the words and the close button: the pill itself, which
    /// stays where it is while the widget grows into an answer.
    let row = RowView(frame: NSRect(origin: .zero, size: Panel.size))
    /// The answer, below or above the row once the pill has grown.
    let answer = AnswerView(frame: .zero)
    let separator = NSBox()
    /// Hidden by close, Esc or the menu until the next talk key.
    var dismissed = false
    /// A recording holds the floor (#924): out until it ends, whatever is
    /// rendered meanwhile, then back as it would be.
    private(set) var concealed = false
    /// Full, or reduced (#457): the orb alone, a small circle with no words
    /// and no buttons, dragged and remembered apart from the pill; with the
    /// character standing in for the orb, the character alone, its speech
    /// bubble gone. A click, a call, an answer to read or a caption opens
    /// the full pill over the reduced form, and once the turn is over it
    /// goes back by itself (PillForm.swift).
    private(set) var form = PillForm()
    /// The reduced form shows now.
    var reduced: Bool { form.reduced }
    /// Told when the pill reduces or opens.
    var onReduced: ((Bool) -> Void)?
    /// voice.orbTextAlways off (#3573): reduced to the orb, its words and
    /// answers open only while the pointer is on it.
    var textOnHover: Bool {
        get { form.textOnHover }
        set { form.textOnHover = newValue }
    }
    /// An answer that came while the words were hidden on the orb: its
    /// height, so it opens the next time the pointer is on the orb.
    var heldAnswer: CGFloat?
    /// The answer showing was asked for ("Show the written answer"): it
    /// opens here even while answers open in Lumen's window.
    var asked = false
    /// The microphone's and the speaker's switches, on the orb's rim.
    lazy var micMark = MuteMark(on: "mic.fill", off: "mic.slash.fill", tip: Mutes.micTip) { [weak self] in self?.onMute?(.mic) }
    lazy var speakerMark = MuteMark(on: "speaker.wave.2.fill", off: "speaker.slash.fill", tip: Mutes.speakerTip) { [weak self] in self?.onMute?(.speaker) }
    enum MuteSwitch { case mic, speaker }
    var onMute: ((MuteSwitch) -> Void)?
    private var mutes = Mutes()
    private var behind: PillBusy.Activity?
    /// Above zero while the app moves or resizes the pill, so only a drag
    /// is remembered.
    var placing = 0

    // MARK: The answer (PanelAnswer.swift)

    /// Width of the pill grown into an answer.
    static let expandedWidth: CGFloat = 360
    /// Tallest the answer grows, in points, before it scrolls. From
    /// voice.card.maxHeight.
    var cardMaxHeight: CGFloat = 320
    /// Seconds the answer stays open once spoken; 0 until closed. From
    /// voice.card.timeout.
    var cardTimeout: TimeInterval = 30
    /// Grown into an answer.
    var expanded = false
    /// Which way it grew, so it collapses back to the same place.
    var growth = (above: true, alignRight: true)
    var collapseTimer: Timer?
    /// The pointer is over the widget: the answer stays open.
    var hovering = false

    /// Scrolls text too long for the pill instead of truncating it.
    ///
    /// Step text is routinely wider than 180 points, and an ellipsis hides
    /// exactly the part that makes it reassuring.
    ///
    /// The first version rotated the STRING by one character every 0.18s.
    /// That flickers, and unavoidably: every tick re-lays out the whole
    /// text, and the motion is quantised to a character width, so it jumps
    /// rather than slides. Instead the label now moves inside a clipping
    /// view, animated by Core Animation — continuous, sub-pixel, composited
    /// off the main thread, and it never touches the text once set.
    private var clip: NSView?
    private var marqueeText = ""

    private var pressedAt: NSPoint?

    /// A click acts on mouse UP, and only when the pointer has not moved.
    ///
    /// The panel is draggable by its background, so acting on mouse DOWN
    /// would fire every time someone repositioned it — you could not move
    /// the widget without talking to it.
    override func mouseDown(with event: NSEvent) {
        pressedAt = NSEvent.mouseLocation
        super.mouseDown(with: event)
    }

    /// Right-click opens the same menu as the menu-bar icon.
    override func rightMouseDown(with event: NSEvent) {
        guard let menu = contextMenu?() else { return }
        NSMenu.popUpContextMenu(menu, with: event, for: contentView ?? NSView())
    }

    /// The menu to show on right-click. Set by the app.
    var contextMenu: (() -> NSMenu)?

    /// The target agent's name, shown while listening or answering.
    var agentName: () -> String = { "" }

    /// The colour of the agent shown, for the orb.
    var agentTint: () -> NSColor = { Brand.accent }

    /// The palette of the agent shown, for the orb; nil for shades of its tint.
    var agentPalette: () -> [NSColor]? = { nil }

    /// Stay on screen when idle. Off: the pill shows only while active.
    var alwaysVisible = false

    /// Told what the orb is shown, so the character can show the same.
    var onLook: ((State, NSColor, [NSColor]?) -> Void)?
    /// Told when it comes on screen or leaves it, so a still character
    /// draws its bubble's tail again.
    var onShown: (() -> Void)?

    /// Off while the character stands in for the orb (Character.swift):
    /// the words start where the orb was.
    private(set) var showsOrb = true

    /// Set while the pill is the character's speech bubble: where the
    /// character's head is, and the screen it is on.
    private(set) var bubble: (head: NSPoint, visible: NSRect)?

    /// 0 the full bubble … 1 its three dots, while its character moves
    /// (PanelBubble.swift).
    var small: CGFloat = 0
    let dots = BubbleDots()

    /// What the bubble says while the assistant is idle (#562): the hint,
    /// the caption of what the character shows, or nothing while it is away.
    private(set) var idle = GuideMath.Idle.hint

    /// Told of every state rendered, so the menu-bar icon can follow.
    var onRender: ((State) -> Void)?

    /// Close button or Esc. The app stops speech and calls `dismiss()`.
    var onDismiss: (() -> Void)?

    /// The last state rendered, to draw again after a dismiss or a move.
    var current = State.idle

    /// A click on the pill's row talks. A click in the answer does not:
    /// that is for reading and selecting.
    override func mouseUp(with event: NSEvent) {
        defer { pressedAt = nil }
        if let start = pressedAt {
            let now = NSEvent.mouseLocation
            let moved = hypot(now.x - start.x, now.y - start.y)
            let onRow = convertToScreen(row.convert(row.bounds, to: nil)).contains(start)
            // Reduced, one click opens the pill over the orb and talks,
            // like a click on the full pill (#2092). On the mini orbs or
            // "1 new", it opens the open-requests list.
            if moved < 4 && onRow {
                if reduced { MainActor.assumeIsolated { open(clicked: true) }; onClick?() }
                else if onListPart(start) { onOpenList?() }
                else { onClick?() }
            }
        }
        super.mouseUp(with: event)
    }

    /// The mini orbs and "1 new", where a click opens the list rather
    /// than talking.
    private func onListPart(_ point: NSPoint) -> Bool {
        let parts: [NSView] = [miniOrbs, newBadge]
        return parts.contains { part in
            !part.isHidden && convertToScreen(part.convert(part.bounds, to: nil)).insetBy(dx: -3, dy: -6).contains(point)
        }
    }

    enum State {
        case idle, listening, thinking, speaking
        /// Live activity from the daemon, with seconds elapsed — the
        /// difference between "it's working" and "it's hung".
        case working(String, Int)
        /// What is being said right now, scrolled in full.
        ///
        /// "Speaking" told you the state and not the content, which is the
        /// wrong half: you already know it is speaking, you can hear it.
        /// What you cannot do is re-read a sentence that has gone past, or
        /// follow it at all in a noisy room.
        case saying(String)
        case error(String)
        /// An agent is calling: the words already name it and its reason.
        case ringing(String)
        /// A passing line at rest that already names who (#1455): "Writer ·
        /// Sent. Ask the next one", "Ops answered · hover or ⌘⌥O to hear it".
        case note(String)
        /// In a call, between turns: a click talks.
        case onCall

        var text: String {
            switch self {
            case .idle: return Hold.isOn ? "notifications held" : "hold ⌥space"
            case .listening: return "Listening"
            case .thinking: return "Thinking"
            case .speaking: return "Speaking"
            case .saying(let text): return text
            // "·" is the system's own separator glyph.
            case .working(let what, let secs): return "\(what)  ·  \(secs)s"
            case .error(let m): return m
            case .ringing(let text): return text
            case .note(let text): return text
            case .onCall: return "On call · click to talk"
            }
        }
        var color: NSColor {
            switch self {
            // AgentX blue carries every ACTIVE state, so the widget reads as one
            // thing doing work rather than a traffic light. System reds
            // and greens were macOS's voice, not the product's, and they
            // shift with the user's accent-colour setting.
            case .idle: return Hold.isOn ? Brand.warn : .tertiaryLabelColor
            case .listening: return Brand.accent
            case .thinking, .working: return Brand.primaryBright
            case .speaking, .saying: return Brand.accentDeep
            case .error: return Brand.alert
            case .ringing: return Brand.accent
            case .onCall: return Brand.accentDeep
            case .note: return Brand.primaryBright
            }
        }

        /// What the character shows. A call between turns waits for you.
        var activity: CharacterMath.Activity {
            switch self {
            case .idle, .error, .note: return .idle
            case .listening: return .listening
            case .thinking, .working: return .thinking
            case .speaking, .saying: return .speaking
            case .ringing: return .ringing
            case .onCall: return .waiting
            }
        }

        /// A call must not be missed behind the reduced form: it opens the full pill.
        var opensFullPill: Bool {
            switch self {
            case .ringing, .onCall: return true
            default: return false
            }
        }

        /// Idle is an invitation and belongs in meta type; everything else
        /// is a running commentary and belongs in body type.
        var isMeta: Bool { if case .idle = self { return true }; return false }

        /// What the orb does: follows the voice, turns a ring, or pulses.
        /// Idle and errors hold it still.
        var orbPhase: OrbModel.Phase {
            switch self {
            case .idle, .error, .onCall, .note: return .idle
            case .listening: return .listening
            case .thinking, .working: return .thinking
            // Ringing pulses, so the pill is seen as well as heard.
            case .speaking, .saying, .ringing: return .speaking
            }
        }
    }

    /// A click on the mini orbs or on "1 new": open the open-requests
    /// list (#1455). Set by the app.
    var onOpenList: (() -> Void)?

    /// The pointer came onto the pill (true) or left it. Set by the app,
    /// which opens the open-requests list after a moment's hover.
    var onHover: ((Bool) -> Void)?

    /// Called when the pill is clicked. Set by the app.
    ///
    /// The hotkey is faster once you know it, and invisible until then.
    /// A widget whose only affordance is a chord you have to be told about
    /// is a widget most people never use — "HOLD ⌥SPACE" is printed on it
    /// precisely because there was nothing to click.
    var onClick: (() -> Void)?

    init() {
        super.init(contentRect: NSRect(origin: .zero, size: Self.size),
                   styleMask: [.borderless, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        isFloatingPanel = true
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isMovableByWindowBackground = true
        hidesOnDeactivate = false

        let surface = Surface(frame: NSRect(origin: .zero, size: Self.size))
        contentView = surface
        surface.addSubview(row)
        separator.boxType = .separator
        separator.isHidden = true
        surface.addSubview(separator)
        surface.addSubview(answer)
        dots.frame = surface.bounds
        dots.autoresizingMask = [.width, .height]
        dots.alphaValue = 0
        surface.addSubview(dots)
        answer.onHeight = { [weak self] height in self?.grow(answerHeight: height) }

        // The orb, centred 28 points from the left edge; its square is
        // larger than the orb so the glow is not cut off.
        let h = Self.size.height
        orb.frame = NSRect(x: 28 - Self.orbFrame / 2, y: (h - Self.orbFrame) / 2,
                           width: Self.orbFrame, height: Self.orbFrame)
        row.addSubview(orb)

        // A clipping window the label slides behind. Clicks pass through
        // it, so pressing on the words drags the pill too.
        let clipView = PassThroughView(frame: NSRect(x: 54, y: 17, width: 196, height: 20))
        clipView.wantsLayer = true
        clipView.layer?.masksToBounds = true
        label.frame = NSRect(x: 0, y: 0, width: 196, height: 20)
        label.font = Brand.body(size: 12)
        label.lineBreakMode = .byClipping
        label.wantsLayer = true
        clipView.addSubview(label)
        row.addSubview(clipView)
        clip = clipView

        // Close, shown while the pointer is over the pill. Its space is
        // kept when hidden, so the words never jump under it.
        closeButton.frame = NSRect(x: Self.size.width - 28, y: (h - 18) / 2, width: 18, height: 18)
        closeButton.isBordered = false
        closeButton.bezelStyle = .regularSquare
        closeButton.imagePosition = .imageOnly
        closeButton.image = NSImage(systemSymbolName: "xmark.circle.fill", accessibilityDescription: "Hide")
        closeButton.contentTintColor = .secondaryLabelColor
        closeButton.toolTip = "Hide (Esc)"
        closeButton.setAccessibilityLabel("Hide the pill")
        closeButton.target = self
        closeButton.action = #selector(closeClicked)
        closeButton.isHidden = true
        row.addSubview(closeButton)
        miniOrbs.isHidden = true
        row.addSubview(miniOrbs)
        // The side menu's unread count (AfCount tone="warn"): amber at 16%
        // behind ink-coloured numbers, not AgentX blue (#2101 R11).
        newBadge.font = .monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
        newBadge.textColor = Brand.ink
        newBadge.alignment = .center
        newBadge.wantsLayer = true
        newBadge.drawsBackground = false
        newBadge.layer?.cornerRadius = 8
        newBadge.isHidden = true
        newBadge.toolTip = "Open requests (⌘⌥O)"
        row.addSubview(newBadge)
        row.addSubview(callBar)
        row.addSubview(micMark)
        row.addSubview(speakerMark)
        surface.layoutContent = { [weak self] bounds in self?.layoutContent(bounds) }
        MainActor.assumeIsolated { layoutContent(surface.bounds) }
        surface.addTrackingArea(NSTrackingArea(rect: .zero,
                                            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                            owner: self, userInfo: nil))

        render(.idle)
        restorePosition()

        NotificationCenter.default.addObserver(self, selector: #selector(moved),
                                               name: NSWindow.didMoveNotification, object: self)
        // A monitor unplugged or rearranged: bring the pill back on screen.
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged),
                                               name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    // MARK: Place

    /// The row on the edge it grew from, full width; the answer in the
    /// rest. The answer is always laid out at its full width, so its text
    /// does not reflow while the pill grows around it.
    @MainActor
    func layoutContent(_ bounds: NSRect) {
        let h = Self.size.height
        let answerHeight = max(0, bounds.height - h)
        let above = growth.above
        row.frame = NSRect(x: 0, y: above ? 0 : answerHeight, width: bounds.width, height: h)
        // Reduced, the orb is all there is: in the middle of its circle.
        orb.frame.origin.x = reduced && showsOrb ? (bounds.width - Self.orbFrame) / 2 : 28 - Self.orbFrame / 2
        // Low on the orb's rim, inside its circle, one on each side.
        for (mark, side) in [(micMark, CGFloat(-1)), (speakerMark, CGFloat(1))] {
            mark.setFrameOrigin(NSPoint(x: orb.frame.midX + side * 12 - MuteMark.side / 2, y: h / 2 - 13 - MuteMark.side / 2))
        }
        // Reduced either way, the row is not laid out: nothing of it shows.
        if reduced || small > 0 { return }
        closeButton.frame.origin.x = bounds.width - 28
        // The mini orbs sit between the words and the close button, and
        // the words give up that room while they show.
        var miniWidth = busyCount > 0 ? MiniOrbsHost.width(busyCount) : 0
        miniOrbs.frame = NSRect(x: bounds.width - 28 - miniWidth, y: (h - 24) / 2, width: miniWidth, height: 24)
        // "1 new" sits just before the mini orbs, and takes its room from the words.
        if newCount > 0 {
            effectiveAppearance.performAsCurrentDrawingAppearance {
                newBadge.layer?.backgroundColor = Brand.warn.withAlphaComponent(0.16).cgColor
            }
            let badge = Self.badgeWidth(newBadge.stringValue)
            newBadge.frame = NSRect(x: miniOrbs.frame.minX - (miniWidth > 0 ? 4 : 0) - badge, y: (h - 16) / 2, width: badge, height: 16)
            miniWidth += badge + (miniWidth > 0 ? 4 : 0)
        }
        // The call buttons sit left of those, and the words give way again.
        let callWidth = CallBar.width(callBar.mode)
        let callX = bounds.width - 28 - (miniWidth > 0 ? miniWidth + 4 : 0) - callWidth
        callBar.frame = NSRect(x: callX, y: (h - 24) / 2, width: callWidth, height: 24)
        let head: CGFloat = showsOrb ? 54 : 18
        let clipWidth = bounds.width - 34 - head - (miniWidth > 0 ? miniWidth + 4 : 0) - (callWidth > 0 ? callWidth + 4 : 0)
        if let clip, clip.frame.width != clipWidth || clip.frame.minX != head {
            clip.frame.origin.x = head
            clip.frame.size.width = clipWidth
            // Text that scrolled may fit now, and the other way round.
            marqueeText = ""
            if !current.isMeta || caption != nil { setText(label.stringValue) }
        }
        answer.frame = NSRect(x: 0, y: above ? h : 0, width: Self.expandedWidth, height: answerHeight)
        separator.frame = NSRect(x: 0, y: above ? h - 1 : answerHeight, width: bounds.width, height: 1)
    }

    /// Where it was left, kept on a screen that still exists; the
    /// bottom-right corner the first time.
    @MainActor
    func restorePosition() {
        collapse(animated: false)
        if let bubble {
            place(PillPlacement.bubble(size: frame.size, head: bubble.head, visible: bubble.visible))
            return
        }
        let screens = NSScreen.screens.map(\.visibleFrame)
        let fallback = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame ?? .zero
        // Open over the chosen orb: the pill grows from where the orb is,
        // not from the pill's own place (#2092).
        if form.home && !reduced {
            let orb = PillPlacement.clamp(saved: Config.orbOrigin, size: PillPlacement.orbSize,
                                          screens: screens, fallback: fallback, rest: PillPlacement.orbOrigin)
            place(PillPlacement.clamp(saved: PillPlacement.pill(atOrb: orb), size: frame.size,
                                      screens: screens, fallback: fallback))
            return
        }
        place(PillPlacement.clamp(saved: reduced ? Config.orbOrigin : Config.pillOrigin, size: frame.size,
                                  screens: screens, fallback: fallback,
                                  rest: reduced ? PillPlacement.orbOrigin : PillPlacement.defaultOrigin))
    }

    /// Back to where it first sat (the pill: the bottom-right corner; the
    /// orb: the middle of the bottom edge), forgetting where it was dragged.
    /// Not while it is the character's bubble: nothing would move, and
    /// the place kept for the orb look would be lost.
    @MainActor
    func resetPosition() {
        guard bubble == nil else { return }
        if reduced || form.home { Config.orbOrigin = nil } else { Config.pillOrigin = nil }
        restorePosition()
    }

    /// The menu, or voice.startReduced: the reduced form is the assistant's
    /// from now on, or the full pill is. The two forms keep their own places.
    @MainActor
    func setReduced(_ on: Bool) {
        let was = reduced
        form.choose(reduced: on)
        guard was != on else { return }
        reform()
        render(current)
    }

    /// Answers open in Lumen's window (true): the orb alone, as its button.
    @MainActor
    func setAlone(_ on: Bool) {
        guard form.alone != on else { return }
        if on { collapse(animated: false); heldAnswer = nil }
        if form.stand(alone: on, holding: callBar.mode != .hidden) { reform() }
        render(current)
    }

    /// The full pill over the chosen reduced form, for a while: clicked,
    /// until a turn has run; for a call, an answer or a caption, until it
    /// is over. Then it goes back by itself, in `render`.
    @MainActor
    func open(clicked: Bool = false) {
        guard form.open(clicked: clicked) else { return }
        reform()
        if clicked { render(current) }
    }

    /// The form changed: its shape, and its own place.
    @MainActor
    private func reform() {
        collapse(animated: false)
        shape()
        restorePosition()
        invalidateShadow()
        onReduced?(reduced)
    }

    /// The pill's shape for its form: the orb's circle while reduced with
    /// an orb to hold. Reduced with the character, the pill keeps its own
    /// shape and is hidden instead (`render`): the character shows the state.
    @MainActor
    private func shape() {
        let circle = reduced && showsOrb
        clip?.isHidden = circle
        closeButton.isHidden = true
        miniOrbs.isHidden = circle || busyCount == 0
        newBadge.isHidden = circle || newCount == 0
        // Shrunk to its dots, the bubble's shape and size are the
        // character's to set (`attach`), and the full bubble comes back at
        // once for what opens it.
        guard circle || small == 0 else { return }
        (contentView as? Surface)?.shape(circle: circle ? PillPlacement.orbSize.height : nil)
        placing += 1
        setContentSize(circle ? PillPlacement.orbSize : Self.size)
        placing -= 1
    }

    func setMutes(_ now: Mutes) {
        mutes = now
        micMark.set(off: now.mic)
        speakerMark.set(off: now.speaker ?? false)
        showMarks()
    }

    /// Off shows always; on, only to the pointer, so the icon stays plain.
    private func showMarks() {
        micMark.isHidden = !showsOrb || !(hovering || mutes.mic)
        speakerMark.isHidden = !showsOrb || mutes.speaker == nil || !(hovering || mutes.speaker == true)
    }

    /// Something to read or to use is on the pill: an answer, the call
    /// buttons, or a caption. The full pill stays for it.
    @MainActor
    private var holds: Bool { expanded || callBar.mode != .hidden || caption != nil }

    /// The character's speech bubble (#491): the pill sits above `head`,
    /// the top of the character, and goes where it goes, grown or not,
    /// never over it (#554). `small` of the way reduced to its dots,
    /// unless it has grown into an answer. It is not dragged by itself,
    /// and the place it was dragged to as a pill is kept for the orb look.
    @MainActor
    func attach(head: NSPoint, visible: NSRect, small amount: CGFloat = 0) {
        bubble = (head, visible)
        isMovableByWindowBackground = false
        // Growing or collapsing: it catches up on the next frame.
        guard placing == 0 else { return }
        shrink(expanded ? 0 : amount)
        let shape = PillPlacement.shrunk(bubbleSize, small: small)
        let size = expanded ? frame.size : shape.size
        let to = NSRect(origin: PillPlacement.bubble(size: size, head: head, visible: visible, reach: shape.reach), size: size)
        guard to != frame else { return }
        placing += 1
        setFrame(to, display: true)
        placing -= 1
    }

    /// The orb look again: a pill of its own, back where it was left.
    @MainActor
    func detach() {
        guard bubble != nil else { return }
        bubble = nil
        isMovableByWindowBackground = true
        let shrunk = small > 0
        if shrunk { shrink(0) }
        // The dots' shape undone, or the orb's circle back: the shape the
        // form has.
        if shrunk || reduced { shape() }
        restorePosition()
    }

    @MainActor
    private func place(_ origin: NSPoint) {
        placing += 1
        setFrameOrigin(origin)
        placing -= 1
    }

    /// Remember a drag. Moves the app makes itself are not saved, so a
    /// reset or a clamp never overwrites where the user put it. Dragged
    /// while grown, the pill is remembered where it will collapse to.
    @objc private func moved() {
        MainActor.assumeIsolated {
            guard placing == 0 else { return }
            if reduced { Config.orbOrigin = frame.origin; return }
            let origin = expanded ? collapsedFrame().origin : frame.origin
            // Open over the orb, a drag moves the orb with it (#2092).
            if form.home { Config.orbOrigin = PillPlacement.orb(atPill: origin); return }
            Config.pillOrigin = origin
        }
    }

    @objc private func screensChanged() {
        MainActor.assumeIsolated { restorePosition() }
    }

    // MARK: Show and hide

    /// Close, Esc or the menu: hidden until `summon()`, whatever is
    /// rendered meanwhile.
    @MainActor
    func dismiss() {
        dismissed = true
        heldAnswer = nil
        collapse(animated: false)
        hide()
    }

    /// The talk key: allowed on screen again.
    @MainActor
    func summon() {
        guard dismissed else { return }
        dismissed = false
        render(current)
    }

    /// Out for a recording, and back when it ends.
    @MainActor
    func setConcealed(_ on: Bool) {
        guard concealed != on else { return }
        concealed = on
        render(current)
    }

    /// The orb at the pill's head, or none while the character shows.
    @MainActor
    func setShowsOrb(_ on: Bool) {
        guard showsOrb != on else { return }
        showsOrb = on
        orb.isHidden = !on
        showMarks()
        orb.setOnScreen(on && isVisible)
        // Reduced, the form follows the look: the orb's circle, or the
        // character alone with the bubble hidden.
        if reduced { shape(); render(current) }
        if let content = contentView { layoutContent(content.bounds) }
    }

    @MainActor
    func show() {
        orb.setOnScreen(showsOrb)
        miniOrbs.setOnScreen(!miniOrbs.isHidden)
        if !isVisible { orderFrontRegardless(); onShown?() }
    }

    @MainActor
    private func hide() {
        closeButton.isHidden = true
        orb.setOnScreen(false)
        miniOrbs.setOnScreen(false)
        if isVisible { orderOut(nil); onShown?() }
    }

    @objc private func closeClicked() { onDismiss?() }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        MainActor.assumeIsolated { peek() }
        closeButton.isHidden = reduced
        showMarks()
        MainActor.assumeIsolated { armCollapse() }
        onHover?(true)
    }
    override func mouseExited(with event: NSEvent) {
        closeButton.isHidden = true
        hovering = false
        showMarks()
        MainActor.assumeIsolated {
            // Back to the orb at once, the answer with it; a call keeps the pill.
            if form.unpeek(holding: callBar.mode != .hidden) { reform(); render(current) }
            armCollapse()
        }
        onHover?(false)
    }

    /// The pointer on the orb with its words on hover (#3573): they open
    /// over it, with an answer that came while they were hidden.
    @MainActor
    private func peek() {
        guard showsOrb, bubble == nil, !dismissed else { return }
        let held = heldAnswer
        guard form.peek() else { return }
        heldAnswer = nil
        reform()
        render(current)
        if let held { grow(answerHeight: held) }
    }

    /// Esc, once the pill has been clicked and so holds the keyboard.
    override func cancelOperation(_ sender: Any?) { onDismiss?() }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { onDismiss?() } else { super.keyDown(with: event) }
    }

    /// ⌘C copies what is selected in the answer. The app has no Edit menu
    /// to route the shortcut there.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if expanded, event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
           event.charactersIgnoringModifiers == "c" {
            answer.copySelection()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    /// AppKit is not thread-safe. Marking this explicitly means a stray
    /// call from a delegate queue is a compile error rather than heap
    /// corruption that traps somewhere unrelated an hour later.
    @MainActor
    func render(_ state: State) {
        current = state
        // A call, or a caption to read, must not be missed behind the
        // reduced form: the full pill opens for it.
        // With the words on hover, only a call does (#3573).
        if reduced && form.opensByItself(call: state.opensFullPill) && (state.opensFullPill || caption != nil) { open() }
        // The turn over, and nothing left to read or to use: back to the
        // reduced form by itself (#457).
        if form.rendered(atRest: state.isMeta, holds: holds) { reform() }
        // The agent's colour, except where the state is the message: an
        // error, or notifications held.
        let tint: NSColor
        switch state {
        case .error: tint = Brand.alert
        case .idle where Hold.isOn: tint = Brand.warn
        default: tint = agentTint()
        }
        let colors: [NSColor]?
        switch state {
        case .error: colors = nil
        case .idle where Hold.isOn: colors = nil
        default: colors = agentPalette()
        }
        let shown = showing(state)
        orb.show(shown.orbPhase, tint: tint, colors: colors)
        // The orb alone never opens on its words: the pointer and
        // VoiceOver get them here.
        contentView?.toolTip = form.alone && reduced ? named(shown) : nil
        contentView?.setAccessibilityLabel(form.alone && reduced ? named(shown) : nil)

        label.font = Brand.body(size: 12)
        if let words = caption {
            // In the answer's text size, to be read in a small video.
            label.font = Brand.body()
            label.textColor = .labelColor
            setText(words)
        } else if state.isMeta {
            stopMarquee()
            label.attributedStringValue = Brand.metaString(state.text, color: state.color)
            label.frame.origin.x = 0
        } else {
            // The orb carries the state now, so the words are plain text
            // that reads in both themes. Errors keep their colour.
            if case .error = state { label.textColor = state.color } else { label.textColor = .labelColor }
            setText(named(state))
        }

        // Grown into an answer, it stays until it collapses, idle or not;
        // so does a pill with agents still busy in its mini orbs.
        // Reduced, the orb is the assistant's place on screen: it stays, idle or not.
        // Reduced with the character, the bubble is gone: the character shows the state.
        // A caption shows like any words; away with none, the hint does not.
        let quiet = state.isMeta && !expanded && busyCount == 0 && newCount == 0
        let gone = reduced && !showsOrb
        if dismissed || concealed || gone || (quiet && idle == .nothing) || (quiet && idle == .hint && !alwaysVisible && !reduced) { hide() } else { show() }
        // After showing or hiding: a still character draws its bubble's
        // tail only while the bubble is on screen.
        onLook?(state, tint, colors)
        armCollapse()
        onRender?(state)
    }

    /// The character was sent somewhere or back, or a play began or ended.
    @MainActor
    func setIdle(_ words: GuideMath.Idle) {
        guard words != idle else { return }
        idle = words
        render(current)
    }

    /// On screen with something to use: an answer, an error or the call
    /// buttons. The character does not play with the pointer then (#537).
    @MainActor
    var holdsSomething: Bool {
        guard isVisible else { return false }
        if case .error = current { return true }
        return expanded || callBar.mode != .hidden
    }

    /// The call buttons for this moment of a call; `.hidden` outside one.
    @MainActor
    func showCall(_ mode: CallBar.Mode) {
        guard mode != callBar.mode else { return }
        if mode != .hidden { open() }
        callBar.show(mode)
        if let content = contentView { layoutContent(content.bounds) }
    }

    /// The mini orbs: one per busy agent, or none to hide the row. The
    /// pill stays on screen while the row shows, even when idle.
    @MainActor
    func showBusy(_ orbs: [MiniOrbsModel.Orb], more: Int) {
        let count = orbs.isEmpty ? 0 : orbs.count + more
        miniOrbs.show(orbs, more: more)
        miniOrbs.isHidden = count == 0 || reduced
        if count != busyCount {
            busyCount = count
            if let content = contentView { layoutContent(content.bounds) }
            render(current)
        } else {
            miniOrbs.setOnScreen(isVisible && count > 0)
        }
    }

    /// What goes on while nobody talks to it: the orb alone shows it, as it
    /// has no mini orbs beside it.
    @MainActor
    func showBehind(_ activity: PillBusy.Activity?) {
        guard behind != activity else { return }
        behind = activity
        if form.alone { render(current) }
    }

    /// The state to draw: at rest and alone, the work behind it.
    private func showing(_ state: State) -> State {
        guard form.alone, let behind else { return state }
        switch state {
        case .idle, .note: return behind == .speaking ? .speaking : .thinking
        default: return state
        }
    }

    /// "1 new" on the pill (#1455): answers not heard yet, or none to
    /// hide it. The pill stays on screen while it shows.
    @MainActor
    func showNew(_ count: Int) {
        guard count != newCount else { return }
        newCount = count
        newBadge.stringValue = OpenRequests.newBadge(count)
        newBadge.setAccessibilityLabel("\(count) answer\(count == 1 ? "" : "s") not heard. Open requests")
        newBadge.isHidden = count == 0 || reduced
        if let content = contentView { layoutContent(content.bounds) }
        render(current)
    }

    /// The badge's width for its words: the text and room either side.
    private static func badgeWidth(_ text: String) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)]).width) + 14
    }

    /// "Nadia · Listening": who is listening or answering. Errors are the
    /// widget's own, so they carry no name.
    @MainActor
    private func named(_ state: State) -> String {
        let name = agentName()
        if name.isEmpty { return state.text }
        if case .error = state { return state.text }
        if case .ringing = state { return state.text }
        if case .note = state { return state.text }
        return "\(name) · \(state.text)"
    }

    /// Fits, or scrolls. Identical text is left alone so a per-second tick
    /// cannot restart the animation and make it stutter in place.
    @MainActor
    func setText(_ text: String) {
        guard let clipView = clip else { label.stringValue = text; return }
        let font = label.font ?? NSFont.systemFont(ofSize: 12)
        let width = (text as NSString).size(withAttributes: [.font: font]).width

        if GuideMath.fits(words: width, room: clipView.bounds.width) {
            stopMarquee()
            label.stringValue = text
            label.frame.size.width = clipView.bounds.width
            label.frame.origin.x = 0
            return
        }
        if text == marqueeText { return }
        marqueeText = text
        startMarquee(text: text, textWidth: width, in: clipView)
    }

    @MainActor
    private func startMarquee(text: String, textWidth: CGFloat, in clipView: NSView) {
        label.layer?.removeAnimation(forKey: "marquee")

        // Gap so the loop point reads as a pause rather than words colliding.
        let gap: CGFloat = 40
        let travel = textWidth + gap
        label.stringValue = text
        label.frame = NSRect(x: 0, y: 0, width: textWidth + gap, height: clipView.bounds.height)

        let slide = CABasicAnimation(keyPath: "position.x")
        slide.fromValue = label.layer?.position.x ?? 0
        slide.byValue = -travel
        // Speed proportional to length, so a long step is not punishingly
        // slow and a short one is not a blur. ~40 points a second reads at
        // a glance without demanding attention.
        slide.duration = CFTimeInterval(travel / 40)
        slide.repeatCount = .infinity
        slide.isRemovedOnCompletion = false
        label.layer?.add(slide, forKey: "marquee")
    }

    @MainActor
    func stopMarquee() {
        label.layer?.removeAnimation(forKey: "marquee")
        marqueeText = ""
    }

    // Borderless panels refuse key status unless told otherwise. The pill
    // takes it only when clicked (showing it never does: that is
    // orderFrontRegardless, not makeKey), so Esc can reach it then.
    override var canBecomeKey: Bool { true }
}

/// A view clicks go through, to the pill behind it.
private final class PassThroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// The pill's row: its background passes clicks through, so pressing
/// anywhere on it drags the pill, while its close button still clicks.
final class RowView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        return hit === self ? nil : hit
    }
}
