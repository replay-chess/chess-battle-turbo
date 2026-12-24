import RCDesign
import SwiftUI

/// "Continue with Google", "Continue with Apple": the same size and weight, as the App Store asks (docs/native/analysis/02
/// §3.5). The words are those of Apple's and Google's own rules for such buttons.
struct ProviderButton: View {
    let provider: AuthProvider
    let isLoading: Bool
    let action: @MainActor () -> Void

    var body: some View {
        Button {
            if !isLoading { action() }
        } label: {
            HStack(spacing: RCSpacing.iconLabelGap) {
                Group {
                    if isLoading { RCSpinner() } else { ProviderMark(provider: provider) }
                }
                .frame(width: RCSize.iconControl, height: RCSize.iconControl)
                Text(verbatim: "Continue with \(provider.name)").rcTextStyle(RCType.buttonAuth).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, RCSpacing.s4)
            .frame(maxWidth: .infinity, minHeight: RCSize.buttonLarge)
        }
        .buttonStyle(ProviderStyle())
        .accessibilityValue(isLoading ? "Loading" : "")
        .accessibilityIdentifier("auth-\(provider.rawValue)")
    }
}

/// The design's outline button (`05` §10), around a mark that is not one of our icons.
private struct ProviderStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Box(configuration: configuration) }

    private struct Box: View {
        let configuration: Configuration
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            configuration.label
                .foregroundStyle(isEnabled ? RCColor.text : RCColor.textDisabled)
                .opacity(isEnabled ? 1 : 0.6)
                .background(configuration.isPressed ? RCColor.fill : RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                .contentShape(.rect)
        }
    }
}

/// The companies' own marks, drawn as they give them out.
struct ProviderMark: View {
    let provider: AuthProvider

    var body: some View {
        switch provider {
        case .apple: Image(systemName: "apple.logo").resizable().scaledToFit().accessibilityHidden(true)
        case .google:
            ZStack {
                ForEach(GoogleMark.Part.allCases, id: \.self) { GoogleMark(part: $0).fill($0.color) }
            }
            .accessibilityHidden(true)
        }
    }
}

/// Google's G in its four colours, on a field of 24. The colours belong to the mark, not to our design.
private struct GoogleMark: Shape {
    enum Part: CaseIterable {
        case blue, green, yellow, red

        var color: Color {
            switch self {
            case .blue: Color(red: 0x42 / 255, green: 0x85 / 255, blue: 0xF4 / 255)
            case .green: Color(red: 0x34 / 255, green: 0xA8 / 255, blue: 0x53 / 255)
            case .yellow: Color(red: 0xFB / 255, green: 0xBC / 255, blue: 0x05 / 255)
            case .red: Color(red: 0xEA / 255, green: 0x43 / 255, blue: 0x35 / 255)
            }
        }
    }

    let part: Part

    func path(in rect: CGRect) -> Path {
        var path = Path()
        func move(_ x: CGFloat, _ y: CGFloat) { path.move(to: CGPoint(x: x, y: y)) }
        func line(_ x: CGFloat, _ y: CGFloat) { path.addLine(to: CGPoint(x: x, y: y)) }
        func curve(_ a: CGFloat, _ b: CGFloat, _ c: CGFloat, _ d: CGFloat, _ x: CGFloat, _ y: CGFloat) {
            path.addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: a, y: b), control2: CGPoint(x: c, y: d))
        }
        switch part {
        case .blue:
            move(22.56, 12.25)
            curve(22.56, 11.47, 22.49, 10.72, 22.36, 10)
            line(12, 10)
            line(12, 14.26)
            line(17.92, 14.26)
            curve(17.66, 15.63, 16.88, 16.79, 15.71, 17.57)
            line(15.71, 20.34)
            line(19.28, 20.34)
            curve(21.36, 18.42, 22.56, 15.6, 22.56, 12.25)
        case .green:
            move(12, 23)
            curve(14.97, 23, 17.46, 22.02, 19.28, 20.34)
            line(15.71, 17.57)
            curve(14.73, 18.23, 13.48, 18.63, 12, 18.63)
            curve(9.14, 18.63, 6.71, 16.7, 5.84, 14.1)
            line(2.18, 14.1)
            line(2.18, 16.94)
            curve(3.99, 20.53, 7.7, 23, 12, 23)
        case .yellow:
            move(5.84, 14.09)
            curve(5.62, 13.43, 5.49, 12.73, 5.49, 12)
            curve(5.49, 11.27, 5.62, 10.57, 5.84, 9.91)
            line(5.84, 7.07)
            line(2.18, 7.07)
            curve(1.43, 8.55, 1, 10.22, 1, 12)
            curve(1, 13.78, 1.43, 15.45, 2.18, 16.93)
            line(5.03, 14.71)
        case .red:
            move(12, 5.38)
            curve(13.62, 5.38, 15.06, 5.94, 16.21, 7.02)
            line(19.36, 3.87)
            curve(17.45, 2.09, 14.97, 1, 12, 1)
            curve(7.7, 1, 3.99, 3.47, 2.18, 7.07)
            line(5.84, 9.91)
            curve(6.71, 7.31, 9.14, 5.38, 12, 5.38)
        }
        path.closeSubpath()
        let scale = min(rect.width, rect.height) / 24
        return path.applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: scale, y: scale))
    }
}
