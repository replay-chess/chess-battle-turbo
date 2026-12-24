import Foundation
import RCChess
import RCData
import RCTestSupport
import Testing

@testable import RCRealtime

/// The 50 golden socket transcripts the web and the server are tested with (port of game-core/src/testing/golden.ts).
@Suite("Golden socket transcripts")
struct GoldenTranscriptTests {
    static let folder = "packages/chess-fixtures/socket/transcripts"
    static let files: [String] = {
        let url = RepoFiles.root.appending(path: folder)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: url.path(percentEncoded: false))) ?? []
        return names.filter { $0.hasSuffix(".json") }.sorted()
    }()

    @Test("all 50 are there") func all() { #expect(Self.files.count == 50) }

    @Test("ends in the designed state", arguments: GoldenTranscriptTests.files)
    func transcript(_ file: String) throws {
        let t = try RepoFiles.json(JSONValue.self, "\(Self.folder)/\(file)")
        let expectations = t["expect"]!.object
        #expect(!expectations.isEmpty)
        for (role, want) in expectations {
            let view = try #require(try replay(t, as: role), "\(role) has no game")
            #expect(view.primary.rawValue == want.text("primary"), "\(role)")
            if let zone = want.has("zone")?.stringValue { #expect(view.zone.rawValue == zone, "\(role)") }
            if let actions = want.has("actions")?.stringValue { #expect(view.actions.rawValue == actions, "\(role)") }
            for m in want["modifiers"]?.array ?? [] {
                #expect(view.modifiers.map(\.rawValue).contains(m.stringValue ?? ""), "\(role)")
            }
            if let toast = want.has("toast")?.stringValue {
                #expect(toast.hasPrefix(view.toast?.code.rawValue ?? "none"), "\(role)")
            }
        }
    }

    private func replay(_ t: JSONValue, as role: String) throws -> GameViewState? {
        var game: ClientGame?
        var shift = 0
        var last = t.number("t0")
        for step in t["steps"]!.array {
            let now = t.number("t0") + step.number("t") + shift
            last = now
            func act(_ a: GameAction) { _ = game?.reduce(a, now: now) }

            if let event = step["event"]?.stringValue {
                guard step["to"]!.array.contains(.string(role)) else { continue }
                act(.event(try #require(GameEvent(name: event, payload: step["payload"] ?? .null), "\(event) not read")))
                continue
            }
            guard step.text("actor") == role else { continue }
            if let snapshot = step["snapshot"] {
                let state = try snapshot.decode(GameState.self)
                game = ClientGame(state, connection: .connecting, now: now, bot: state.mode == .bot)
                if state.mode == .bot { act(.replace(state, .local)) }
            } else if let local = step["local"]?.stringValue {
                let args = step["args"] ?? .null
                let squares = GameRules.parse(args.text("uci"))?.squares
                switch local {
                case "disconnect": act(.connection(.reconnecting))
                case "reconnect": act(.connection(.live))
                case "advance":
                    shift += args.number("ms")
                    last = now + args.number("ms")
                case "select": act(.select(args.square("square")))
                case "premove": act(.premove(uci: args.text("uci")))
                case "cancel_premove": act(.clearPremove(byUser: true))
                case "drop_illegal": act(.illegal(try #require(squares)))
                case "promotion_open": act(.openPromotion(try #require(squares)))
                case "promotion_cancel": act(.closePromotion(cancelled: true))
                case "view_ply": act(.view(ply: args.number("ply")))
                case "back_to_live": act(.view(ply: nil))
                case "open_resign_confirm": act(.resignSheet(open: true))
                case "ack_timeout", "sync_failed": act(.syncFailed)
                default: Issue.record("unknown local step \(local)")
                }
            } else {
                let ack = step.has("ack").map(Ack.init(_:))
                let payload = step["payload"] ?? .null
                switch step.text("send") {
                case "game:join", "spectate:join", "game:sync":
                    let state = try ack?.isOK == true ? ack?.body["state"]?.decode(GameState.self) : nil
                    guard let state else { continue }
                    if game == nil { game = ClientGame(state, connection: .live, now: now) }
                    act(.replace(state, step.text("send") == "game:sync" ? .sync : .join))
                case "game:move":
                    guard let open = game else { continue }
                    // A premove is sent by the reducer itself after the opponent's move; only its answer is fed here.
                    let premove = payload.flag("premove")
                    let id = premove ? open.pending?.clientMoveId ?? payload.text("clientMoveId") : payload.text("clientMoveId")
                    if !premove { act(.move(uci: payload.text("uci"), clientMoveId: id, serverNow: now)) }
                    if let ack { act(.moveAck(clientMoveId: id, ack)) }
                case let name:
                    guard let command = GameCommand(rawValue: name) else { continue }
                    switch command {
                    case .ready: act(.ready)
                    case .drawOffer: act(.offerDraw)
                    case .drawAccept: act(.answerDraw(accept: true))
                    case .drawDecline: act(.answerDraw(accept: false))
                    case .rematchOffer: act(.offerRematch(serverNow: now))
                    case .rematchAccept: act(.answerRematch(accept: true))
                    case .rematchDecline: act(.answerRematch(accept: false))
                    case .rematchCancel: act(.cancelRematch)
                    case .resign: act(.confirmResign)
                    case .abort: act(.abort)
                    case .move, .sync: break
                    }
                    if let ack { act(.ack(command, ack)) }
                }
            }
        }
        return game?.viewState(serverNow: last)
    }
}
