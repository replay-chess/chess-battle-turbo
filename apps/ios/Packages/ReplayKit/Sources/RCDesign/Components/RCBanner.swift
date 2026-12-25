import SwiftUI

/// A message that belongs to the page and stays (`05` §10 "Banner").
public struct RCBanner: View {
    public enum Kind: CaseIterable, Sendable {
        case info, good, warn, bad

        var icon: RCIcon {
            switch self {
            case .info: .info
            case .good: .statusGood
            case .warn: .statusWarn
            case .bad: .fieldError
            }
        }

        var tone: RCTone {
            switch self {
            case .info: .neutral
            case .good: .good
            case .warn: .warn
            case .bad: .bad
            }
        }
    }

    public enum Style: Sendable {
        /// One line across the screen, 13 pt.
        case bar
        /// A box in the page, 14 pt.
        case note
    }

    private let text: String
    private let title: String?
    private let kind: Kind
    private let style: Style
    private let action: (title: String, run: @MainActor () -> Void)?
    private let dismiss: (@MainActor () -> Void)?

    public init(
        _ text: String, title: String? = nil, kind: Kind = .info, style: Style = .note,
        action: (title: String, run: @MainActor () -> Void)? = nil, dismiss: (@MainActor () -> Void)? = nil
    ) {
        self.text = text
        self.title = title
        self.kind = kind
        self.style = style
        self.action = action
        self.dismiss = dismiss
    }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
            kind.icon.scaled(size: RCSize.iconControl)
                .foregroundStyle(kind == .info ? RCColor.textSoft : kind.tone.text)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2.8 }
            RCActionLine(alignment: .firstTextBaseline, rowSpacing: 0) {
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    if let title { Text(verbatim: title).rcTextStyle(style == .bar ? RCType.uiStrong : RCType.button) }
                    Text(verbatim: text).rcTextStyle(style == .bar ? RCType.ui : RCType.buttonSecondary)
                }
                .foregroundStyle(RCColor.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, style == .bar ? RCSpacing.sheetGap : RCSpacing.s12)
            } actions: {
                if let action { RCButton(action.title, kind: .text, action: action.run).padding(.horizontal, -RCSpacing.s4) }
            }
            if let dismiss {
                RCIconButton(.close, label: "Dismiss", kind: .ghost, size: .small, action: dismiss)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4.5 }
                    .padding(.trailing, -RCIconButton.reach)
            }
        }
        .padding(.horizontal, RCSpacing.cardPaddingCompact)
        .frame(minHeight: RCSize.touchTarget)
        .background(kind.tone.ground, ignoresSafeAreaEdges: [])
        .overlay {
            if style == .note {
                Rectangle().strokeBorder(kind == .info ? RCColor.border : kind.tone.border, lineWidth: RCStroke.hairline)
            }
        }
        .overlay(alignment: .bottom) { if style == .bar { RCRule(kind == .info ? RCColor.border : kind.tone.border) } }
        .accessibilityElement(children: .contain)
    }
}
