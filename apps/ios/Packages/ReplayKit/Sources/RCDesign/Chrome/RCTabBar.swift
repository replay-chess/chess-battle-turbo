import SwiftUI

public struct RCTabItem<ID: Hashable>: Identifiable {
    public var id: ID
    public var title: String
    public var icon: RCIcon
    /// The 8 pt dot, and what a screen reader says for it.
    public var badge: String?

    public init(id: ID, title: String, icon: RCIcon, badge: String? = nil) {
        self.id = id
        self.title = title
        self.icon = icon
        self.badge = badge
    }
}

/// The bar at the bottom of a phone (`05` §10 "Tab bar"): 56 pt plus the safe area, opaque, a hairline on top, no pill.
public struct RCTabBar<ID: Hashable>: View {
    private let items: [RCTabItem<ID>]
    private let selection: ID
    private let onSelect: @MainActor (ID) -> Void

    public init(_ items: [RCTabItem<ID>], selection: ID, onSelect: @escaping @MainActor (ID) -> Void) {
        self.items = items
        self.selection = selection
        self.onSelect = onSelect
    }

    public var body: some View {
        HStack(spacing: 0) {
            ForEach(items) { item in
                let current = item.id == selection
                Button { onSelect(item.id) } label: {
                    VStack(spacing: RCSize.tabBarGap) {
                        item.icon.view(size: RCSize.iconTab)
                            .overlay(alignment: .topTrailing) { if item.badge != nil { RCNavDot().offset(x: 4, y: -2) } }
                        Text(item.title)
                            .rcTextStyle(current ? RCType.tabLabelCurrent : RCType.tabLabel)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(current ? RCColor.text : RCColor.textSoft)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(.rect)
                }
                .buttonStyle(RCNavButtonStyle())
                .modifier(RCNavItemAccessibility(item: item, isCurrent: current))
            }
        }
        .frame(height: RCSize.tabBar)
        .overlay(alignment: .top) { RCColor.border.frame(height: RCStroke.hairline) }
        .background { RCColor.bg.ignoresSafeArea(edges: .bottom) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Main navigation")
        .modifier(RCTabBarTrait())
    }
}

/// The 64 pt rail at the left of a wide window (`ref/fold` "Rail"): the same items as icons, then the account and settings.
public struct RCNavRail<ID: Hashable, Footer: View>: View {
    private let items: [RCTabItem<ID>]
    private let selection: ID
    private let onLogo: @MainActor () -> Void
    private let onSelect: @MainActor (ID) -> Void
    private let footer: Footer

    public init(
        _ items: [RCTabItem<ID>], selection: ID, onLogo: @escaping @MainActor () -> Void,
        onSelect: @escaping @MainActor (ID) -> Void, @ViewBuilder footer: () -> Footer
    ) {
        self.items = items
        self.selection = selection
        self.onLogo = onLogo
        self.onSelect = onSelect
        self.footer = footer()
    }

    public static var width: CGFloat { RCSpacing.s64 }

    public var body: some View {
        VStack(spacing: RCSpacing.s2) {
            Button(action: onLogo) {
                RCBrand.small.view(size: RCSize.brandRail).foregroundStyle(RCColor.text)
                    .frame(width: RCSize.touchTarget, height: RCSize.touchTarget).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("ReplayChess home")
            .padding(.vertical, RCSpacing.s12)

            ForEach(items) { item in
                let current = item.id == selection
                Button { onSelect(item.id) } label: {
                    item.icon.view(size: RCSize.iconControlBar)
                        .overlay(alignment: .topTrailing) {
                            if item.badge != nil { RCNavDot(onAccent: current).offset(x: 4, y: -2) }
                        }
                        .foregroundStyle(current ? RCColor.onAccent : RCColor.textSoft)
                        .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
                        .background { if current { RCColor.accent } }
                        .contentShape(.rect)
                }
                .buttonStyle(RCNavButtonStyle())
                .modifier(RCNavItemAccessibility(item: item, isCurrent: current))
            }
            Spacer(minLength: RCSpacing.s12)
            RCColor.border.frame(width: RCSize.touchTarget, height: RCStroke.hairline)
            footer.padding(.top, RCSpacing.s8)
        }
        .padding(.bottom, RCSpacing.s12)
        .frame(width: Self.width)
        .frame(maxHeight: .infinity)
        .overlay(alignment: .trailing) { RCColor.border.frame(width: RCStroke.hairline).ignoresSafeArea(edges: .bottom) }
        .background { RCColor.bg.ignoresSafeArea() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Main navigation")
    }
}

struct RCNavDot: View {
    var onAccent = false
    var body: some View {
        Circle().fill(onAccent ? RCColor.onAccent : RCColor.accent).frame(width: RCSize.tabDot, height: RCSize.tabDot)
    }
}

private struct RCNavItemAccessibility<ID: Hashable>: ViewModifier {
    let item: RCTabItem<ID>
    let isCurrent: Bool

    func body(content: Content) -> some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(item.title)
            .accessibilityValue(item.badge ?? "")
            .accessibilityAddTraits(isCurrent ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("tab-\(item.title.lowercased())")
            .modifier(LargeContent(title: item.title, icon: item.icon))
    }

    /// The bar's labels stop growing at 1.3; a long press shows them large, as in the system's bars.
    private struct LargeContent: ViewModifier {
        let title: String
        let icon: RCIcon
        func body(content: Content) -> some View {
            #if os(iOS)
            content.accessibilityShowsLargeContentViewer { Label { Text(title) } icon: { icon.image() } }
            #else
            content
            #endif
        }
    }
}

private struct RCTabBarTrait: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        content.accessibilityAddTraits(.isTabBar)
        #else
        content
        #endif
    }
}

/// `fill` behind the item while it is pressed. No scaling and no fading.
struct RCNavButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background { if configuration.isPressed { RCColor.fill } }
    }
}
