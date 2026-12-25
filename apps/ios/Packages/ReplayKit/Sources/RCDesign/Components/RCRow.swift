import SwiftUI

/// A row that leads somewhere (`05` §10 "Row (hub)"): a picture, a title, a line below, an arrow.
public struct RCRow<Leading: View, Trailing: View>: View {
    private let title: String
    private let subtitle: String?
    private let leading: Leading
    private let trailing: Trailing
    private let action: (@MainActor () -> Void)?

    /// `action` nil: the row only shows something.
    public init(
        _ title: String, subtitle: String? = nil, action: (@MainActor () -> Void)? = nil,
        @ViewBuilder leading: () -> Leading, @ViewBuilder trailing: () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.action = action
        self.leading = leading()
        self.trailing = trailing()
    }

    public var body: some View {
        if let action {
            Button(action: action) { content }.buttonStyle(RCRowStyle())
        } else {
            content.accessibilityElement(children: .combine)
        }
    }

    private var content: some View {
        HStack(spacing: RCSpacing.s12) {
            RCPictureAndWords(leading: { leading }) {
                Text(verbatim: title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                if let subtitle { Text(verbatim: subtitle).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            }
            trailing
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s6)
        .frame(minHeight: RCSize.rowHub)
    }
}

/// The start of a row. At the largest text sizes the picture goes above the words, which then have the whole width: no word is
/// broken that fits on a line.
private struct RCPictureAndWords<Leading: View, Words: View>: View {
    @ViewBuilder let leading: Leading
    @ViewBuilder let words: Words
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout = textSize >= .accessibility3 ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s6)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        layout {
            leading
            VStack(alignment: .leading, spacing: RCSpacing.s2) { words }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension RCRow where Leading == RCRowIcon {
    public init(
        _ title: String, subtitle: String? = nil, icon: RCIcon, action: (@MainActor () -> Void)? = nil,
        @ViewBuilder trailing: () -> Trailing
    ) {
        self.init(title, subtitle: subtitle, action: action, leading: { RCRowIcon(icon) }, trailing: trailing)
    }
}

extension RCRow where Leading == RCRowIcon, Trailing == RCRowArrow {
    public init(_ title: String, subtitle: String? = nil, icon: RCIcon, action: @escaping @MainActor () -> Void) {
        self.init(title, subtitle: subtitle, action: action, leading: { RCRowIcon(icon) }, trailing: { RCRowArrow() })
    }
}

/// The 20 pt icon at the start of a row.
public struct RCRowIcon: View {
    private let icon: RCIcon
    private let color: Color
    public init(_ icon: RCIcon, color: Color = RCColor.text) {
        self.icon = icon
        self.color = color
    }
    public var body: some View { icon.scaled(size: RCSize.iconTab, weight: .row).foregroundStyle(color) }
}

/// The arrow at the end of a row.
public struct RCRowArrow: View {
    public init() {}
    public var body: some View { RCIcon.forward.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft) }
}

/// A row of Settings (`05` §10 "Row (settings)"): icon, title, value, chevron.
public struct RCSettingsRow: View {
    public enum End: Sendable { case chevron, external, none }

    private let title: String
    private let icon: RCIcon?
    private let value: String?
    private let note: String?
    private let end: End
    private let isDanger: Bool
    private let action: (@MainActor () -> Void)?
    @Environment(\.dynamicTypeSize) private var textSize

    public init(
        _ title: String, icon: RCIcon? = nil, value: String? = nil, note: String? = nil, end: End = .chevron, isDanger: Bool = false,
        action: (@MainActor () -> Void)? = nil
    ) {
        self.title = title
        self.icon = icon
        self.value = value
        self.note = note
        self.end = end
        self.isDanger = isDanger
        self.action = action
    }

    public var body: some View {
        if let action {
            Button(action: action) { content }.buttonStyle(RCRowStyle()).accessibilityValue(value ?? "")
        } else {
            content.accessibilityElement(children: .combine)
        }
    }

    private var content: some View {
        HStack(spacing: RCSpacing.s12) {
            RCPictureAndWords(leading: { if let icon { RCRowIcon(icon, color: isDanger ? RCColor.bad : RCColor.text) } }) {
                Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(isDanger ? RCColor.bad : RCColor.text)
                if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                // Beside the title there is no room for it in very large text.
                if textSize.isAccessibilitySize { valueText }
            }
            if !textSize.isAccessibilitySize { valueText.lineLimit(1).truncationMode(.middle) }
            switch end {
            case .chevron: RCIcon.rowChevron.scaled(size: Self.chevron).foregroundStyle(RCColor.textSoft)
            case .external: RCIcon.externalLink.scaled(size: Self.chevron).foregroundStyle(RCColor.textSoft)
            case .none: EmptyView()
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.rowSettings)
    }

    @ViewBuilder private var valueText: some View {
        if let value {
            Text(verbatim: value).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).accessibilityHidden(action != nil)
        }
    }

    private static let chevron: CGFloat = 14
}

/// Rows under an overline, with hairlines between them and around the group.
public struct RCRowGroup<Content: View>: View {
    private let title: String?
    private let note: String?
    private let content: Content

    public init(_ title: String? = nil, note: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.note = note
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if let title {
                Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    .padding(.horizontal, RCSpacing.screenMargin).accessibilityAddTraits(.isHeader)
            }
            RCStack { content }
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay(alignment: .top) { RCRule() }
                .overlay(alignment: .bottom) { RCRule() }
            if let note {
                Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .padding(.horizontal, RCSpacing.screenMargin)
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// Views below each other with a hairline between two, none after the last.
public struct RCStack<Content: View>: View {
    private let inset: CGFloat
    private let content: Content
    public init(inset: CGFloat = 0, @ViewBuilder content: () -> Content) {
        self.inset = inset
        self.content = content()
    }

    public var body: some View {
        if #available(iOS 18, macOS 15, *) {
            Group(subviews: content) { rows in
                VStack(spacing: 0) {
                    ForEach(rows) { row in
                        row
                        if row.id != rows.last?.id { rule }
                    }
                }
            }
        } else {
            _VariadicView.Tree(Rows(inset: inset)) { content }
        }
    }

    private var rule: some View { RCRule(RCColor.borderSubtle).padding(.leading, inset) }

    /// The same on iOS 17, which has no `Group(subviews:)`.
    private struct Rows: _VariadicView_UnaryViewRoot {
        let inset: CGFloat

        func body(children: _VariadicView.Children) -> some View {
            VStack(spacing: 0) {
                ForEach(children) { child in
                    child
                    if child.id != children.last?.id { RCRule(RCColor.borderSubtle).padding(.leading, inset) }
                }
            }
        }
    }
}
