import Foundation
import RCChess
import RCData

/// The server's clock as this device sees it (docs/native/analysis/03 §10.1): the device's monotonic time plus an offset.
/// Every `clock:ping` answer gives a sample; the first one sets the offset, later ones move it by a fifth. Until then the
/// time stamp of a snapshot is good enough.
public final class SyncedServerClock: ServerClock, @unchecked Sendable {
    private let time: any RealtimeTime
    private let lock = NSLock()
    private var offsetMs = 0.0
    private var samples = 0
    private static let smoothing = 0.2

    public init(time: any RealtimeTime = SystemTime.shared) { self.time = time }

    public var nowMs: Double { Double(time.nowMs) + offset }
    /// `nowMs` in the whole milliseconds of the wire and the clocks.
    public var milliseconds: Milliseconds { Milliseconds(nowMs.rounded()) }
    /// Server minus device.
    public var offset: Double { lock.withLock { offsetMs } }

    /// A `clock:ping` round trip: `sentAt` and `receivedAt` on the device, `server` in between.
    public func sample(sentAt: Milliseconds, server: Milliseconds, receivedAt: Milliseconds) {
        let measured = Double(server - receivedAt) + Double(max(0, receivedAt - sentAt)) / 2
        lock.withLock {
            offsetMs = samples == 0 ? measured : offsetMs + Self.smoothing * (measured - offsetMs)
            samples += 1
        }
    }

    /// The time stamp of an answer (`serverNow`). Pings are more precise, so it counts only before the first one.
    public func seed(serverNow: Milliseconds, sentAt: Milliseconds, receivedAt: Milliseconds) {
        lock.withLock {
            guard samples == 0 else { return }
            offsetMs = Double(serverNow - receivedAt) + Double(max(0, receivedAt - sentAt)) / 2
        }
    }
}
