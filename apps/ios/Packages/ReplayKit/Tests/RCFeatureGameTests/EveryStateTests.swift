import Foundation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import RCTestSupport
import SwiftUI
import Testing

@testable import RCFeatureGame

/// The golden socket stories of the web and the server (`packages/chess-fixtures/socket/transcripts`), each played to its
/// end for each person in it: together they show nearly every state of the screen.
@MainActor
@Suite("Every state of a live game")
struct EveryStateTests {
    nonisolated static let files: [String] = {
        let folder = RepoFiles.root.appending(path: "packages/chess-fixtures/socket/transcripts")
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? []).filter { $0.hasSuffix(".json") }.sorted()
    }()

    @Test("has a picture and words", arguments: EveryStateTests.files)
    func words(_ file: String) async throws {
        let story = try RepoFiles.json(JSONValue.self, "packages/chess-fixtures/socket/transcripts/\(file)")
        let services = AppServices.fixtures("member-default")
        for role in (story["expect"]?.objectValue ?? [:]).keys.sorted() {
            guard let still = try StillGame(story, role: role), still.game.state.mode != .bot else { continue }
            let stage = GameStage(still: still, services: services)
            let view = still.view
            #expect(BoardPlacement.isValid(fen: stage.board(still.game, view, premoves: true, whiteBelow: false).fen))
            #expect(!stage.title.isEmpty)
            // The card of a lost opponent and of a server error says it already.
            if view.toast != nil, ![.opponentAway, .error].contains(view.zone) {
                #expect(stage.message(view)?.text.isEmpty == false, "\(role): \(String(describing: view.toast?.code))")
            }
            if view.zone == .result || view.zone == .ended { #expect(stage.result(view)?.title.isEmpty == false, "\(role)") }
            for bar in [view.me, view.opponent] where bar.sub != nil {
                #expect(GameCopy.note(bar, showsMaterial: false) != nil, "\(role): \(String(describing: bar.sub))")
            }
            #if os(iOS)
                try await picture(GameStageView(stage: stage), stage.services, "\(file.replacingOccurrences(of: ".json", with: ""))-\(role)-\(view.primary.rawValue)")
            #endif
        }
    }

    /// Nobody opens these from an address: the hub of the Play tab makes them for a person without a membership.
    @Test("a game that is only on this phone says so, while it runs and when it is over")
    func onThisPhone() async throws {
        let services = AppServices.fixtures("non-member", engine: ScriptedEngine(replies: ["e7e5", "b8c6"]))
        let games = BotGames(api: services.api, engine: services.engine, folder: temporaryFolder())
        let ref = games.create(startFEN: FEN.initial, human: .white, botElo: 2200, clock: nil)
        let game = try #require(games.deviceGame(ref))
        let stage = try #require(GameStage(device: game, detail: nil, games: games, services: services))
        stage.appear { _ in }
        #if os(iOS)
            try await picture(GameStageView(stage: stage), services, "phone-only-1-start")
        #endif
        stage.appear { _ in }
        for move in ["e2e4", "g1f3"] {
            stage.controller.move(move)
            #expect(await until { stage.state.moveList.count.isMultiple(of: 2) && stage.state.turn == .white })
        }
        stage.controller.resign()
        #expect(stage.result(stage.controller.view)?.title == "You resigned")
        #expect(!stage.isOnServer && !stage.canHaveReview)
        #if os(iOS)
            for text in [DynamicTypeSize.large, .accessibility5] {
                try await picture(GameStageView(stage: stage), services, "phone-only-2-over\(text == .large ? "" : "-largest")", text: text)
            }
        #endif
    }

    #if os(iOS)
        /// With `TEST_RUNNER_RC_SHOTS` in the environment: writes what a phone shows, light and dark.
        private func picture(_ view: some View, _ services: AppServices, _ name: String, text: DynamicTypeSize = .large) async throws {
            guard let folder = ProcessInfo.processInfo.environment["RC_SHOTS"] else { return }
            RCFonts.register()
            let place = URL(filePath: folder)
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            for style in [UIUserInterfaceStyle.light, .dark] {
                let screen = CGRect(x: 0, y: 0, width: 402, height: 760)
                let root = view.background(RCColor.bg).environment(\.services, services).dynamicTypeSize(text)
                let host = UIHostingController(rootView: root)
                let window = UIWindow(frame: screen)
                window.overrideUserInterfaceStyle = style
                window.rootViewController = host
                window.isHidden = false
                host.view.frame = screen
                window.layoutIfNeeded()
                try await Task.sleep(for: .milliseconds(120))
                let format = UIGraphicsImageRendererFormat()
                format.scale = 2
                let image = UIGraphicsImageRenderer(bounds: screen, format: format).image { host.view.layer.render(in: $0.cgContext) }
                try image.pngData()?.write(to: place.appending(path: "\(name)\(style == .dark ? "-dark" : "").png"))
                window.isHidden = true
            }
        }
    #endif
}

