import RCDesign
import SwiftUI

struct PickedPhoto: Identifiable {
    let id = UUID()
    let image: CGImage
}

/// The part that others will see: drag and pinch, or the slider and the VoiceOver actions.
struct PhotoCropper: View {
    let photo: PickedPhoto
    let use: @MainActor (Data) -> Void
    let cancel: @MainActor () -> Void

    @State private var crop: SquareCrop?
    @State private var start: SquareCrop?
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        GeometryReader { screen in
            let box = min(screen.size.width - 2 * RCSpacing.screenMargin, screen.size.height * 0.55, 420)
            ScrollView {
                VStack(spacing: RCSpacing.s16) {
                    VStack(spacing: RCSpacing.s4) {
                        Text(verbatim: "Your Photo").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                        Text(verbatim: "Drag and pinch to choose what others see.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                    }
                    if let crop { picture(crop) }
                    RCSlider("Zoom", value: Binding { crop?.zoom ?? 1 } set: { crop?.setZoom($0) }, in: 1...SquareCrop.maxZoom, step: 0.1) {
                        "\(Int(($0 * 100).rounded())) percent"
                    }
                    let layout = textSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
                    layout {
                        RCButton("Cancel", kind: .secondary, size: .large, fills: true, action: cancel)
                        RCButton("Use Photo", size: .large, fills: true) {
                            if let crop, let data = AvatarImage.jpeg(photo.image, crop.rect) { use(data) } else { cancel() }
                        }
                    }
                }
                .frame(maxWidth: 480)
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: .infinity, minHeight: screen.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onAppear { crop = SquareCrop(size: CGSize(width: photo.image.width, height: photo.image.height), box: box) }
        }
        .background(RCColor.bg)
    }

    private func picture(_ crop: SquareCrop) -> some View {
        Image(decorative: photo.image, scale: 1).resizable()
            .frame(width: crop.shown.width, height: crop.shown.height)
            .offset(crop.offset)
            .frame(width: crop.box, height: crop.box)
            .clipped()
            // Shown as a circle everywhere; what is outside of it is dimmed.
            .overlay {
                Rectangle().fill(RCColor.bg.opacity(0.65)).reverseMask { Circle() }.allowsHitTesting(false)
                Circle().strokeBorder(RCColor.text, lineWidth: RCStroke.hairline)
            }
            .contentShape(.rect)
            .gesture(drag.simultaneously(with: pinch))
            .accessibilityElement()
            .accessibilityLabel("Photo")
            .accessibilityAddTraits(.isImage)
            .accessibilityAction(named: "Move Left") { nudge(-1, 0) }
            .accessibilityAction(named: "Move Right") { nudge(1, 0) }
            .accessibilityAction(named: "Move Up") { nudge(0, -1) }
            .accessibilityAction(named: "Move Down") { nudge(0, 1) }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { value in
                let from = start ?? crop
                if start == nil { start = crop }
                guard let from else { return }
                crop?.move(to: CGSize(width: from.offset.width + value.translation.width, height: from.offset.height + value.translation.height))
            }
            .onEnded { _ in start = nil }
    }

    private var pinch: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                let from = start ?? crop
                if start == nil { start = crop }
                if let from { crop?.setZoom(from.zoom * value.magnification) }
            }
            .onEnded { _ in start = nil }
    }

    private func nudge(_ x: CGFloat, _ y: CGFloat) {
        guard let crop else { return }
        let step = crop.box / 8
        self.crop?.move(to: CGSize(width: crop.offset.width + x * step, height: crop.offset.height + y * step))
    }
}

extension View {
    /// Everything but `shape`.
    fileprivate func reverseMask(@ViewBuilder _ shape: () -> some View) -> some View {
        mask { ZStack { Rectangle(); shape().blendMode(.destinationOut) }.compositingGroup() }
    }
}
