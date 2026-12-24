import SwiftUI

#if os(iOS)
import UIKit
#endif

/// Plays the haptics of `RCHaptic`. One object for the app: the generators stay warm, so the tick comes with the touch.
@MainActor
public final class RCHapticPlayer {
    /// The switch in Settings. iOS adds its own.
    public var isEnabled = true

    #if os(iOS)
    private let selection = UISelectionFeedbackGenerator()
    private let notification = UINotificationFeedbackGenerator()
    private let light = UIImpactFeedbackGenerator(style: .light)
    private let medium = UIImpactFeedbackGenerator(style: .medium)
    private let rigid = UIImpactFeedbackGenerator(style: .rigid)
    private let soft = UIImpactFeedbackGenerator(style: .soft)
    #endif

    public init() {}

    /// Before a game: the first haptic is then on time.
    public func prepare() {
        #if os(iOS)
        guard isEnabled else { return }
        for generator in [selection, notification, light, medium, rigid] as [UIFeedbackGenerator] { generator.prepare() }
        #endif
    }

    /// The same mapping as `RCHaptic.feedback`.
    public func play(_ haptic: RCHaptic) {
        #if os(iOS)
        guard isEnabled else { return }
        switch haptic {
        case .select, .premove, .valueStep:
            selection.selectionChanged()
            selection.prepare()
        case .gameWon, .answerCorrect, .achievement: notification.notificationOccurred(.success)
        case .lowTime, .offerReceived: notification.notificationOccurred(.warning)
        case .illegalMove, .answerWrong: notification.notificationOccurred(.error)
        case .moveLanded, .arrowStart:
            light.impactOccurred()
            light.prepare()
        case .capture, .gameDrawn:
            medium.impactOccurred()
            medium.prepare()
        case .check:
            rigid.impactOccurred()
            rigid.prepare()
        case .gameLost: soft.impactOccurred()
        }
        #endif
    }
}

/// How a view makes the phone tick: `@Environment(\.rcHaptic) private var haptic`, then `haptic(.valueStep)`. The app puts
/// the real player in once; without it nothing happens.
public struct RCHapticAction: Sendable {
    private let play: @MainActor @Sendable (RCHaptic) -> Void
    public init(_ play: @escaping @MainActor @Sendable (RCHaptic) -> Void) { self.play = play }
    @MainActor public func callAsFunction(_ haptic: RCHaptic) { play(haptic) }
}

private struct HapticKey: EnvironmentKey {
    static let defaultValue = RCHapticAction { _ in }
}

extension EnvironmentValues {
    public var rcHaptic: RCHapticAction {
        get { self[HapticKey.self] }
        set { self[HapticKey.self] = newValue }
    }
}
