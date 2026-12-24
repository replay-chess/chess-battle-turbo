import CoreImage
import CoreImage.CIFilterBuiltins
import RCDesign
import SwiftUI

/// A link that can be read and copied: the address in a box and a button beside it, or below it with very large text.
struct LinkField: View {
    let url: URL
    let justCopied: Bool
    let copied: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        layout {
            Text(verbatim: url.shownAddress)
                .rcTextStyle(RCType.moveReview)
                .foregroundStyle(RCColor.text)
                .lineLimit(1)
                .truncationMode(.middle)
                .padding(.horizontal, RCSpacing.s12)
                .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget, alignment: .leading)
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.borderInput, lineWidth: RCStroke.hairline) }
                .accessibilityLabel("Link")
                .accessibilityValue(url.shownAddress)
            RCButton(justCopied ? "Copied" : "Copy Link", icon: justCopied ? .selected : .copyLink, kind: .secondary) {
                Pasteboard.copy(url)
                copied()
            }
            .accessibilityIdentifier("copy-link")
        }
    }
}

extension URL {
    /// Without "https://".
    var shownAddress: String {
        let text = absoluteString
        return text.range(of: "://").map { String(text[$0.upperBound...]) } ?? text
    }
}

@MainActor
enum Pasteboard {
    static func copy(_ url: URL) {
        #if canImport(UIKit)
        UIPasteboard.general.url = url
        #endif
    }
}

/// The link as a picture for another phone's camera.
struct QRCode: View {
    let url: URL
    @State private var image: CGImage?

    var body: some View {
        HStack(spacing: RCSpacing.s12) {
            ZStack {
                if let image {
                    Image(decorative: image, scale: 1).interpolation(.none).resizable()
                } else {
                    RCSkeleton(height: Self.side)
                }
            }
            .frame(width: Self.side, height: Self.side)
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            Text("Scan to join on another phone.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("QR code of the link. Another phone can scan it to join.")
        .task(id: url) { image = await Self.draw(url.absoluteString) }
    }

    private static let side: CGFloat = 112

    /// Always dark on white with a white margin, in the dark appearance too: cameras do not read it the other way round.
    @concurrent
    private static func draw(_ text: String) async -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let code = filter.outputImage else { return nil }
        let place = code.extent.insetBy(dx: -2, dy: -2)
        return CIContext().createCGImage(code.composited(over: CIImage(color: .white).cropped(to: place)), from: place)
    }
}

extension View {
    /// The system's share sheet with a sentence and a link.
    @ViewBuilder
    func shareSheet(isPresented: Binding<Bool>, text: String, url: URL) -> some View {
        #if canImport(UIKit)
        sheet(isPresented: isPresented) {
            ShareSheet(items: [text, url]).presentationDetents([.medium, .large]).ignoresSafeArea()
        }
        #else
        self
        #endif
    }
}

#if canImport(UIKit)
private struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
