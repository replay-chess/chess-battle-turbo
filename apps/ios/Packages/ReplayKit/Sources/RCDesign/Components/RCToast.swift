import Observation
import SwiftUI

/// One short message (`05` §10.1). One sentence, the object first, sentence case. In a game: text only, no button.
public struct RCToast: Identifiable, Equatable, Sendable {
    public enum Kind: CaseIterable, Sendable {
        case success, info, warning, error, achievement
        /// Something was taken away: made with `RCToast.undo(_:run:)`.
        case undo

        var icon: RCIcon {
            switch self {
            case .success: .selected
            case .info: .info
            case .warning: .offline
            case .error: .statusWarn
            case .achievement: .tournaments
            case .undo: .undo
            }
        }

        var color: Color {
            switch self {
            case .success: RCColor.good
            case .info, .undo: RCColor.text
            case .warning: RCColor.warn
            case .error: RCColor.bad
            case .achievement: RCColor.accent
            }
        }

        /// Seconds on the screen, unless the toast says otherwise.
        public var duration: Double {
            switch self {
            case .success, .info: 3
            case .achievement, .undo: 6
            case .warning, .error: 8
            }
        }
    }

    public struct Action: Sendable {
        public let title: String
        public let run: @MainActor @Sendable () -> Void
        public init(_ title: String, run: @escaping @MainActor @Sendable () -> Void) {
            self.title = title
            self.run = run
        }
    }

    /// What it is about. The next one with the same id takes its place, whether it is shown or still waits.
    public let id: String
    public let text: String
    public let kind: Kind
    public let action: Action?
    /// Seconds on the screen.
    public let duration: Double
    /// This very message: an old one with the same id cannot close the new one.
    fileprivate let token = UUID()

    /// - Parameters:
    ///   - id: messages about the same thing share one: "chl:K3F9QX", or "game" for everything that a game says about the
    ///     last move. Without an id the same words replace each other, and a message with a button stands for itself.
    ///   - seconds: how long it stays; nil = as long as others of its kind
    public init(_ text: String, kind: Kind = .info, action: Action? = nil, id: String? = nil, seconds: Double? = nil) {
        self.text = text
        self.kind = kind
        self.action = action
        self.id = id ?? (action == nil ? "\(kind):\(text)" : UUID().uuidString)
        duration = seconds ?? kind.duration
    }

    /// "Game removed." with an Undo button.
    public static func undo(_ text: String, run: @escaping @MainActor @Sendable () -> Void) -> RCToast {
        RCToast(text, kind: .undo, action: Action("Undo", run: run))
    }

    public static func == (a: RCToast, b: RCToast) -> Bool { a.token == b.token }
}

/// The one place where toasts go. One is on the screen; the others wait and are shown one after the other. While others wait,
/// one that stays long (a challenge: 60 s) gives way after its turn and comes back for the rest of its time.
@MainActor
@Observable
public final class RCToastCenter {
    /// The one on the screen.
    public var current: RCToast? { shown?.toast }
    /// Those that come after it.
    public var waiting: [RCToast] { queue.map(\.toast) }

    /// How long a toast is safe from the ones that wait.
    static let turn = Duration.seconds(6)
    /// Less than this is not worth coming back for.
    static let leastRest = Duration.seconds(3)
    /// With VoiceOver somebody first has to find the button.
    static let leastWithVoiceOver = Duration.seconds(20)

    private struct Entry {
        let toast: RCToast
        /// What is left of its time.
        var left: Duration
        var isTold = false
    }

    private var shown: Entry?
    private var queue: [Entry] = []
    /// The time since `shown` came to the screen.
    @ObservationIgnored private var elapsed: () -> Duration = { .zero }
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private let announce: @MainActor (RCToast) -> Void
    @ObservationIgnored private let hasVoiceOver: @MainActor () -> Bool

    public convenience init() { self.init(clock: ContinuousClock()) }

    init(
        clock: any Clock<Duration>, announce: @escaping @MainActor (RCToast) -> Void = { $0.announce() },
        hasVoiceOver: @escaping @MainActor () -> Bool = { RCToast.hasVoiceOver }
    ) {
        self.clock = clock
        self.announce = announce
        self.hasVoiceOver = hasVoiceOver
    }

