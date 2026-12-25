import SwiftUI

/// The parts of the paywall (`05` §10.3). Every price, period and trial is a parameter: the store says them at run time, in
/// the person's currency (ARCHITECTURE R29). There is no price in this file.
public struct RCPlanCard<Footer: View>: View {
    private let name: String
    private let price: String
    private let period: String
    private let note: String?
    private let features: [String]
    private let footer: Footer

    /// `price` "$4.99" and `period` "/ month" as the store writes them. `footer`: the period switch, the button, the terms.
    public init(
        _ name: String, price: String, period: String, note: String? = nil, features: [String],
        @ViewBuilder footer: () -> Footer = { EmptyView() }
    ) {
        self.name = name
        self.price = price
        self.period = period
        self.note = note
        self.features = features
        self.footer = footer()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
            // A price is never cut: it goes below the name, and the period below the price.
            RCActionLine(alignment: .firstTextBaseline, spacing: RCSpacing.s16, rowSpacing: RCSpacing.s4) {
                Text(verbatim: name).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, alignment: .leading)
            } actions: {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s4) { priceText }
                    VStack(alignment: .leading, spacing: 0) { priceText }
                }
            }
            .accessibilityElement(children: .combine)
            if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            RCFeatureList(features)
            footer
        }
        .padding(Self.padding)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.accent, lineWidth: RCStroke.hairline) }
        .overlay(alignment: .top) { RCColor.accent.frame(height: RCStroke.rule) }
    }

    @ViewBuilder private var priceText: some View {
        Text(verbatim: price).rcTextStyle(RCType.price).foregroundStyle(RCColor.text)
        Text(verbatim: period).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
    }

    private static var padding: CGFloat { 18 }
}

/// Lines with a check.
public struct RCFeatureList: View {
    private let features: [String]
    public init(_ features: [String]) { self.features = features }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            ForEach(features, id: \.self) { feature in
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
                    RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.accent)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                    Text(verbatim: feature).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// "What happens after you start": two columns, the second one tinted.
public struct RCPlanTable: View {
    public struct Row: Hashable, Sendable {
        public let title: String
        public let first: String
        public let second: String
        public init(_ title: String, _ first: String, _ second: String) {
            self.title = title
            self.first = first
            self.second = second
        }
    }

    private let head: Row
    private let rows: [Row]

    public init(head: Row, rows: [Row]) {
        self.head = head
        self.rows = rows
    }

    public var body: some View {
        VStack(spacing: 0) {
            line(head, height: 28, isHead: true)
            ForEach(rows, id: \.self) { row in
                RCRule(RCColor.borderSubtle)
                line(row, height: 32, isHead: false)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    private func line(_ row: Row, height: CGFloat, isHead: Bool) -> some View {
        HStack(spacing: 0) {
            cell(row.title, isHead: isHead, isFirst: true).frame(maxWidth: .infinity, alignment: .leading)
            cell(row.first, isHead: isHead).frame(width: Self.column)
            cell(row.second, isHead: isHead).frame(width: Self.column).frame(maxHeight: .infinity).background(RCColor.accentTint, ignoresSafeAreaEdges: [])
        }
        .frame(minHeight: height)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private static let column: CGFloat = 84

    private func cell(_ text: String, isHead: Bool, isFirst: Bool = false) -> some View {
        Text(verbatim: text)
            .rcTextStyle(isHead ? RCType.tag : isFirst ? RCType.ui : RCType.rating)
            .foregroundStyle(isHead || !isFirst ? RCColor.textSoft : RCColor.text)
            .multilineTextAlignment(isFirst ? .leading : .center)
            .padding(.horizontal, isFirst ? RCSpacing.s12 : RCSpacing.s4)
            .padding(.vertical, RCSpacing.s4)
    }
}

/// The card that stands in place of a paid part (`05` §10.3 "Renew sheet"). It is part of the screen, not above it: the
/// person can always go on without it.
public struct RCRenewCard: View {
    public struct Option {
        let icon: RCIcon
        let title: String
        let note: String?
        let run: @MainActor () -> Void
        /// "Engine only, no explanation", "Not now".
        public init(_ title: String, note: String? = nil, icon: RCIcon, run: @escaping @MainActor () -> Void) {
            self.title = title
            self.note = note
            self.icon = icon
            self.run = run
        }
    }

    private let title: String
    private let message: String
    private let button: String
    private let isLoading: Bool
    private let terms: String?
    private let options: [Option]
    private let action: @MainActor () -> Void

    /// `terms`: the store's price and period under the button.
    public init(
        _ title: String, message: String, button: String, isLoading: Bool = false, terms: String? = nil, options: [Option] = [],
        action: @escaping @MainActor () -> Void
    ) {
        self.title = title
        self.message = message
        self.button = button
        self.isLoading = isLoading
        self.terms = terms
        self.options = options
        self.action = action
    }

    public var body: some View {
        VStack(spacing: 0) {
            Capsule().fill(RCColor.borderStrong).frame(width: RCSize.grabberWidth, height: RCSize.grabberHeight)
                .padding(.top, RCSpacing.s8).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    Text(verbatim: title).rcTextStyle(RCType.paywallHead).foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text(verbatim: message).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                }
                RCButton(button, size: .large, fills: true, isLoading: isLoading, action: action)
                if let terms {
                    Text(verbatim: terms).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                        .frame(maxWidth: .infinity).multilineTextAlignment(.center)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(RCSpacing.sheetPadding)
            ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                RCRule(RCColor.borderSubtle)
                RCSettingsRow(option.title, icon: option.icon, note: option.note, end: .none, action: option.run)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay(alignment: .top) { RCRule(RCColor.borderStrong) }
    }
}
