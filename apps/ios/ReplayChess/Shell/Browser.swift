import RCData
import RCDesign
import SafariServices
import SwiftUI

/// Pages of our own site that have no screen in the app: help articles, blog, shared reviews. Other sites open in the
/// system browser.
struct Browser: ViewModifier {
    @Bindable var navigator: AppNavigator

    func body(content: Content) -> some View {
        content.fullScreenCover(item: $navigator.browserURL) { page in
            SafariView(url: page.url).ignoresSafeArea()
        }
    }
}

private struct SafariView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let configuration = SFSafariViewController.Configuration()
        configuration.entersReaderIfAvailable = false
        return SFSafariViewController(url: url, configuration: configuration)
    }

    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
