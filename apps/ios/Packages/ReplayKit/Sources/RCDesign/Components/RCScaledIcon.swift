import SwiftUI

extension RCIcon {
    /// An icon beside text that grows with the person's text size, to twice its size at most. In bars that never grow, use
    /// `view(size:)`.
    public func scaled(size: CGFloat = RCSize.iconControl, weight: RCIconWeight? = nil) -> some View {
        RCScaledIcon(icon: self, size: size, weight: weight)
    }
}

private struct RCScaledIcon: View {
    let icon: RCIcon
    let size: CGFloat
    let weight: RCIconWeight?
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        // Not smaller with small text: the lines of an icon would become too thin.
        icon.view(size: (size * min(max(scale, 1), 2)).rounded(), weight: weight)
    }
}
