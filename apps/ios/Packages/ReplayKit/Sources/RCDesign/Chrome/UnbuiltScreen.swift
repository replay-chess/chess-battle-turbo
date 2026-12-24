import SwiftUI

/// Stands in for a screen that no feature draws yet. It says so, and nothing more. A finished app has none:
/// `grep -rn UnbuiltScreen Sources/RCFeature*` lists what is missing.
public struct UnbuiltScreen: View {
    private let name: String

    public init(_ name: String) { self.name = name }

    public var body: some View {
        VStack(spacing: RCSpacing.s8) {
            Text(verbatim: name).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
            Text(verbatim: "This screen is not built yet.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        }
        .multilineTextAlignment(.center)
        .padding(RCSpacing.screenMargin)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
    }
}
