import Foundation
import RCChess
import RCData
import RCTestSupport
import Testing

@testable import RCRealtime

/// Plays what the web's own client did (recorded by `Tests/Vectors/realtime/record.sh`: the unit tests of game-core and
/// random games against the real server machine) and compares every store, every effect and every view state.
@Suite("The game client does what the web's does")
struct WebParityTests {
    private func games() throws -> [JSONValue] {
        let file = try RepoFiles.data("apps/ios/Packages/ReplayKit/Tests/Vectors/realtime/game-client.json.deflate")
        let json = try (file as NSData).decompressed(using: .zlib) as Data
        return try JSONDecoder().decode([JSONValue].self, from: json)
    }

    @Test("every recorded step")
    func steps() throws {
        var steps = 0
        var views = 0
        var seen: Set<GameScreenState> = []
        for game in try games() {
            let create = game["create"]!
            var state = create["state"]!.object
            var store: [String: JSONValue] = [
                "joined": create["joined"] ?? false, "conn": create["conn"] ?? "connecting", "animate": true,
                "lastServerMessageAt": create["now"] ?? 0, "acceptedRematch": create["acceptedRematch"] ?? false,
            ]
            var mine = ClientGame(
                try JSONValue.object(state).decode(GameState.self), joined: create.flag("joined"),
                connection: RealtimeStatus(web: create["conn"]?.stringValue ?? "connecting")!, now: create.number("now"),
                bot: create.flag("bot"), acceptedRematch: create.flag("acceptedRematch"))
            store["alreadyEnded"] = .bool(mine.alreadyEnded)

            func compareViews(_ holder: JSONValue, _ at: String) {
                for v in holder["views"]?.array ?? [] {
                    views += 1
                    let view = mine.viewState(serverNow: v.number("serverNow"))
                    seen.insert(view.primary)
                    let diff = differences(view.web.compact, v["view"]!.compact)
                    #expect(diff.isEmpty, "\(at): \(diff)")
                }
            }
            compareViews(game, "\(game.text("name")), at the start")

            for (i, step) in (game["steps"]?.array ?? []).enumerated() {
                steps += 1
                let raw = step["action"]!
                let at = "\(game.text("name")), step \(i + 1) (\(raw.text("type")))"
                guard let action = try GameAction(web: raw, bot: mine.bot) else {
                    Issue.record("\(at): not understood")
                    break
                }
                // `now` is missing where the web's action does not use the time.
                let out = mine.reduce(action, now: raw.number("now"))
                state.merge(step["state"]!.object) { $1 }
                store.merge(step["store"]!.object) { $1 }

                let expected = try JSONValue.object(state).decode(GameState.self)
                #expect(mine.state == expected, "\(at)")
                let (a, b) = (WebStore(mine), WebStore(web: .object(store)))
                #expect(a == b, "\(at)")
                let effects = step["out"]!.array.map(GameEffect.init(web:))
                #expect(out == effects, "\(at)")
                compareViews(step, at)
                if mine.state != expected || a != b || out != effects { break }
            }
        }
        #expect(steps > 6_000)
        #expect(views > 900)
        #expect(seen.union(GameScreenState.unlit) == Set(GameScreenState.allCases))
    }
}
