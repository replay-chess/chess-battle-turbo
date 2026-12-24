import Network
import Observation

/// Whether this device has a connection at all. One for the life of the app. For the "Offline" chip and for screens (`@Environment(\.isOffline)`).
@MainActor @Observable
final class Connectivity {
    private(set) var isOffline: Bool
    /// The connection is back since a moment ago.
    private(set) var isBack = false
    @ObservationIgnored private var monitor: NWPathMonitor?
    @ObservationIgnored private var settling: Task<Void, Never>?

    /// From Wi-Fi to mobile data there is no path for a moment: nobody has to know.
    private static let settles = Duration.seconds(1)
    /// `RCOfflineChip` says "Back online" for as long.
    private static let backFor = Duration.seconds(3)

    /// `watches` false: `isOffline` stays as it is (fixture mode).
    init(watches: Bool, isOffline: Bool = false) {
        self.isOffline = isOffline
        guard watches else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let isOffline = path.status != .satisfied
            Task { @MainActor in self?.changed(isOffline) }
        }
        monitor.start(queue: .global(qos: .utility))
        self.monitor = monitor
    }

    func changed(_ next: Bool) {
        settling?.cancel()
        guard next != isOffline else { return }
        settling = Task {
            if next {
                guard (try? await Task.sleep(for: Self.settles)) != nil else { return }
                (isOffline, isBack) = (true, false)
            } else {
                (isOffline, isBack) = (false, true)
                guard (try? await Task.sleep(for: Self.backFor)) != nil else { return }
                isBack = false
            }
        }
    }
}
