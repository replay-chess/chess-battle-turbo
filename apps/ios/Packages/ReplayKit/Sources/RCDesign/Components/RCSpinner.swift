import SwiftUI

/// A ring with a gap that turns, in the colour of the text beside it. With reduced motion it stands still, so there is
/// always a word next to it.
public struct RCSpinner: View {
    private let size: CGFloat
    @Environment(\.rcReduceMotion) private var reduceMotion

    public init(size: CGFloat = RCSize.spinner) { self.size = size }

    public var body: some View {
        // Driven by the clock, not by a repeating animation: that one would jump when its view is laid out again.
        TimelineView(.animation(paused: reduceMotion)) { context in
            let turn = context.date.timeIntervalSinceReferenceDate / RCMotion.spin.duration
            Circle()
                .inset(by: RCStroke.spinner / 2)
                .trim(from: 0, to: 0.75)
                .stroke(style: StrokeStyle(lineWidth: RCStroke.spinner))
                .rotationEffect(.degrees(reduceMotion ? 45 : turn.truncatingRemainder(dividingBy: 1) * 360))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