    public func show(_ toast: RCToast) {
        var left = Duration.seconds(toast.duration)
        if toast.action != nil, hasVoiceOver() { left = max(left, Self.leastWithVoiceOver) }
        let entry = Entry(toast: toast, left: left)
        if shown == nil || shown?.toast.id == toast.id {
            present(entry)
        } else if let i = queue.firstIndex(where: { $0.toast.id == toast.id }) {
            queue[i] = entry
        } else {
            queue.append(entry)
            startTimer()
        }
    }

    public func show(_ text: String, kind: RCToast.Kind = .info) { show(RCToast(text, kind: kind)) }

    /// Takes away the one on the screen, or this one wherever it is. The next one follows.
    public func dismiss(_ toast: RCToast? = nil) {
        if toast == nil || toast == current { next() } else { queue.removeAll { $0.toast == toast } }
    }

    /// The thing that the message was about is over: a challenge was taken back.
    public func dismiss(id: String) {
        queue.removeAll { $0.toast.id == id }
        if current?.id == id { next() }
    }

    /// Nothing more: somebody else is here now.
    public func dismissAll() {
        queue = []
        next()
    }

    // MARK: Turns

    private func present(_ entry: Entry) {
        shown = entry
        shown?.isTold = true
        elapsed = clock.stopwatch()
        if !entry.isTold { announce(entry.toast) }
        startTimer()
    }

    private func next() {
        timer?.cancel()
        if queue.isEmpty { shown = nil } else { present(queue.removeFirst()) }
    }

    private func startTimer() {
        timer?.cancel()
        guard let shown else { return }
        let wait = (queue.isEmpty ? shown.left : min(shown.left, Self.turn)) - elapsed()
        timer = Task { [weak self, clock] in
            if wait > .zero { guard (try? await clock.sleep(for: wait)) != nil else { return } }
            if !Task.isCancelled { self?.turnIsOver() }
        }
    }

    private func turnIsOver() {
        if var shown {
            shown.left -= elapsed()
            if shown.left >= Self.leastRest { queue.append(shown) }
        }
        next()
    }

    /// Of the time of `toast`, how much is left: a screen that opens later draws its line from there.
    func rest(of toast: RCToast) -> Duration { shown?.toast == toast ? max(.zero, (shown?.left ?? .zero) - elapsed()) : .zero }
}

extension Clock where Duration == Swift.Duration {
    /// Says how long ago it was made.
    fileprivate func stopwatch() -> () -> Swift.Duration {
        let start = now
        return { start.duration(to: now) }
    }
}

extension RCToast {
    /// VoiceOver says it when it has finished the sentence it is in, a fault at once, and names the button.
    var spoken: AttributedString {
        var words = AttributedString(action.map { "\(text) \($0.title), button." } ?? text)
        words.accessibilitySpeechAnnouncementPriority = kind == .error || kind == .warning ? .high : .low
        return words
    }

    fileprivate func announce() { AccessibilityNotification.Announcement(spoken).post() }

    @MainActor fileprivate static var hasVoiceOver: Bool {
        #if os(iOS)
        UIAccessibility.isVoiceOverRunning
        #else
        false
        #endif
    }
}

private struct ToastCenterKey: EnvironmentKey {
    static let defaultValue: RCToastCenter? = nil
}

extension EnvironmentValues {
    /// `toasts?.show("Link copied.", kind: .success)`. Nil only when no parent has `rcToastHost`.
    public var toasts: RCToastCenter? {
        get { self[ToastCenterKey.self] }
        set { self[ToastCenterKey.self] = newValue }
    }
}

extension View {
    /// Shows the toasts of `center` at the bottom of this view, 8 above the bars that said how tall they are, and gives the
    /// centre to everything inside. The app does this once for the window and once for each screen above it.
    public func rcToastHost(_ center: RCToastCenter) -> some View {
        environment(\.toasts, center)
            .overlayPreferenceValue(RCToastInsetKey.self, alignment: .bottom) { inset in
                RCToastStage(center: center).padding(.bottom, inset + RCSpacing.s8)
            }
    }

