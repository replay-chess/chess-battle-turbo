import SwiftUI

/// A slider with steps (`05` §10): track 4, thumb 20, a tick of the phone for each step.
public struct RCSlider: View {
    @Binding private var value: Double
    private let range: ClosedRange<Double>
    private let step: Double
    private let ticks: [String]
    private let label: String
    private let spoken: (Double) -> String

    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.rcHaptic) private var haptic
    @State private var isDragging = false

    /// `ticks`: words below the track, spread evenly. `spoken`: the value for VoiceOver.
    public init(
        _ label: String, value: Binding<Double>, in range: ClosedRange<Double>, step: Double = 1, ticks: [String] = [],
        spoken: @escaping (Double) -> String = { "\(Int($0.rounded()))" }
    ) {
        self.label = label
        _value = value
        self.range = range
        self.step = step
        self.ticks = ticks
        self.spoken = spoken
    }

    public var body: some View {
        VStack(spacing: 0) {
            GeometryReader { proxy in
                let travel = proxy.size.width - RCSize.sliderThumb
                let x = travel * share
                ZStack(alignment: .leading) {
                    RCColor.borderStrong.frame(height: RCSize.sliderTrack)
                    RCColor.accent.frame(width: x + RCSize.sliderThumb / 2, height: RCSize.sliderTrack)
                    Rectangle().fill(RCColor.accent)
                        .frame(width: RCSize.sliderThumb, height: RCSize.sliderThumb)
                        .overlay { Rectangle().strokeBorder(RCColor.bg, lineWidth: RCStroke.rule) }
                        .scaleEffect(isDragging ? 1.15 : 1)
                        .offset(x: x)
                }
                .frame(maxHeight: .infinity)
                .rcSideTouch(
                    onTouch: { x in
                        isDragging = true
                        set((x - RCSize.sliderThumb / 2) / max(travel, 1))
                    }, onEnd: { isDragging = false })
            }
            .frame(height: RCSize.touchTarget)
            if !ticks.isEmpty {
                SliderTicks {
                    ForEach(Array(ticks.enumerated()), id: \.offset) { _, tick in
                        Text(verbatim: tick).rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft)
                    }
                }
                .accessibilityHidden(true)
            }
        }
        // As one picture, or the track would show through the thumb.
        .compositingGroup()
        .opacity(isEnabled ? 1 : RCOpacity.disabledSwitch)
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityValue(spoken(value))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: move(to: value + step)
            case .decrement: move(to: value - step)
            @unknown default: break
            }
        }
    }

    private var share: CGFloat {
        let width = range.upperBound - range.lowerBound
        return width > 0 ? CGFloat((min(max(value, range.lowerBound), range.upperBound) - range.lowerBound) / width) : 0
    }

    private func set(_ share: CGFloat) {
        move(to: range.lowerBound + Double(min(max(share, 0), 1)) * (range.upperBound - range.lowerBound))
    }

    private func move(to wanted: Double) {
        let steps = ((wanted - range.lowerBound) / step).rounded()
        let next = min(max(range.lowerBound + steps * step, range.lowerBound), range.upperBound)
        guard next != value else { return }
        value = next
        haptic(.valueStep)
    }
}

/// Each word under the place where the thumb stands for it, the first and the last one within the edges.
private struct SliderTicks: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        return CGSize(width: proposal.width ?? sizes.map(\.width).reduce(0, +), height: sizes.map(\.height).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let travel = bounds.width - RCSize.sliderThumb
        for (i, view) in subviews.enumerated() {
            let width = view.sizeThatFits(.unspecified).width
            let middle = RCSize.sliderThumb / 2 + travel * CGFloat(i) / CGFloat(max(1, subviews.count - 1))
            view.place(at: CGPoint(x: bounds.minX + min(max(middle - width / 2, 0), bounds.width - width), y: bounds.minY), proposal: .unspecified)
        }
    }
}

/// A number with a minus and a plus, 44 high.
public struct RCStepper: View {
    @Binding private var value: Int
    private let range: ClosedRange<Int>
    private let step: Int
    private let label: String
    private let text: (Int) -> String
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.isEnabled) private var isEnabled

    public init(
        _ label: String, value: Binding<Int>, in range: ClosedRange<Int>, step: Int = 1, text: @escaping (Int) -> String = { "\($0)" }
    ) {
        self.label = label
        _value = value
        self.range = range
        self.step = step
        self.text = text
    }

    public var body: some View {
        HStack(spacing: 0) {
            end("minus", by: -step)
            RCRule(RCColor.borderStrong, axis: .vertical)
            Text(verbatim: text(value)).rcTextStyle(RCType.move).monospacedDigit()
                .foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                .lineLimit(1).padding(.horizontal, RCSpacing.s12).frame(minWidth: Self.minWidth)
            RCRule(RCColor.borderStrong, axis: .vertical)
            end("plus", by: step)
        }
        .frame(height: RCSize.touchTarget)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        .fixedSize()
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityValue(text(value))
        .accessibilityAdjustableAction { $0 == .increment ? add(step) : add(-step) }
    }

    private static let minWidth: CGFloat = 64

    /// The signs are drawn: the icon set has no plus or minus.
    private func end(_ sign: String, by amount: Int) -> some View {
        let canMove = range.contains(value + amount)
        return Button {
            add(amount)
        } label: {
            ZStack {
                Rectangle().frame(width: 12, height: RCStroke.radioRing)
                if sign == "plus" { Rectangle().frame(width: RCStroke.radioRing, height: 12) }
            }
            .foregroundStyle(canMove && isEnabled ? RCColor.text : RCColor.textDisabled)
            .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
        }
        .buttonStyle(RCRowStyle())
        .buttonRepeatBehavior(.enabled)
        .disabled(!canMove)
    }

    private func add(_ amount: Int) {
        guard range.contains(value + amount) else { return }
        value += amount
        haptic(.valueStep)
    }
}
