#if DEBUG
import Foundation

/// Tells scripts/screenshot.sh that the first screen is there.
enum DebugSignals {
    static func ready() {
        guard let id = Bundle.main.bundleIdentifier else { return }
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName("\(id).ready" as CFString), nil, nil, true)
    }
}
#endif
