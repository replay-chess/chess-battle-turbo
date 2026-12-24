import SwiftUI

extension View {
    /// The system's share sheet with the link to a profile.
    func shareProfile(isPresented: Binding<Bool>, url: URL) -> some View {
        #if os(iOS)
        background { ShareAnchor(isPresented: isPresented, url: url) }
        #else
        self
        #endif
    }
}

#if os(iOS)
/// Presents the share sheet by itself, so that it can follow the menu, and has an anchor on an iPad.
private struct ShareAnchor: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    let url: URL

    func makeUIViewController(context: Context) -> UIViewController {
        let controller = UIViewController()
        controller.view.backgroundColor = .clear
        controller.view.isUserInteractionEnabled = false
        return controller
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        guard isPresented else { return }
        let url = url
        Task { @MainActor in
            isPresented = false
            // The menu's sheet has to be gone first.
            for _ in 0..<20 where controller.view.window?.rootViewController?.presentedViewController != nil {
                try? await Task.sleep(for: .milliseconds(100))
            }
            let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = controller.view
            share.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.maxX - 44, y: 0, width: 44, height: 1)
            controller.present(share, animated: true)
        }
    }
}
#endif
