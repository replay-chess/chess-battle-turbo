import SwiftUI

/// The button (`05` §10). One primary button on a screen.
///
///     RCButton("Play", icon: .tabPlay, fills: true) { play() }
///     RCButton("Decline", kind: .secondary) { decline() }
public struct RCButton: View {
    public enum Kind: CaseIterable, Sendable {
        case primary
        case secondary
        /// Underlined words without a box.
        case text
        /// Destroys something. Only inside a dialog or sheet that asks first.
        case danger
        /// Opens such a question.
        case dangerOutline
        /// A small button in a bar: 13 pt, narrow.
        case control
    }

    public enum Size: CaseIterable, Sendable {
        /// Drawn 36 high in a 44 target.
        case small
        case medium
        /// The main action at the bottom of a screen.
        case large

        var height: CGFloat {
            switch self {
            case .small: RCSize.buttonSmall
            case .medium: RCSize.button
            case .large: RCSize.buttonLarge
            }
        }
    }

    private let title: String
    private let icon: RCIcon?
    private let trailingIcon: RCIcon?
    private let kind: Kind
    private let size: Size
    private let fills: Bool
    private let isOn: Bool
    private let isLoading: Bool
    private let loadingTitle: String?
    private let action: @MainActor () -> Void

    /// `fills`: as wide as its container. `isOn`: a toggled button, drawn in the accent. `isLoading`: a spinner takes the
    /// icon's place, the width stays and taps are ignored.
    public init(
        _ title: String, icon: RCIcon? = nil, trailingIcon: RCIcon? = nil, kind: Kind = .primary, size: Size = .medium,
        fills: Bool = false, isOn: Bool = false, isLoading: Bool = false, loadingTitle: String? = nil,
        action: @escaping @MainActor () -> Void
    ) {
        self.title = title
        self.icon = icon
        self.trailingIcon = trailingIcon
        self.kind = kind
        self.size = size
        self.fills = fills
        self.isOn = isOn
        self.isLoading = isLoading
        self.loadingTitle = loadingTitle
        self.action = action
    }

    public var body: some View {
        Button {
            if !isLoading { action() }
        } label: {
            ZStack {
                // Holds the width while loading.
                label(title, isBusy: false).opacity(isLoading ? 0 : 1).accessibilityHidden(isLoading)
                if isLoading { busy }
            }
            .padding(.horizontal, padding)
            .padding(.vertical, RCSpacing.s4)
            .frame(minWidth: kind == .text ? nil : RCSize.touchTarget, maxWidth: fills ? .infinity : nil, minHeight: size.height)
        }
        .buttonStyle(RCControlStyle(colors: isOn ? .on : colors))
        .accessibilityLabel(isLoading ? loadingTitle ?? title : title)
        .accessibilityValue(isLoading ? "Loading" : "")
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    /// The spinner stands where the icon was. A button that hugs a title without an icon has no room for both.
    @ViewBuilder private var busy: some View {
        if icon != nil || fills || loadingTitle != nil {
            label(loadingTitle ?? title, isBusy: true)
        } else {
            RCSpinner()
        }
    }

    private func label(_ title: String, isBusy: Bool) -> some View {
        HStack(spacing: kind == .text ? RCSpacing.s6 : RCSpacing.iconLabelGap) {
            if isBusy {
                RCSpinner().frame(width: RCSize.iconControl, height: RCSize.iconControl)
            } else if let icon {
                icon.scaled(size: RCSize.iconControl)
            }
            Text(verbatim: title)
                .rcTextStyle(style)
                .multilineTextAlignment(.center)
                // A long title takes a second line; it is never cut.
                .fixedSize(horizontal: false, vertical: true)
                .background(alignment: Alignment(horizontal: .center, vertical: .lastTextBaseline)) {
                    if kind == .text {
                        Rectangle().fill(.foreground.opacity(Self.underlineOpacity)).frame(height: RCStroke.hairline)
                            .alignmentGuide(.lastTextBaseline) { $0[.top] - Self.underlineOffset }
                    }
                }
            if let trailingIcon { trailingIcon.scaled(size: RCSize.iconControl) }
        }
    }

    private nonisolated static let underlineOffset: CGFloat = 3
    private static let underlineOpacity = 0.25

    private var style: RCTextStyle {
        switch kind {
        case .primary, .danger: RCType.button
        case .secondary, .text, .dangerOutline: RCType.buttonSecondary
        case .control: RCType.ui
        }
    }

    private var padding: CGFloat {
        // A button that fills its place is wide enough by itself; in a row of three the title needs the room.
        if fills { return RCSpacing.s6 }
        return switch kind {
        case .primary, .danger: RCSpacing.buttonPaddingPrimary
        case .secondary, .dangerOutline: RCSpacing.buttonPaddingSecondary
        case .control: RCSpacing.buttonPaddingControl
        case .text: RCSpacing.s4
        }
    }

    private var colors: RCControlColors {
        switch kind {
        case .primary: RCControlColors.on
        case .secondary, .control: RCControlColors.outline
        case .text: RCControlColors(text: RCColor.text, fill: .clear, pressed: RCColor.fill, border: nil, hovers: false)
        case .danger:
            RCControlColors(
                text: RCColor.onDanger, fill: RCColor.danger, pressed: RCColor.dangerPressed, border: nil,
                disabledText: RCColor.onDanger.opacity(RCOpacity.disabledDangerText),
                disabledFill: RCColor.danger.opacity(RCOpacity.disabled), hovers: false)
        case .dangerOutline:
            RCControlColors(text: RCColor.bad, fill: RCColor.surface, pressed: RCColor.fill, border: RCColor.badBorder)
        }
    }
}

/// A button that is only an icon. `label` names the action, never the picture.
public struct RCIconButton: View {
    public enum Kind: CaseIterable, Sendable { case outline, ghost, solid }
    public enum Size: CaseIterable, Sendable {
        /// 36 drawn, 44 for the finger.
        case small
        case medium
        case large
        var side: CGFloat {
            switch self {
            case .small: RCSize.iconButtonGhost
            case .medium: RCSize.iconButton
            case .large: RCSize.iconButtonLarge
            }
        }
    }

    private let icon: RCIcon
    private let label: String
    private let kind: Kind
    private let size: Size
    private let isOn: Bool
    private let isLoading: Bool
    private let action: @MainActor () -> Void

    /// `isOn`: toggled, or its menu is open.
    public init(
        _ icon: RCIcon, label: String, kind: Kind = .outline, size: Size = .medium, isOn: Bool = false, isLoading: Bool = false,
        action: @escaping @MainActor () -> Void
    ) {
        self.icon = icon
        self.label = label
        self.kind = kind
        self.size = size
        self.isOn = isOn
        self.isLoading = isLoading
        self.action = action
    }

    public var body: some View {
        Button {
            if !isLoading { action() }
        } label: {
            Group {
                if isLoading { RCSpinner() } else { icon.view(size: size == .large ? RCSize.iconTab : RCSize.iconControl) }
            }
            .frame(width: size.side, height: size.side)
        }
        .buttonStyle(RCControlStyle(colors: isOn ? .on : colors))
        .accessibilityLabel(label)
        .accessibilityValue(isLoading ? "Loading" : "")
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    private var colors: RCControlColors {
        switch kind {
        case .outline: .outline
        case .ghost: .ghost
        case .solid: .on
        }
    }

    /// How far the place for the finger reaches past the picture of a button without a frame, on each side. Taken from the
    /// padding beside it, the picture itself stands on the margin.
    public static let reach = (RCSize.touchTarget - RCSize.iconControl) / 2
}
