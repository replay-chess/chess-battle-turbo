import RCChess
import RCData

/// The realtime module: Socket.IO client, connection manager, server clock, game reducer, queue machine, arena reducer
/// and user events. The app talks to it through `RealtimeProtocol` and `ServerClock` of RCData.
public enum RealtimeModule {
    /// The socket protocol version this app speaks: the number 2 in the handshake `auth` (docs/native/analysis/03 §3.2).
    public static let protocolVersion = 2
}
