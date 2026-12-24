import SwiftUI

/// A grey shape where content will be. All shapes of a screen shine together, and VoiceOver hears "Loading…" once when they
/// are inside `RCSkeletonGroup`.
public struct RCSkeleton: View {
    private let width: CGFloat?
    private let height: CGFloat
    private let isCircle: Bool
    @Environment(\.rcReduceMotion) private var reduceMotion

    /// `width` nil: as wide as its container.
    public init(width: CGFloat? = nil, height: CGFloat, isCircle: Bool = false) {
        self.width = width
        self.height = height
        self.isCircle = isCircle
    }

    public var body: some View {
        RCColor.fill
            .overlay {
                if !reduceMotion {
                    TimelineView(.animation) { context in
                        let part = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: RCMotion.shimmer.duration)
                            / RCMotion.shimmer.duration
                        // Ease in and out, from one side to the other.
                        let eased = part * part * (3 - 2 * part)
                        GeometryReader { proxy in
                            LinearGradient(colors: [.clear, RCColor.skeletonShine, .clear], startPoint: .leading, endPoint: .trailing)
                                .offset(x: proxy.size.width * (2 * eased - 1))
                        }
                    }
                }
            }
            .frame(width: width, height: height)
            .frame(maxWidth: width == nil ? .infinity : nil)
            .clipShape(isCircle ? AnyShape(Circle()) : AnyShape(Rectangle()))
            .accessibilityHidden(true)
    }
}

/// The placeholder of a list row, 56 high with a 44 picture.
public struct RCSkeletonRow: View {
    public init() {}
    public var body: some View {
        HStack(spacing: RCSpacing.s12) {
            RCSkeleton(width: RCSize.touchTarget, height: RCSize.touchTarget)
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                RCSkeleton(width: 160, height: 12)
                RCSkeleton(width: 96, height: 10)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: RCSize.rowSwitch)
    }
}

/// Holds the placeholders of a screen and says "Loading…" once.
public struct RCSkeletonGroup<Content: View>: View {
    private let content: Content
    public init(@ViewBuilder content: () -> Content) { self.content = content() }
    public var body: some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loading…")
    }
}
