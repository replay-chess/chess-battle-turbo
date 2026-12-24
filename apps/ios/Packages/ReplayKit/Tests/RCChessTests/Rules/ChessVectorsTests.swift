import Foundation
import RCTestSupport
import Testing

@testable import RCChess

/// The golden vectors made from chess.js 1.4.0 and the web's rules (docs/native/analysis/04-chess-vectors.json).
@Suite struct ChessVectorsTests {
    struct End: Decodable, Equatable {
        var method: String
        var winner: String?

        init(_ end: ChessRules.BoardEnd) {
            method = end.method.rawValue
            winner = end.winner?.rawValue
        }
    }

    struct PositionCase: Decodable {
        var name: String
        var fen: String
        var fenOut: String
        var startPly: Int
        var inCheck: Bool
        var end: End?
        var moves: [[String]]
    }

    @Test func positions() throws {
        let cases: [PositionCase] = try Fixture.vector("positions")
        #expect(cases.count == 12)
        for item in cases {
            let chess = try Chess(fen: item.fen)
            #expect(chess.fen == item.fenOut, "\(item.name)")
            #expect(FEN.startPly(item.fen) == item.startPly, "\(item.name)")
            #expect(chess.isCheck == item.inCheck, "\(item.name)")
            #expect(ChessRules.boardEnd(chess).map(End.init) == item.end, "\(item.name)")
            let moves = chess.legalMoves.map { move in
                var after = chess
                after.play(uci: move.uci)
                return [move.uci, move.san, after.fen]
            }
            #expect(moves == item.moves, "\(item.name): the same moves in the same order")
            #expect(chess.legalUCIMoves.map(\.uci) == item.moves.map { $0[0] }, "\(item.name)")
        }
    }

    struct ReplayCase: Decodable {
        var name: String
        var startFen: String
        var moves: [String]
        var sans: [String]
        var fenAfterEachPly: [String]
        var endAfterEachPly: [String?]
        var end: End?
    }

    @Test func replays() throws {
        let cases: [ReplayCase] = try Fixture.vector("replays")
        #expect(cases.count == 7)
        for item in cases {
            var chess = try Chess(fen: item.startFen)
            for (i, uci) in item.moves.enumerated() {
                let played = chess.play(uci: uci)
                let move = try #require(played, "\(item.name) ply \(i + 1)")
                #expect(move.san == item.sans[i], "\(item.name) ply \(i + 1)")
                #expect(chess.fen == item.fenAfterEachPly[i], "\(item.name) ply \(i + 1)")
                #expect(
                    ChessRules.boardEnd(chess)?.method.rawValue == item.endAfterEachPly[i], "\(item.name) ply \(i + 1)")
            }
            #expect(ChessRules.boardEnd(chess).map(End.init) == item.end, "\(item.name)")
            let bySAN = try ChessRules.replay(startFEN: item.startFen, sans: item.sans)
            #expect(bySAN.moves.map(\.uci) == item.moves)

            // Taking everything back and playing it again gives the same game, repetitions included.
            for i in item.moves.indices.reversed() {
                let undone = chess.undo()
                #expect(undone?.san == item.sans[i])
                if i > 0 { #expect(chess.fen == item.fenAfterEachPly[i - 1]) }
            }
            let atStart = chess.undo()
            #expect(atStart == nil)
            for uci in item.moves { chess.play(uci: uci) }
            #expect(ChessRules.boardEnd(chess).map(End.init) == item.end, "\(item.name) after undo and replay")
        }
    }

    struct MaterialCase: Decodable {
        struct Material: Decodable {
            var w: Int
            var b: Int
            var ahead: String?
            var diff: Int
        }
        var fen: String
        var insufficient: Bool
        var whiteFlags: End
        var blackFlags: End
        var material: Material
    }

    @Test func insufficientMaterialAndTimeouts() throws {
        let cases: [MaterialCase] = try Fixture.vector("insufficient")
        #expect(cases.count == 11)
        for item in cases {
            #expect(try Chess(fen: item.fen).isInsufficientMaterial == item.insufficient, "\(item.fen)")
            #expect(End(ChessRules.timeoutEnd(item.fen, flagged: .white)) == item.whiteFlags, "\(item.fen)")
            #expect(End(ChessRules.timeoutEnd(item.fen, flagged: .black)) == item.blackFlags, "\(item.fen)")
            let material = ChessRules.material(item.fen)
            #expect(material == .init(white: item.material.w, black: item.material.b), "\(item.fen)")
            #expect(material.ahead?.rawValue == item.material.ahead && material.difference == item.material.diff)
        }
    }

