import Foundation
import RCChess
import RCData
import Security
import Testing
import UIKit

@testable import ReplayChessApp

/// The whole app against a real server: two people, one after the other, on one device. Run it with
/// `scripts/live-check.sh <letter> <letter>`, which gets the two one-time tickets; without them it is skipped.
@MainActor @Suite("Live check", .enabled(if: Tickets.first != nil && Tickets.second != nil), .serialized)
struct LiveCheckTests {
    @Test("one person, everything connected, sign out, and nothing of them is left for the next")
    func twoPeople() async throws {
        let app = try #require(AppModel.current)
        let (session, realtime) = (app.services.session, app.services.realtime)

        // The app started with the first ticket in its environment.
        try await until("the first person is there") { session.me != nil }
        let first = try #require(session.me)
        say("signed in, root \(app.navigator.root), server \(app.config.apiBase)")
        let me = try await app.services.api.value(APIRequest<JSONValue>(.get, "/api/me", cache: .none))
        #expect(me["user"]?["ref"]?.stringValue == first.user.ref)
        let home = try await app.services.api.value(.home())
        say("GET /api/me and /api/home: state \(home.state)")

        try await until("the socket is live") { realtime.status == .live }
        let shift = app.services.clock.nowMs - Date().timeIntervalSince1970 * 1000
        #expect(abs(shift) < 60_000)
        say("socket live, server clock \(Int(shift)) ms from this device")

        let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        let move = try #require(try await app.services.engine.search(EngineSearch(startFEN: start, moves: ["e2e4"], moveTime: .milliseconds(300))).first)
        var game = Chess()
        #expect(game.play(uci: "e2e4") != nil && game.play(uci: move.uci) != nil)
        say("engine answers 1. e4 with \(move.uci), depth \(move.depth)")

        // The check itself must be able to find the person.
        let marks = Self.marks(of: first)
        #expect(!Self.traces(of: marks).isEmpty, "the search below would find nothing anyway")

        await session.signOut()
        app.updateRoot()
        #expect(session.state == .signedOut)
        #expect(session.me == nil)
        #expect(app.navigator.root == .signedOut)
        try await until("the socket is closed") { realtime.status == .idle }
        try await Task.sleep(for: .seconds(1))
        try #require(Self.traces(of: marks) == [], "after sign-out")
        say("signed out: no file, setting or keychain item names the first person")

        let ticket = try #require(Tickets.second)
        #expect(try await app.signIn(ticket: ticket))
        try await until("the second person is there") { session.me != nil }
        let second = try #require(session.me)
        #expect(second.user.ref != first.user.ref)
        _ = try await app.services.api.value(.home())
        try await until("the socket is live again") { realtime.status == .live }
        try #require(Self.traces(of: marks) == [], "after the next sign-in")
        say("the second person is in, socket live, still nothing of the first")
        await session.signOut()
    }

    // MARK: Traces

    /// What names a person: the account's id, the player code, the e-mail address.
    private static func marks(of me: Me) -> [Data] {
        [me.user.ref, me.user.code, me.user.email].filter { $0.count >= 4 }.map { Data($0.utf8) }
    }

    /// Files of the app and keychain items that hold one of `marks`. Names only: contents stay out of the log.
    private static func traces(of marks: [Data]) -> [String] {
        let home = URL(filePath: NSHomeDirectory())
        var found: [String] = []
        for case let file as URL in FileManager.default.enumerator(at: home, includingPropertiesForKeys: nil) ?? .init() {
            let name = file.path().replacingOccurrences(of: home.path(), with: "")
            let data = (try? Data(contentsOf: file)) ?? Data()
            if marks.contains(where: { data.range(of: $0) != nil || Data(name.utf8).range(of: $0) != nil }) { found.append(name) }
        }
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecMatchLimit: kSecMatchLimitAll, kSecReturnAttributes: true, kSecReturnData: true,
        ]
        var items: CFTypeRef?
        SecItemCopyMatching(query as CFDictionary, &items)
        for item in items as? [[CFString: Any]] ?? [] {
            let data = item[kSecValueData] as? Data ?? Data()
            if marks.contains(where: { data.range(of: $0) != nil }) { found.append("keychain: \(item[kSecAttrAccount] ?? "?")") }
        }
        return found
    }

    private func until(_ what: String, _ condition: () -> Bool) async throws {
        for _ in 0..<600 where !condition() { try await Task.sleep(for: .milliseconds(50)) }
        try #require(condition(), "not within 30 s: \(what)")
    }

    private func say(_ line: String) { print("LIVE \(line)") }
}

private enum Tickets {
    static let first = ProcessInfo.processInfo.environment["RC_SIGN_IN_TICKET"]
    static let second = ProcessInfo.processInfo.environment["RC_NEXT_TICKET"]
}
