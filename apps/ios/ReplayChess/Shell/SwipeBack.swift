import SwiftUI
import UIKit

/// Keeps the system's edge swipe alive although the navigation bar is hidden, and switches it off for a screen that
/// must not be left by accident.
///
/// Since iOS 26 a stack also goes back on a swipe that starts anywhere. That would fight with dragging pieces, with
/// sliders and with sideways lists, so only the edge counts.
struct SwipeBack: UIViewControllerRepresentable {
    let isEnabled: Bool

    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.isSwipeEnabled = isEnabled
        controller.apply()
    }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        var isSwipeEnabled = true

        override func loadView() {
            view = UIView()
            view.isUserInteractionEnabled = false
            view.backgroundColor = .clear
        }

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            apply()
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            apply()
        }

        /// The gesture asks the screen on top.
        func apply() {
            guard let navigation = navigationController, isOnTop(of: navigation) else { return }
            navigation.interactivePopGestureRecognizer?.delegate = self
            navigation.interactivePopGestureRecognizer?.isEnabled = true
            if #available(iOS 26, *) { navigation.interactiveContentPopGestureRecognizer?.isEnabled = false }
        }

        private func isOnTop(of navigation: UINavigationController) -> Bool {
            var screen: UIViewController? = self
            while let next = screen?.parent, next !== navigation { screen = next }
            return navigation.topViewController === screen
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let navigation = navigationController else { return false }
            return isSwipeEnabled && navigation.viewControllers.count > 1 && navigation.transitionCoordinator == nil
        }
    }
}
