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

        /// Seconds on the screen.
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

    public let id = UUID()
    public let text: String
    public let kind: Kind
    public let action: Action?

    public init(_ text: String, kind: Kind = .info, action: Action? = nil) {
        self.text = text
        self.kind = kind
        self.action = action
    }

    /// "Game removed." with an Undo button.
    public static func undo(_ text: String, run: @escaping @MainActor @Sendable () -> Void) -> RCToast {
        RCToast(text, kind: .undo, action: Action("Undo", run: run))
    }

    public static func == (a: RCToast, b: RCToast) -> Bool { a.id == b.id }
}

/// The one place where toasts go. The next one takes the place of the one before.
@MainActor
@Observable
public final class RCToastCenter {
    public private(set) var current: RCToast?
    public init() {}

    public func show(_ toast: RCToast) {
        current = toast
        AccessibilityNotification.Announcement(toast.text).post()
    }

    public func show(_ text: String, kind: RCToast.Kind = .info) { show(RCToast(text, kind: kind)) }

    /// Only when it is still the one on the screen.
    public func dismiss(_ toast: RCToast? = nil) {
        if toast == nil || toast == current { current = nil }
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
                RCToastView(toast) { center.dismiss(toast) }
                    .id(toast.id)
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
    private let dismiss: @MainActor () -> Void
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.horizontalSizeClass) private var width
    @State private var pull = CGSize.zero
    @State private var isRunning = false

    public init(_ toast: RCToast, dismiss: @escaping @MainActor () -> Void) {
        self.toast = toast
        self.dismiss = dismiss
    }

    public var body: some View {
        HStack(spacing: RCSpacing.sheetGap) {
            toast.kind.icon.scaled(size: RCSize.iconControl).foregroundStyle(toast.kind.color)
            Text(verbatim: toast.text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, RCSpacing.s8)
            if let action = toast.action {
                RCButton(action.title, kind: .text) {
                    action.run()
                    dismiss()
                }
            }
        }
        .padding(.leading, RCSpacing.cardPaddingCompact)
        .padding(.trailing, toast.action == nil ? RCSpacing.cardPaddingCompact : RCSpacing.sheetGap)
        .frame(minHeight: RCSize.toastMinHeight)
        .background { RCColor.surface.rcShadow(.toast) }
        .overlay(alignment: .bottomLeading) {
            if !reduceMotion {
                RCColor.toastTimer.frame(height: RCStroke.rule).scaleEffect(x: isRunning ? 0 : 1, anchor: .leading)
            }
        }
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        .frame(maxWidth: width == .regular ? RCSize.toastMaxWidthTablet : RCSize.toastMaxWidth)
        .padding(.horizontal, RCSpacing.screenMargin)
        .offset(pull)
        .gesture(swipe)
        .onAppear { withAnimation(.linear(duration: toast.kind.duration)) { isRunning = true } }
        .task {
            try? await Task.sleep(for: .seconds(toast.kind.duration))
            if !Task.isCancelled { dismiss() }
        }
        .accessibilityElement(children: .contain)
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
