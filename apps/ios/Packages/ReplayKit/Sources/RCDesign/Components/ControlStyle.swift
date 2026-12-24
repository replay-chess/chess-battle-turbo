import SwiftUI

/// The colours of a square control in its states. Press, selection and disabled look the same everywhere (`05` §10).
struct RCControlColors {
    var text: Color
    var fill: Color
    var pressed: Color
    var border: Color?
    var disabledText: Color = RCColor.textDisabled
    var disabledFill: Color?
    /// Neutral controls answer to the pointer of an iPad.
    var hovers = true

    /// Selected, open or toggled on: the accent.
    static let on = RCControlColors(
        text: RCColor.onAccent, fill: RCColor.accent, pressed: RCColor.accentPressed, border: RCColor.accent,
        disabledText: RCColor.onAccent, disabledFill: RCColor.accentDisabled, hovers: false)
    /// Chips, secondary buttons, outline icon buttons.
    static let outline = RCControlColors(
        text: RCColor.text, fill: RCColor.surface, pressed: RCColor.fill, border: RCColor.borderStrong)
    static let ghost = RCControlColors(text: RCColor.textSoft, fill: .clear, pressed: RCColor.fill, border: nil)
}

/// Draws a label on a square ground. The label gives the size of the box; the target is never smaller than 44.
struct RCControlStyle: ButtonStyle {
    let colors: RCControlColors
    /// Swallows taps without the look of a disabled control.
    var isBusy = false

    func makeBody(configuration: Configuration) -> some View {
        RCControlBody(colors: colors, configuration: configuration)
    }
}

private struct RCControlBody: View {
    let colors: RCControlColors
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var isHovered = false

    var body: some View {
        configuration.label
            .foregroundStyle(isEnabled ? colors.text : colors.disabledText)
            .background {
                (isEnabled ? (configuration.isPressed ? colors.pressed : colors.fill) : colors.disabledFill ?? colors.fill)
                    .overlay { if isHovered, colors.hovers, isEnabled { RCColor.hover } }
            }
            .overlay {
                if let border = colors.border, isEnabled || colors.disabledFill == nil {
                    Rectangle().strokeBorder(border, lineWidth: RCStroke.hairline)
                }
            }
            .animation(RCMotion.press.animation(reduceMotion: reduceMotion), value: configuration.isPressed)
            .onHover { isHovered = $0 }
            // The drawn box may be 36 high; the finger gets 44.
            .frame(minWidth: RCSize.touchTarget, minHeight: RCSize.touchTarget)
            .contentShape(.rect)
    }
}

/// Rows and cards: the ground turns `fill` under the finger.
struct RCRowStyle: ButtonStyle {
    var ground: Color = .clear

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? RCColor.fill : ground, ignoresSafeAreaEdges: [])
            .contentShape(.rect)
    }
}

/// A 1 pt line. Not a `Divider`, whose colour and width belong to the system.
public struct RCRule: View {
    private let color: Color
    private let axis: Axis
    public init(_ color: Color = RCColor.border, axis: Axis = .horizontal) {
        self.color = color
        self.axis = axis
    }
    public var body: some View {
        color.frame(width: axis == .vertical ? RCStroke.hairline : nil, height: axis == .horizontal ? RCStroke.hairline : nil)
            .accessibilityHidden(true)
    }
}

extension View {
    /// Moves with a token of the design whenever `value` changes, or as the token says with less motion.
    public func rcAnimation(_ token: RCMotionToken, value: some Equatable) -> some View { modifier(RCTokenAnimation(token: token, value: value)) }
}

private struct RCTokenAnimation<Value: Equatable>: ViewModifier {
    let token: RCMotionToken
    let value: Value
    @Environment(\.rcReduceMotion) private var reduceMotion

    func body(content: Content) -> some View { content.animation(token.animation(reduceMotion: reduceMotion), value: value) }
}
