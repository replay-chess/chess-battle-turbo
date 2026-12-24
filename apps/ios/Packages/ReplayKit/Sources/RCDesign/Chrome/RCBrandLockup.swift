import SwiftUI

/// The logo and the name, as in the top bar (`05` §10). For the bars, and for screens that draw their own head: sign-in,
/// sign-up, onboarding.
///
/// The small mark stands in a slot of 28 because the web's picture has that size with wide empty edges: mark and name
/// have the same size and the same place as on the web. It stands on the baseline of the name, as high as its capitals.
public struct RCBrandLockup: View {
    public init() {}

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
            RCBrand.small.view(size: RCSize.brandBar).frame(width: RCSize.brandBarSlot, height: RCSize.brandBarSlot)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + RCSize.brandBar / 2 }
            Text(verbatim: "ReplayChess").rcTextStyle(RCType.wordmark).lineLimit(1).fixedSize()
        }
        .foregroundStyle(RCColor.text)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("ReplayChess")
    }
}
