import RCDesign
import SwiftUI

/// A page that fills the window by itself (planned work, an old version): the brand on top, then the text at the left, in the
/// middle of a wide window.
struct SystemPage<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s16) { content }
                .frame(maxWidth: RCSize.readableMaxWidth, alignment: .leading)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s24)
                .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .top, spacing: 0) {
            RCBrandLockup()
                .accessibilityElement()
                .accessibilityLabel("ReplayChess")
                .frame(maxWidth: .infinity, minHeight: RCSize.topBar, alignment: .leading)
                .padding(.horizontal, RCSpacing.screenMargin)
                .overlay(alignment: .bottom) { RCRule() }
                .background { RCColor.bg.ignoresSafeArea(edges: .top) }
        }
    }
}

/// The picture of a page when it is in the app.
struct SystemArt: View {
    let art: RCArt
    var body: some View {
        if art.isAvailable {
            art.image.resizable().scaledToFit().frame(width: 160, height: 160).frame(maxWidth: .infinity).accessibilityHidden(true)
        }
    }
}

/// Two buttons: beside each other where both fit, below each other in large text.
struct ButtonPair<Buttons: View>: View {
    @ViewBuilder let buttons: Buttons
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        layout { buttons }
    }
}
