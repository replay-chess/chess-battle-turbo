import SwiftUI

private struct ReduceMotionKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// True when things must not move: iOS says so, or the person's own setting does (ARCHITECTURE R14: the system always
    /// wins). The app sets it. Use it instead of `accessibilityReduceMotion`, together with
    /// `RCMotionToken.animation(reduceMotion:)`.
    public var rcReduceMotion: Bool {
        get { self[ReduceMotionKey.self] }
        set { self[ReduceMotionKey.self] = newValue }
    }
}

extension View {
    /// Applies the person's motion setting on top of the system's to everything inside.
    public func rcMotion(_ setting: RCMotionSetting) -> some View { modifier(RCMotionModifier(setting: setting)) }
}

private struct RCMotionModifier: ViewModifier {
    let setting: RCMotionSetting
    @Environment(\.accessibilityReduceMotion) private var systemReduces

    func body(content: Content) -> some View {
        content.environment(\.rcReduceMotion, systemReduces || setting.reduces(systemReduces: systemReduces))
    }
}