    /// For a bar at the bottom of a screen: toasts stay above it. The tab bar, `RCControlBar` and `RCReviewBar` have it.
    public func rcToastInset(_ height: CGFloat) -> some View { transformPreference(RCToastInsetKey.self) { $0 = max($0, height) } }
}

private struct RCToastInsetKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

private struct RCToastStage: View {
    let center: RCToastCenter
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .bottom) {
            if let toast = center.current {
                RCToastView(toast, rest: center.rest(of: toast)) { center.dismiss(toast) }
                    .id(toast.token)
                    .transition(
                        reduceMotion ? .opacity : .opacity.combined(with: .offset(y: RCMotion.inBottom.fromY)))
            }
        }
        .animation(RCMotion.inBottom.animation(reduceMotion: reduceMotion), value: center.current)
    }
}

/// The toast itself. Screens do not use it directly: `toasts?.show(…)`.
public struct RCToastView: View {
    private let toast: RCToast
    /// What is left of its time, when a centre closes it.
    private let rest: Duration?
    private let dismiss: @MainActor () -> Void
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var pull = CGSize.zero
    @State private var isRunning = false

    /// Without a centre it closes itself when its time is over.
    public init(_ toast: RCToast, dismiss: @escaping @MainActor () -> Void) {
        self.init(toast, rest: nil, dismiss: dismiss)
    }

    init(_ toast: RCToast, rest: Duration?, dismiss: @escaping @MainActor () -> Void) {
        self.toast = toast
        self.rest = rest
        self.dismiss = dismiss
    }

    private var seconds: Double { rest.map { Double($0.components.seconds) + Double($0.components.attoseconds) / 1e18 } ?? toast.duration }

    public var body: some View {
        // Large words need the whole width; the button goes below them.
        let isTall = textSize.isAccessibilitySize && toast.action != nil
        let layout = isTall ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0)) : AnyLayout(HStackLayout(spacing: RCSpacing.sheetGap))
        layout {
            HStack(spacing: RCSpacing.sheetGap) {
                toast.kind.icon.scaled(size: RCSize.iconControl).foregroundStyle(toast.kind.color)
                Text(verbatim: toast.text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, RCSpacing.s8)
            }
            if let action = toast.action {
                RCButton(action.title, kind: .text) {
                    dismiss()
                    action.run()
                }
            }
        }
        // A message on top of the page: it may not cover all of it.
        .dynamicTypeSize(...DynamicTypeSize.accessibility3)
        .padding(.leading, RCSpacing.cardPaddingCompact)
        .padding(.trailing, toast.action == nil ? RCSpacing.cardPaddingCompact : RCSpacing.sheetGap)
        .frame(minHeight: RCSize.toastMinHeight)
        .background { RCColor.surface.rcShadow(.toast) }
        .overlay(alignment: .bottomLeading) {
            if !reduceMotion {
                RCColor.toastTimer.frame(height: RCStroke.rule)
                    .scaleEffect(x: isRunning ? 0 : min(1, seconds / max(toast.duration, 0.1)), anchor: .leading)
            }
        }
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        .frame(maxWidth: width == .regular ? RCSize.toastMaxWidthTablet : RCSize.toastMaxWidth)
        .padding(.horizontal, RCSpacing.screenMargin)
        .offset(pull)
        // Also from the button: a tap still is a tap.
        .highPriorityGesture(swipe)
        .onAppear { withAnimation(.linear(duration: seconds)) { isRunning = true } }
        .task {
            guard rest == nil else { return }
            try? await Task.sleep(for: .seconds(toast.duration))
            if !Task.isCancelled { dismiss() }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("toast")
        .accessibilityAction(.escape, dismiss)
    }

    /// Down or to a side; not up.
    private var swipe: some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { pull = CGSize(width: $0.translation.width, height: max(0, $0.translation.height)) }
            .onEnded { end in
                if abs(end.predictedEndTranslation.width) > 120 || end.predictedEndTranslation.height > 60 {
                    dismiss()
                } else {
                    withAnimation(RCMotion.inBottom.animation(reduceMotion: reduceMotion)) { pull = .zero }
                }
            }
    }
}