    struct FENCase: Decodable {
        var fen: String
        var ok: Bool
        var error: String?
    }

    @Test func badFENs() throws {
        let cases: [FENCase] = try Fixture.vector("badFens")
        #expect(cases.count == 10)
        for item in cases {
            #expect(FEN.isValid(item.fen) == item.ok, "\(item.fen)")
            #expect(FEN.problem(item.fen) == item.error, "\(item.fen)")
        }
    }

    struct ApplyCase: Decodable {
        var fen: String
        var uci: String
        var accepted: Bool
        var uciOut: String?
        var san: String?
    }

    @Test func playingUCI() throws {
        let cases: [ApplyCase] = try Fixture.vector("applyUci")
        #expect(cases.count == 8)
        for item in cases {
            var chess = try Chess(fen: item.fen)
            let move = chess.play(uci: item.uci)
            #expect((move != nil) == item.accepted, "\(item.uci) in \(item.fen)")
            #expect(move?.uci == item.uciOut)
            #expect(move?.san == item.san)
            if !item.accepted { #expect(chess.fen == item.fen && chess.ply == 0) }
        }
    }

    struct PremoveCase: Decodable {
        var fen: String
        var side: Side
        var dests: [String: [String]]
    }

    @Test func premoveDestinations() throws {
        let cases: [PremoveCase] = try Fixture.vector("premoveDests")
        #expect(cases.count == 4)
        for item in cases {
            let found = ChessRules.premoveDestinations(item.fen, side: item.side)
            #expect(
                Dictionary(uniqueKeysWithValues: found.map { ($0.name, $1.map(\.name).sorted()) }) == item.dests,
                "\(item.fen)")
            for (from, targets) in found {
                #expect(Set(targets).count == targets.count)
                #expect(ChessRules.isPremove(UCIMove(from: from, to: targets[0]), in: item.fen, side: item.side))
            }
        }
    }
}

@Suite struct PerftTests {
    struct Position: Decodable {
        var name: String
        var fen: String
        var depths: [String: Int]
    }

    @Test func countsMatchThePublishedOnes() throws {
        let positions: [Position] = try Fixture.part(of: "packages/chess-fixtures/perft/positions.json", "positions")
        #expect(positions.count >= 5)
        for position in positions {
            let chess = try Chess(fen: position.fen)
            for (depth, nodes) in position.depths {
                #expect(chess.perft(try #require(Int(depth))) == nodes, "\(position.name) at depth \(depth)")
            }
        }
        #expect(try Chess(fen: FEN.initial).perft(4) == 197_281)
    }
}

/// The games of packages/chess-fixtures/pgn/rules; their `Rc…` tags say what must come out.
@Suite struct RuleGamesTests {
    static let names: [String] = {
        let folder = RepoFiles.root.appending(path: "packages/chess-fixtures/pgn/rules")
        let files = try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
        return (files ?? []).filter { $0.hasSuffix(".pgn") }.sorted()
    }()

    @Test func allAreHere() { #expect(Self.names.count == 14) }

    @Test(arguments: names) func game(name: String) throws {
        let pgn = SimplePGN(try RepoFiles.text("packages/chess-fixtures/pgn/rules/\(name)"))
        var chess = try Chess(fen: pgn.startFEN)
        #expect(!pgn.sans.isEmpty)
        for (i, san) in pgn.sans.enumerated() {
            #expect(ChessRules.boardEnd(chess) == nil, "no end before ply \(i + 1)")
            let played = chess.play(san: san)
            let move = try #require(played, "\(san)")
            #expect(move.san == san)
            if pgn.tags["RcCheckAfterPly"] == String(i + 1) { #expect(chess.isCheck) }
        }
        let expected = try #require(pgn.tags["RcExpect"])
        #expect(ChessRules.boardEnd(chess)?.method.rawValue ?? "none" == expected)
        if let rights = pgn.tags["RcCastling"] {
            #expect(chess.fen.split(separator: " ")[2] == rights)
        }
        if let side = pgn.tags["RcFlag"].flatMap(Side.init(rawValue:)) {
            #expect(ChessRules.timeoutEnd(chess.fen, flagged: side).method.rawValue == pgn.tags["RcFlagOutcome"])
        }
    }
}
