import RCDesign
import SwiftUI

/// One button of a bar under the board.
public struct RCControl: Identifiable {
    public let title: String
    let icon: RCIcon
    let isOn: Bool
    let isDisabled: Bool
    let isLoading: Bool
    let spoken: String?
    let action: @MainActor () -> Void
    public var id: String { title }

    /// `spoken`: when VoiceOver should hear more than the title: "More: Resign, Flip Board".
    public init(
        _ title: String, icon: RCIcon, isOn: Bool = false, isDisabled: Bool = false, isLoading: Bool = false, spoken: String? = nil,
        action: @escaping @MainActor () -> Void
    ) {
        self.title = title
        self.icon = icon
        self.isOn = isOn
        self.isDisabled = isDisabled
        self.isLoading = isLoading
        self.spoken = spoken
        self.action = action
    }
}

/// The bar at the bottom of a game: 56 high, equal columns, an icon over its name (`05` §9.7). Its ground goes on under the
/// home indicator.
public struct RCControlBar: View {
    private let controls: [RCControl]
    @State private var height = RCSize.controlBar
    public init(_ controls: [RCControl]) { self.controls = controls }

    public var body: some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(controls) { control in
                Button(action: control.action) {
                    VStack(spacing: RCSpacing.s4) {
                        ZStack {
                            if control.isLoading {
                                RCSpinner(size: RCSize.iconControlBar)
                            } else {
                                control.icon.view(size: RCSize.iconControlBar)
                            }
                        }
                        .frame(height: RCSize.iconControlBar)
                        // One line, else two; words are not cut.
                        ViewThatFits(in: .horizontal) {
                            Text(verbatim: control.title).rcTextStyle(RCType.controlLabel, capped: true).lineLimit(1)
                            Text(verbatim: control.title).rcTextStyle(RCType.controlLabel, capped: true).lineLimit(2).minimumScaleFactor(0.8)
                                .multilineTextAlignment(.center)
                        }
                    }
                    .padding(.horizontal, RCSpacing.s4)
                    // The icons stand in one line, also beside a name of two lines.
                    .padding(.vertical, Self.inset)
                    .frame(maxWidth: .infinity, minHeight: RCSize.controlBar, maxHeight: .infinity, alignment: .top)
                }
                .buttonStyle(ControlStyle(isOn: control.isOn))
                .disabled(control.isDisabled || control.isLoading)
                .accessibilityLabel(control.spoken ?? control.title)
                .accessibilityAddTraits(control.isOn ? .isSelected : [])
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule() }
        .rcToastInset(height)
    }

    /// Puts an icon and one line of name in the middle of the bar.
    private static let inset = (RCSize.controlBar - RCSize.iconControlBar - RCSpacing.s4 - RCType.controlLabel.size * RCType.controlLabel.lineHeight) / 2

    private struct ControlStyle: ButtonStyle {
        let isOn: Bool
        @Environment(\.isEnabled) private var isEnabled

        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .foregroundStyle(!isEnabled ? RCColor.textDisabled : isOn ? RCColor.onAccent : RCColor.text)
                .background(isOn ? RCColor.accent : configuration.isPressed ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
                .contentShape(.rect)
                .rcAnimation(RCMotion.press, value: configuration.isPressed)
        }
    }
}

/// The bar of a review: small buttons around the one that goes on, 64 high.
public struct RCReviewBar: View {
    public struct Primary {
        let title: String
        let icon: RCIcon?
        let isDisabled: Bool
        let isLoading: Bool
        let action: @MainActor () -> Void
        public init(
            _ title: String, icon: RCIcon? = nil, isDisabled: Bool = false, isLoading: Bool = false, action: @escaping @MainActor () -> Void
        ) {
            self.title = title
            self.icon = icon
            self.isDisabled = isDisabled
            self.isLoading = isLoading
            self.action = action
        }
    }

    private let leading: [RCControl]
    private let primary: Primary
    private let trailing: [RCControl]
    @State private var height = RCSize.reviewBar

    public init(leading: [RCControl], primary: Primary, trailing: [RCControl]) {
        self.leading = leading
        self.primary = primary
        self.trailing = trailing
    }

    public var body: some View {
        HStack(spacing: RCSpacing.targetGap) {
            ForEach(leading) { small($0) }
            RCButton(primary.title, icon: primary.icon, size: .large, fills: true, isLoading: primary.isLoading, action: primary.action)
                .disabled(primary.isDisabled)
            ForEach(trailing) { small($0) }
        }
        // Between the small buttons there is no room for more.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s8)
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule() }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .rcToastInset(height)
    }

    private func small(_ control: RCControl) -> some View {
        RCIconButton(control.icon, label: control.spoken ?? control.title, isOn: control.isOn, isLoading: control.isLoading, action: control.action)
            .disabled(control.isDisabled)
    }
}

/// "knightowl_88 offers a draw", with Decline and Accept (`05` §9.8).
public struct RCOfferBar: View {
    private let name: String
    private let text: String
    private let end: (date: Date, total: TimeInterval)?
    private let decline: String?
    private let accept: String?
    private let isBusy: Bool
    private let onDecline: @MainActor () -> Void
    private let onAccept: @MainActor () -> Void

    /// `text` follows the name: "offers a draw". `accept` nil: an own offer, with Cancel only.
    public init(
        _ name: String, _ text: String, until end: (date: Date, total: TimeInterval)? = nil, decline: String = "Decline",
        accept: String? = "Accept", isBusy: Bool = false, onDecline: @escaping @MainActor () -> Void,
        onAccept: @escaping @MainActor () -> Void = {}
    ) {
        self.name = name
        self.text = text
        self.end = end
        self.decline = decline
        self.accept = accept
        self.isBusy = isBusy
        self.onDecline = onDecline
        self.onAccept = onAccept
    }

    public var body: some View {
        RCActionLine(spacing: RCSpacing.s8) {
            HStack(spacing: RCSpacing.s8) {
                Text("\(Text(verbatim: name).font(RCType.uiStrong.font)) \(Text(verbatim: text))")
                    .rcTextStyle(RCType.ui)
                    .foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let end { RCCountdown(until: end.date, total: end.total, size: RCSize.ringChip, digits: RCType.rating, gap: RCSpacing.s6) }
            }
        } actions: {
            RCButtonRow {
                if let decline { RCButton(decline, kind: .secondary, fills: true, action: onDecline).disabled(isBusy) }
                if let accept { RCButton(accept, fills: true, isLoading: isBusy, action: onAccept) }
            }
        }
        .underBoard()
        .padding(.leading, RCSpacing.s12)
        .padding(.trailing, RCSpacing.s8)
        .padding(.vertical, RCSpacing.sheetGap)
        .background(RCColor.fill, ignoresSafeAreaEdges: [])
        .overlay(alignment: .top) { RCRule() }
        .accessibilityElement(children: .contain)
    }
}
