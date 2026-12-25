import SwiftUI

extension View {
    /// The system's share sheet with a sentence and a link. On a tablet it points at this view.
    ///
    ///     RCButton("Share Link", icon: .share) { isSharing = true }
    ///         .rcShareSheet(isPresented: $isSharing, text: "vera_b challenges you", url: link)
    public func rcShareSheet(isPresented: Binding<Bool>, text: String, url: URL?) -> some View {
        #if canImport(UIKit)
        background { ShareAnchor(isPresented: isPresented, text: text, url: url).accessibilityHidden(true) }
        #else
        self
        #endif
    }
}

#if canImport(UIKit)
/// UIKit presents the share sheet by itself. Inside a sheet of SwiftUI it would stand in a second, empty one.
private struct ShareAnchor: UIViewRepresentable {
    @Binding var isPresented: Bool
    let text: String
    let url: URL?

    final class Coordinator { var isBusy = false }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        let state = context.coordinator
        guard isPresented, !state.isBusy, let url else { return }
        state.isBusy = true
        let finish = $isPresented
        // Not while SwiftUI updates.
        Task { @MainActor in
            guard let presenter = view.window?.rootViewController?.topmost else {
                state.isBusy = false
                finish.wrappedValue = false
                return
            }
            let share = UIActivityViewController(activityItems: [text, url], applicationActivities: nil)
            if let popover = share.popoverPresentationController {
                popover.sourceView = view
                popover.sourceRect = view.bounds
                // A whole screen asked, from a menu that is gone: in the middle, pointing at nothing.
                if view.bounds.height > RCSize.maxBoardReview { popover.permittedArrowDirections = [] }
            }
            share.completionWithItemsHandler = { _, _, _, _ in
                state.isBusy = false
                finish.wrappedValue = false
            }
            presenter.present(share, animated: true)
        }
    }
}

extension UIViewController {
    fileprivate var topmost: UIViewController {
        guard let next = presentedViewController, !next.isBeingDismissed else { return self }
        return next.topmost
    }
}
#endif
