import RCChess
import RCData

/// The screen of the person's own challenge link waits here for the answer (port of
/// apps/web/features/play/challenge/useChallengeWatch.ts). While it is attached, no message is shown for this link.
@MainActor
public final class ChallengeWatch {
    public enum Event: Hashable, Sendable {
        /// Open the game a second later.
        case accepted(gameRef: String, by: String)
        /// The link stays open for somebody else.
        case declined(by: String)
        /// Events may be missing: load the challenge again.
        case reload
    }

    /// Shorter gaps lose nothing: the server keeps the room for them.
    private static let gapThatMatters: Milliseconds = 5_000

    private let code: String
    private let socket: any RealtimeSocket
    private let onEvent: (Event) -> Void
    private var hold: RealtimeHold?
    private var subscriptions: [RealtimeSubscription] = []
    private var downSince: Milliseconds?

    public init(code: String, realtime: any RealtimeProtocol, onEvent: @escaping (Event) -> Void) {
        self.code = code
        socket = realtime.socket
        self.onEvent = onEvent
    }

    public func attach() {
        guard hold == nil else { return }
        hold = socket.hold(.user)
        subscriptions = [
            socket.screens.opened(.challenge, code),
            socket.on(["challenge:accepted", "challenge:declined", RealtimeEvent.resync]) { [weak self] in self?.received($0) },
            socket.onStatus { [weak self] in self?.connectionChanged($0) },
        ]
    }

    public func detach() {
        for s in subscriptions { s.cancel() }
        subscriptions = []
        hold?.release()
        hold = nil
    }

    private func received(_ event: RealtimeEvent) {
        if event.name == RealtimeEvent.resync { return onEvent(.reload) }
        guard let answer = ChallengeAnswer(event), answer.code == code else { return }
        if let ref = answer.gameRef { onEvent(.accepted(gameRef: ref, by: answer.name)) } else { onEvent(.declined(by: answer.name)) }
    }

    private func connectionChanged(_ status: RealtimeStatus) {
        guard status == .live else {
            if downSince == nil, status == .reconnecting || status == .offline { downSince = socket.time.nowMs }
            return
        }
        if let downSince, socket.time.nowMs - downSince >= Self.gapThatMatters { onEvent(.reload) }
        downSince = nil
    }
}

/// `challenge:accepted` and `challenge:declined`.
struct ChallengeAnswer {
    var code: String
    /// Nil: declined.
    var gameRef: String?
    var name: String

    init?(_ event: RealtimeEvent) {
        guard let code = event.payload["code"]?.stringValue, !code.isEmpty else { return nil }
        self.code = code
        name = event.payload["by"]?["displayName"]?.text ?? "Your friend"
        gameRef = event.payload["gameRef"]?.stringValue
        if event.name == "challenge:accepted", gameRef == nil { return nil }
        if event.name == "challenge:declined" { gameRef = nil }
    }
}

extension JSONValue {
    /// Text without spaces around it. Nil when nothing is left.
    var text: String? {
        guard let s = stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }
}
