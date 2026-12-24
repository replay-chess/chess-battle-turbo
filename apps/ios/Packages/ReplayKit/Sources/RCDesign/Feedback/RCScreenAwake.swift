import SwiftUI

extension View {
    /// The display does not dim or lock while `isOn` and this view is on the screen: a search, a game, an arena. Any number
    /// of views may ask; the last one that stops gives the display back to the system.
    public func rcKeepsScreenOn(_ isOn: Bool = true) -> some View { modifier(KeepsScreenOn(isOn: isOn)) }
}

private struct KeepsScreenOn: ViewModifier {
    let isOn: Bool
    @State private var wish = ScreenAwake.Wish()

    func body(content: Content) -> some View {
        content
            .onAppear { wish.isOn = isOn }
            .onChange(of: isOn) { wish.isOn = isOn }
            .onDisappear { wish.isOn = false }
    }
}

@MainActor
enum ScreenAwake {
    private(set) static var wishes = 0 {
        didSet {
            #if canImport(UIKit)
            UIApplication.shared.isIdleTimerDisabled = wishes > 0
            #endif
        }
    }

    @MainActor
    final class Wish {
        var isOn = false {
            didSet { if isOn != oldValue { ScreenAwake.wishes += isOn ? 1 : -1 } }
        }
    }
}
