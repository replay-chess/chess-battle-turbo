import SwiftUI

/// A block on the page: `surface` with a hairline (`05` §10).
public struct RCCard<Content: View>: View {
    public enum Padding: Sendable {
        /// Rows bring their own.
        case none
        case compact
        case regular
        case hero
        var value: CGFloat {
            switch self {
            case .none: 0
            case .compact: RCSpacing.cardPaddingCompact
            case .regular: RCSpacing.cardPadding
            case .hero: RCSpacing.cardPaddingHero
            }
        }
    }

    private let header: String?
    private let headerAction: (title: String, run: @MainActor () -> Void)?
    private let padding: Padding
    private let isSelected: Bool
    private let content: Content

    /// `header`: an overline with a rule below, and at its right end an action.
    public init(
        _ header: String? = nil, padding: Padding = .regular, isSelected: Bool = false,
        action: (title: String, run: @MainActor () -> Void)? = nil, @ViewBuilder content: () -> Content
    ) {
        self.header = header
        self.headerAction = action
        self.padding = padding
        self.isSelected = isSelected
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let header {
                RCActionLine(spacing: RCSpacing.s8, rowSpacing: 0) {
                    Text(verbatim: header).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                        .accessibilityAddTraits(.isHeader)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } actions: {
                    if let headerAction {
                        RCButton(headerAction.title, kind: .text, action: headerAction.run).padding(.horizontal, -RCSpacing.s4)
                    }
                }
                .padding(.horizontal, padding == .none ? RCSpacing.cardPadding : padding.value)
                .frame(minHeight: RCSize.touchTarget)
                RCRule()
            }
            content.padding(padding.value).frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay {
            Rectangle().strokeBorder(isSelected ? RCColor.accent : RCColor.border, lineWidth: isSelected ? RCStroke.rule : RCStroke.hairline)
        }
    }
}

/// A whole card as one button: `Button { … } label: { RCCard { … } }.buttonStyle(.rcCard)`.
public struct RCCardButtonStyle: ButtonStyle {
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .overlay { if configuration.isPressed { RCColor.pressedOverlay } }
            .contentShape(.rect)
    }
}

extension ButtonStyle where Self == RCCardButtonStyle {
    public static var rcCard: RCCardButtonStyle { RCCardButtonStyle() }
}
