import SwiftUI

/// What a screen puts into the shell's top bar. Set it with `topBarTitle`, `topBarTrailing`, `topBarBack` and
/// `topBarHidden` anywhere inside the screen.
public struct TopBarItems {
    public var title: String?
    public var trailing: AnyView?
    /// The label beside the back arrow. Nil = the title of the screen below.
    public var backLabel: String?
    /// Runs instead of going back: "Leave the game?".
    public var backAction: (@MainActor () -> Void)?

    public init() {}

    mutating func merge(_ next: TopBarItems) {
        title = next.title ?? title
        trailing = next.trailing ?? trailing
        backLabel = next.backLabel ?? backLabel
        backAction = next.backAction ?? backAction
    }
}

public struct TopBarItemsKey: PreferenceKey {
    public static var defaultValue: TopBarItems { TopBarItems() }
    public static func reduce(value: inout TopBarItems, nextValue: () -> TopBarItems) { value.merge(nextValue()) }
}

/// Its own key: hiding the bar changes the screen's insets, the items only change the bar.
public struct TopBarHiddenKey: PreferenceKey {
    public static var defaultValue: Bool { false }
    public static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

extension View {
    private func topBarItems(_ change: @escaping (inout TopBarItems) -> Void) -> some View {
        transformPreference(TopBarItemsKey.self, change)
    }

    /// The centred title of the detail bar.
    public func topBarTitle(_ title: String?) -> some View {
        topBarItems { $0.title = title ?? $0.title }
    }

    /// The right side of the detail bar: at most two 44 pt buttons, or the "SAVED" word of Settings.
    public func topBarTrailing(@ViewBuilder _ content: () -> some View) -> some View {
        let view = AnyView(content())
        return topBarItems { $0.trailing = view }
    }

    /// Another label for the back button, and something to do instead of going back.
    public func topBarBack(label: String? = nil, action: (@MainActor () -> Void)? = nil) -> some View {
        topBarItems {
            $0.backLabel = label ?? $0.backLabel
            $0.backAction = action ?? $0.backAction
        }
    }

    /// No bar: the screen fills the whole height and draws its own.
    public func topBarHidden(_ hidden: Bool = true) -> some View {
        preference(key: TopBarHiddenKey.self, value: hidden)
    }
}
