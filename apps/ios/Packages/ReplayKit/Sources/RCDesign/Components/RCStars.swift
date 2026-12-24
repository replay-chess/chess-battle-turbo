import SwiftUI

/// One to three stars of a lesson. The path is the web's (`05` §13.3), on a grid of 24.
struct RCStarShape: Shape {
    private static let points: [CGPoint] = [
        CGPoint(x: 12, y: 3), CGPoint(x: 14.8, y: 8.7), CGPoint(x: 21, y: 9.6), CGPoint(x: 16.5, y: 14), CGPoint(x: 17.5, y: 20.2),
        CGPoint(x: 12, y: 17.3), CGPoint(x: 6.5, y: 20.2), CGPoint(x: 7.5, y: 14), CGPoint(x: 3, y: 9.6), CGPoint(x: 9.2, y: 8.7),
    ]

    func path(in rect: CGRect) -> Path {
        let unit = min(rect.width, rect.height) / 24
        var path = Path()
        path.addLines(Self.points.map { CGPoint(x: rect.minX + $0.x * unit, y: rect.minY + $0.y * unit) })
        path.closeSubpath()
        return path
    }
}

public struct RCStars: View {
    private let earned: Int
    private let count: Int
    private let size: CGFloat
    private let popsIn: Bool
    @State private var shown = 0
    @Environment(\.rcReduceMotion) private var reduceMotion

    /// `size`: 44 on the lesson's result, 16 in lists. `popsIn`: one after the other, once, when it appears.
    public init(_ earned: Int, of count: Int = 3, size: CGFloat = 16, popsIn: Bool = false) {
        self.earned = earned
        self.count = count
        self.size = size
        self.popsIn = popsIn
    }

    public var body: some View {
        let animates = popsIn && !reduceMotion
        HStack(spacing: size >= RCSize.touchTarget ? RCSpacing.s6 : RCSpacing.s2) {
            ForEach(0..<count, id: \.self) { i in
                let isIn = !animates || i < shown
                RCStarShape().fill(RCColor.textDisabled).opacity(i < earned && isIn ? 0 : RCOpacity.starOff)
                    .overlay {
                        if i < earned {
                            RCStarShape().fill(RCColor.amber500)
                                .scaleEffect(isIn ? 1 : RCMotion.star.fromScale)
                                .opacity(isIn ? 1 : 0)
                        }
                    }
                    .frame(width: size, height: size)
            }
        }
        .task {
            guard animates else { return }
            for i in 0..<earned {
                try? await Task.sleep(for: .seconds(RCMotion.star.stagger))
                withAnimation(RCMotion.star.animation(reduceMotion: false)) { shown = i + 1 }
            }
        }
        .accessibilityElement()
        .accessibilityLabel("\(earned) of \(count) stars")
    }
}