/// A game that stands still.
@MainActor @Observable
final class StillGame: GameController {
    private(set) var game: ClientGame
    let serverNow: Milliseconds

    init?(_ story: JSONValue, role: String) throws {
        func text(_ v: JSONValue, _ key: String) -> String { v[key]?.stringValue ?? "" }
        func number(_ v: JSONValue, _ key: String) -> Int { v[key]?.intValue ?? 0 }
        var game: ClientGame?
        var shift = 0
        let start = number(story, "t0")
        var last = start
        for step in story["steps"]?.arrayValue ?? [] {
            let now = start + number(step, "t") + shift
            last = now
            func act(_ a: GameAction) { _ = game?.reduce(a, now: now) }
            if let event = step["event"]?.stringValue {
                guard step["to"]?.arrayValue?.contains(.string(role)) == true else { continue }
                if let typed = GameEvent(name: event, payload: step["payload"] ?? .null) { act(.event(typed)) }
                continue
            }
            guard text(step, "actor") == role else { continue }
            let args = step["args"] ?? .null
            let uci = UCIMove(text(args, "uci")).map { SquarePair(from: $0.from, to: $0.to) }
            if let snapshot = step["snapshot"] {
                game = ClientGame(try snapshot.decode(GameState.self), connection: .connecting, now: now)
            } else if let local = step["local"]?.stringValue {
                switch local {
                case "disconnect": act(.connection(.reconnecting))
                case "reconnect": act(.connection(.live))
                case "advance":
                    shift += number(args, "ms")
                    last = now + number(args, "ms")
                case "select": act(.select(Square(text(args, "square"))))
                case "premove": act(.premove(uci: text(args, "uci")))
                case "cancel_premove": act(.clearPremove(byUser: true))
                case "drop_illegal": if let uci { act(.illegal(uci)) }
                case "promotion_open": if let uci { act(.openPromotion(uci)) }
                case "promotion_cancel": act(.closePromotion(cancelled: true))
                case "view_ply": act(.view(ply: number(args, "ply")))
                case "back_to_live": act(.view(ply: nil))
                case "open_resign_confirm": act(.resignSheet(open: true))
                case "ack_timeout", "sync_failed": act(.syncFailed)
                default: Issue.record("unknown local step \(local)")
                }
            } else {
                let ack = step["ack"].flatMap { $0.isNull ? nil : Ack($0) }
                let payload = step["payload"] ?? .null
                switch text(step, "send") {
                case "game:join", "spectate:join", "game:sync":
                    guard case .ok(let body)? = ack, let state = try body["state"]?.decode(GameState.self) else { continue }
                    if game == nil { game = ClientGame(state, connection: .live, now: now) }
                    act(.replace(state, text(step, "send") == "game:sync" ? .sync : .join))
                case "game:move":
                    let isPremove = payload["premove"]?.boolValue == true
                    let id = (isPremove ? game?.pending?.clientMoveId : nil) ?? text(payload, "clientMoveId")
                    if !isPremove { act(.move(uci: text(payload, "uci"), clientMoveId: id, serverNow: now)) }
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
        guard let game else { return nil }
        self.game = game
        serverNow = last
    }

    func act(_ action: GameAction) {}
    func move(_ uci: String) {}
    func premove(_ uci: String?) {}
    func ready() {}
    func abort() {}
    func resign() {}
    func offerDraw() {}
    func answerDraw(accept: Bool) {}
    func offerRematch() {}
    func answerRematch(accept: Bool) {}
    func cancelRematch() {}
    func reload() async {}
}
