import SwiftUI

/// Sections of one screen (`05` §10 "Tabs", "SubNav"). Too many of them scroll sideways and the current one comes into view.
public struct RCTabs<Option: Hashable>: View {
    public enum Style: Sendable {
        /// 13 pt words.
        case underline
        /// Mono capitals, 48 high.
        case overline
    }

    private let options: [Option]
    @Binding private var selection: Option
    private let style: Style
    private let title: (Option) -> String
    private let count: (Option) -> Int
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.rcHaptic) private var haptic

    /// `count`: a number beside the word, 0 for none.
    public init(
        _ options: [Option], selection: Binding<Option>, style: Style = .underline, count: @escaping (Option) -> Int = { _ in 0 },
        title: @escaping (Option) -> String
    ) {
        self.options = options
        _selection = selection
        self.style = style
        self.count = count
        self.title = title
    }

    public var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: RCSpacing.s24) {
                    ForEach(options, id: \.self) { option in tab(option).id(option) }
                }
                .padding(.horizontal, RCSpacing.screenMargin)
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onAppear { reader.scrollTo(selection) }
            .onChange(of: selection) {
                withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { reader.scrollTo(selection, anchor: .center) }
            }
        }
        .overlay(alignment: .bottom) { RCRule() }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
    }

    private func tab(_ option: Option) -> some View {
        let isCurrent = option == selection
        return Button {
            guard !isCurrent else { return }
            selection = option
            haptic(.valueStep)
        } label: {
            HStack(spacing: RCSpacing.s6) {
                ZStack {
                    // The wider of the two weights, so that nothing moves when the selection does.
                    Text(verbatim: title(option)).rcTextStyle(currentStyle).hidden()
                    Text(verbatim: title(option)).rcTextStyle(isCurrent ? currentStyle : idleStyle)
                }
                RCCountBadge(count(option), isNeutral: !isCurrent)
            }
            .lineLimit(1)
            .foregroundStyle(isCurrent ? RCColor.text : RCColor.textSoft)
            .frame(minWidth: Self.minWidth, minHeight: style == .underline ? RCSize.subNav : RCSize.buttonLarge)
            .overlay(alignment: .bottom) { if isCurrent { RCColor.accent.frame(height: RCStroke.rule) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }

    private static var minWidth: CGFloat { 32 }
    private var idleStyle: RCTextStyle { style == .underline ? RCType.ui : RCType.overline }
    private var currentStyle: RCTextStyle { style == .underline ? RCType.uiStrong : RCType.overline }
}

/// Two to four choices in one box (`05` §10 "Segmented").
public struct RCSegmented<Option: Hashable>: View {
    private let options: [Option]
    @Binding private var selection: Option
    private let hugs: Bool
    private let isCompact: Bool
    private let title: (Option) -> String
    private let detail: (Option) -> String?
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.dynamicTypeSize) private var textSize

    /// At the accessibility text sizes the segments stand below each other when their words do not fit in one line.
    /// `hugs`: each segment is as wide as its word (at least 76), else all share the width. `isCompact`: 34 high in a card,
    /// with a 44 target. `detail`: mono 11 after the word, "−17%".
    public init(
        _ options: [Option], selection: Binding<Option>, hugs: Bool = false, isCompact: Bool = false,
        detail: @escaping (Option) -> String? = { _ in nil }, title: @escaping (Option) -> String
    ) {
        self.options = options
        _selection = selection
        self.hugs = hugs
        self.isCompact = isCompact
        self.detail = detail
        self.title = title
    }

    public var body: some View {
        Group {
            if textSize.isAccessibilitySize {
                ViewThatFits(in: .horizontal) {
                    // As wide as its words: only for the question whether they fit.
                    row.fixedSize(horizontal: true, vertical: false)
                    VStack(spacing: 0) {
                        ForEach(options, id: \.self) { option in
                            if option != options.first { RCRule(RCColor.borderStrong) }
                            segment(option, isRow: true)
                        }
                    }
                }
            } else {
                row
            }
        }
        .fixedSize(horizontal: hugs && !textSize.isAccessibilitySize, vertical: true)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        .padding(.vertical, (RCSize.touchTarget - height) / 2)
        .accessibilityElement(children: .contain)
    }

    private var row: some View {
        HStack(spacing: 0) {
            ForEach(options, id: \.self) { option in
                if option != options.first { RCRule(RCColor.borderStrong, axis: .vertical) }
                segment(option)
            }
        }
        .frame(minHeight: height)
    }

    private var height: CGFloat { isCompact ? Self.compactHeight : RCSize.touchTarget }
    private static var compactHeight: CGFloat { 34 }
    private static var minWidth: CGFloat { 76 }

    private func segment(_ option: Option, isRow: Bool = false) -> some View {
        let isOn = option == selection
        return Button {
            guard !isOn else { return }
            selection = option
            haptic(.valueStep)
        } label: {
            HStack(spacing: RCSpacing.s6) {
                Text(verbatim: title(option)).rcTextStyle(isCompact ? RCType.caption : RCType.ui)
                if let detail = detail(option) {
                    Text(verbatim: detail).rcTextStyle(RCType.axis).opacity(isOn ? 0.85 : 1)
                        .foregroundStyle(isOn ? RCColor.onAccent : RCColor.textSoft)
                }
            }
            .lineLimit(isRow ? nil : 1)
            .minimumScaleFactor(0.8)
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, isRow ? RCSpacing.s6 : 0)
            .frame(
                minWidth: hugs ? Self.minWidth : nil, maxWidth: hugs && !isRow ? nil : .infinity, minHeight: isRow ? RCSize.touchTarget : height,
                maxHeight: isRow ? nil : .infinity, alignment: isRow ? .leading : .center)
            .foregroundStyle(isOn ? RCColor.onAccent : RCColor.text)
            .contentShape(Rectangle().inset(by: -(RCSize.touchTarget - height) / 2))
        }
        .buttonStyle(SegmentStyle(isOn: isOn))
        .animation(RCMotion.press.animation(reduceMotion: reduceMotion), value: isOn)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

private struct SegmentStyle: ButtonStyle {
    let isOn: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(isOn ? RCColor.accent : configuration.isPressed ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
            .opacity(isEnabled ? 1 : RCOpacity.disabledSwitch)
    }
}
