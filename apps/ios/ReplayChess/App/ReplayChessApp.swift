import RCData
import RCDesign
import SwiftUI

@main
struct ReplayChessApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            RootView(app: delegate.app)
        }
        .commands { ShellCommands(app: delegate.app) }
    }
}
