import RCData
import UIKit
import UserNotifications

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    private let push = PushCenter()
    private(set) lazy var app = AppModel.make(push: push)

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = push
        push.onOpen = { [weak self] path in self?.app.openPush(path: path) }
        push.showsBanner = { [weak self] path in self?.app.showsBanner(for: path) ?? true }
        _ = app
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        push.received(token: token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        app.services.analytics.report(error, context: "push.register")
    }

    /// Here, because the window is gone already.
    func applicationWillTerminate(_ application: UIApplication) { app.forgetPlace() }

    /// Phones stay upright; anything with 600 pt on its short side (iPad, an unfolded phone) turns. By size, never by the
    /// device's name (ARCHITECTURE §3).
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        guard let size = window?.windowScene?.screen.bounds.size else { return .portrait }
        return min(size.width, size.height) >= 600 ? .all : .portrait
    }
}
