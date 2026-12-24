import Foundation
import Network

/// What the system says about the network.
public struct NetworkPath: Hashable, Sendable {
    public var isOnline: Bool
    /// The usable interfaces by name ("en0", "pdp_ip0"), the preferred one first.
    public var interfaces: [String]

    public init(isOnline: Bool, interfaces: [String] = []) {
        self.isOnline = isOnline
        self.interfaces = interfaces
    }
}

@MainActor
public protocol NetworkPathWatching: AnyObject {
    /// Calls `onChange` with the current path and after every change.
    func start(_ onChange: @escaping @MainActor (NetworkPath) -> Void)
}

@MainActor
public final class SystemNetworkPath: NetworkPathWatching {
    private let monitor = NWPathMonitor()
    public init() {}
    deinit { monitor.cancel() }

    public func start(_ onChange: @escaping @MainActor (NetworkPath) -> Void) {
        monitor.pathUpdateHandler = { path in
            let next = NetworkPath(isOnline: path.status != .unsatisfied, interfaces: path.availableInterfaces.map(\.name))
            Task { @MainActor in onChange(next) }
        }
        monitor.start(queue: DispatchQueue(label: "tech.playchess.realtime.path"))
    }
}
