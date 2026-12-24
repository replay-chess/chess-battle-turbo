import Foundation
import Observation
import RCChess
import RCData

/// Whether somebody is online, and what they play.
public struct Presence: Codable, Hashable, Sendable {
    public struct Activity: Codable, Hashable, Sendable {
        public var gameRef: String
        /// "Blitz 5+3"
        public var label: String
        /// Offer to watch the game.
        public var spectatable: Bool
    }
    public var online: Bool
    public var activity: Activity?
}

/// Follows the presence of one person while their page is open (port of apps/web/features/profile/usePresence.ts). The
/// server wants a ticket (`presenceTicket` of `GET /api/players/{username}/me`) that is good for ten minutes.
@MainActor @Observable
public final class PresenceWatch {
    /// Nil while the server has not said it, or may not.
    public private(set) var presence: Presence?

    @ObservationIgnored private let userRef: String
    @ObservationIgnored private var ticket: String?
    @ObservationIgnored private let socket: any RealtimeSocket
    @ObservationIgnored private let newTicket: () async -> String?
    @ObservationIgnored private var hold: RealtimeHold?
    @ObservationIgnored private var subscriptions: [RealtimeSubscription] = []
    @ObservationIgnored private var renewTimer: RealtimeTimer?
    @ObservationIgnored private var ticketAt: Milliseconds

    static let ticketLife: Milliseconds = 9 * 60_000

    /// `newTicket` loads the viewer's part of the player again.
    public init(of userRef: String, ticket: String, realtime: any RealtimeProtocol, newTicket: @escaping () async -> String?) {
        self.userRef = userRef
        self.ticket = ticket
        self.newTicket = newTicket
        socket = realtime.socket
        ticketAt = socket.time.nowMs
    }

    public func attach() {
        guard hold == nil else { return }
        hold = socket.hold(.user)
        subscriptions = [
            socket.on(["presence:state"]) { [weak self] in self?.received($0.payload) },
            socket.onStatus { [weak self] in if $0 != .live { self?.presence = nil } },
            socket.room(
                join: { [weak self] in self?.watch() },
                leave: { [socket, userRef] in socket.send("presence:unwatch", ["userRefs": [.string(userRef)]]) }),
        ]
    }

    public func detach() {
        renewTimer?.cancel()
        for s in subscriptions.reversed() { s.cancel() }
        subscriptions = []
        hold?.release()
        hold = nil
        presence = nil
    }

    private func watch() {
        Task {
            if socket.time.nowMs - ticketAt >= Self.ticketLife {
                ticket = await newTicket()
                ticketAt = socket.time.nowMs
            }
            // Without a ticket the person hides, or blocked the viewer.
            guard hold != nil, let ticket else { return }
            armRenewal()
            let answer = try? await socket.command(
                "presence:watch", ["targets": [["userRef": .string(userRef), "ticket": .string(ticket)]]])
            guard hold != nil, case .ok(let body)? = answer else { return }
            presence = nil
            for state in body["states"]?.arrayValue ?? [] { received(state) }
        }
    }

    private func armRenewal() {
        renewTimer?.cancel()
        renewTimer = socket.time.after(max(0, ticketAt + Self.ticketLife - socket.time.nowMs)) { [weak self] in
            // Offline: the next connection watches again.
            if self?.socket.status == .live { self?.watch() }
        }
    }

    private func received(_ state: JSONValue) {
        guard state["userRef"]?.stringValue == userRef, var next = try? state.decode(Presence.self) else { return }
        if !next.online { next.activity = nil }
        presence = next
    }
}
