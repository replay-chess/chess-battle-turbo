import Observation
import UIKit

/// Knows whether the on-screen keyboard covers the bottom of the window, so that screens do not keep room for the tab
/// bar behind it.
@MainActor @Observable
final class KeyboardWatcher {
    private(set) var isVisible = false
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []

    init() {
        watch(UIResponder.keyboardWillShowNotification, visible: true)
        watch(UIResponder.keyboardWillHideNotification, visible: false)
    }

    private func watch(_ name: Notification.Name, visible: Bool) {
        tasks.append(Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: name).map({ _ in () }) { self?.isVisible = visible }
        })
    }

    isolated deinit { tasks.forEach { $0.cancel() } }
}
