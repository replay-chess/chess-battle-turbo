import SwiftUI

/// The square switch (`05` §10 "Switch"), 44 by 26 with an 18 thumb. `Toggle("Sounds", isOn: $on).toggleStyle(.rcSwitch)`
/// gives a row: the label left, the switch right, all of it a target.
public struct RCSwitchStyle: ToggleStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack(spacing: RCSpacing.s12) {
                configuration.label.frame(maxWidth: .infinity, alignment: .leading)
                RCSwitchBox(isOn: configuration.isOn)
            }
            .frame(minHeight: RCSize.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }
}

private struct RCSwitchBox: View {
    let isOn: Bool
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .leading) {
            Rectangle().fill(isOn ? RCColor.accent : RCColor.surface)
            Rectangle().strokeBorder(isOn ? RCColor.accent : RCColor.switchOffBorder, lineWidth: RCStroke.hairline)
            Rectangle().fill(isOn ? RCColor.onAccent : RCColor.borderInput)
                .frame(width: RCSize.switchThumb, height: RCSize.switchThumb)
                // The track is 26 high and the thumb 18: 4 around it, and the token's 3 or 21 counts from inside the border.
                .offset(x: (isOn ? RCSize.switchThumbOn : RCSize.switchThumbOff) + RCStroke.hairline)
        }
        .frame(width: RCSize.switchWidth, height: RCSize.switchHeight)
        .opacity(isEnabled ? 1 : RCOpacity.disabledSwitch)
        .animation(RCMotion.switchThumb.animation(reduceMotion: reduceMotion), value: isOn)
    }
}

extension ToggleStyle where Self == RCSwitchStyle {
    public static var rcSwitch: RCSwitchStyle { RCSwitchStyle() }
}

/// A setting that is on or off: title 15, note 13, the switch at the right.
public struct RCSwitchRow: View {
    private let title: String
    private let note: String?
    private let icon: RCIcon?
    @Binding private var isOn: Bool
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.rcHaptic) private var haptic

    public init(_ title: String, note: String? = nil, icon: RCIcon? = nil, isOn: Binding<Bool>) {
        self.title = title
        self.note = note
        self.icon = icon
        _isOn = isOn
    }

    public var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: RCSpacing.s12) {
                if let icon { RCRowIcon(icon) }
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                }
                .multilineTextAlignment(.leading)
            }
            .padding(.vertical, RCSpacing.s8)
        }
        .toggleStyle(.rcSwitch)
        .padding(.horizontal, RCSpacing.screenMargin)
        .frame(minHeight: RCSize.rowSwitch)
        .onChange(of: isOn) { haptic(.valueStep) }
    }
}

/// An 18 pt box in a 44 pt row.
public struct RCCheckbox: View {
    /// `.some`: a part of the items below is on.
    public enum State: Sendable { case off, some, on }

    private let title: String
    private let note: String?
    private let state: State
    private let action: @MainActor () -> Void
    @Environment(\.isEnabled) private var isEnabled

    public init(_ title: String, note: String? = nil, state: State, action: @escaping @MainActor () -> Void) {
        self.title = title
        self.note = note
        self.state = state
        self.action = action
    }

    public init(_ title: String, note: String? = nil, isOn: Binding<Bool>) {
        self.init(title, note: note, state: isOn.wrappedValue ? .on : .off) { isOn.wrappedValue.toggle() }
    }

    public var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                box.alignmentGuide(.firstTextBaseline) { $0[.bottom] - Self.belowBaseline }
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, RCSpacing.s8)
            .frame(minHeight: RCSize.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(state == .on ? [.isToggle, .isSelected] : .isToggle)
        .accessibilityValue(state == .some ? "Partly selected" : "")
    }

    /// The box is centred on the capitals of the first line.
    private nonisolated static let belowBaseline: CGFloat = 3.7

    private var box: some View {
        ZStack {
            Rectangle().fill(state == .off ? RCColor.surface : RCColor.accent)
            Rectangle().strokeBorder(state == .off ? RCColor.borderInput : RCColor.accent, lineWidth: RCStroke.hairline)
            switch state {
            case .on: RCIcon.selected.view(size: 14, weight: .bold).foregroundStyle(RCColor.onAccent)
            case .some: RCColor.onAccent.frame(width: 10, height: RCStroke.rule)
            case .off: EmptyView()
            }
        }
        .frame(width: RCSize.checkbox, height: RCSize.checkbox)
        .opacity(isEnabled ? 1 : RCOpacity.disabledSwitch)
    }
}

/// One of several answers with room for a note (`05` §10 "RadioCard").
public struct RCRadioRow<Trailing: View>: View {
    private let title: String
    private let note: String?
    private let isOn: Bool
    private let action: @MainActor () -> Void
    private let trailing: Trailing
    @Environment(\.isEnabled) private var isEnabled

    public init(
        _ title: String, note: String? = nil, isOn: Bool, action: @escaping @MainActor () -> Void,
        @ViewBuilder trailing: () -> Trailing = { EmptyView() }
    ) {
        self.title = title
        self.note = note
        self.isOn = isOn
        self.action = action
        self.trailing = trailing()
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s12) {
                ZStack {
                    Circle().strokeBorder(isOn ? RCColor.accent : RCColor.borderInput, lineWidth: RCStroke.radioRing)
                    if isOn { Circle().fill(RCColor.accent).frame(width: RCSize.radioDot, height: RCSize.radioDot) }
                }
                .frame(width: RCSize.checkbox, height: RCSize.checkbox)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                trailing
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .padding(.vertical, RCSpacing.sheetGap)
            .frame(minHeight: RCSize.rowSwitch)
        }
        .buttonStyle(RCRowStyle(ground: RCColor.surface))
        .modifier(RCSelectedBorder(isOn: isOn))
        .opacity(isEnabled ? 1 : RCOpacity.disabledSwitch)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// A choice shown by its look: a board theme, a piece style. At least 112 wide, the picture twice as wide as high.
public struct RCSwatch<Preview: View>: View {
    private let title: String
    private let isOn: Bool
    private let action: @MainActor () -> Void
    private let preview: Preview

    public init(_ title: String, isOn: Bool, action: @escaping @MainActor () -> Void, @ViewBuilder preview: () -> Preview) {
        self.title = title
        self.isOn = isOn
        self.action = action
        self.preview = preview()
    }

    public static var minWidth: CGFloat { 112 }

    public var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Color.clear.aspectRatio(2, contentMode: .fit).overlay { preview }.clipped()
                HStack(spacing: RCSpacing.s8) {
                    Text(verbatim: title).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, RCSpacing.s4)
                    Spacer(minLength: 0)
                    if isOn { RCIcon.selected.view(size: RCSize.iconControl).foregroundStyle(RCColor.accent) }
                }
                .padding(.horizontal, RCSpacing.sheetGap)
                .frame(minHeight: RCSize.touchTarget)
                // Two pictures stand beside each other also with very large text.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            }
        }
        .buttonStyle(RCRowStyle(ground: RCColor.surface))
        .modifier(RCSelectedBorder(isOn: isOn))
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// Hairline, or the accent 2 wide when chosen.
struct RCSelectedBorder: ViewModifier {
    let isOn: Bool
    func body(content: Content) -> some View {
        content.overlay {
            Rectangle().strokeBorder(
                isOn ? RCColor.accent : RCColor.borderStrong, lineWidth: isOn ? RCStroke.hairline + RCStroke.selectedInset : RCStroke.hairline)
        }
    }
}
