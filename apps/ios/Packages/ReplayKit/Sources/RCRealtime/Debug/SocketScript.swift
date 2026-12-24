#if DEBUG
import Foundation
import RCChess
import RCData

/// A story the scripted server plays: `socket/<name>.json` of a scenario (packages/native-fixtures/README.md §6).
public struct SocketScript: Decodable, Hashable, Sendable {
    public enum Start: String, Decodable, Sendable {
        /// The first `wait` starts it.
        case command
        /// Only its name starts it.
        case name
    }

    public enum Step: Hashable, Sendable {
        /// Until the app sends `command` with these fields.
        case wait(command: String, payload: JSONValue)
        case emit(event: String, payload: JSONValue)
        /// The answer to the command of the last `wait`.
        case ack(JSONValue)
    }

    public struct TimedStep: Decodable, Hashable, Sendable {
        /// The planned time since the start of the script.
        public var t: Milliseconds
        public var afterMs: Milliseconds
        public var step: Step

        private enum CodingKeys: String, CodingKey { case `do`, t, afterMs, command, event, payload }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            t = try c.decode(Milliseconds.self, forKey: .t)
            afterMs = try c.decodeIfPresent(Milliseconds.self, forKey: .afterMs) ?? 0
            let payload = try c.decodeIfPresent(JSONValue.self, forKey: .payload) ?? [:]
            switch try c.decode(String.self, forKey: .do) {
            case "wait": step = .wait(command: try c.decode(String.self, forKey: .command), payload: payload)
            case "emit": step = .emit(event: try c.decode(String.self, forKey: .event), payload: payload)
            case "ack": step = .ack(payload)
            case let other:
                throw DecodingError.dataCorruptedError(forKey: .do, in: c, debugDescription: "unknown step \(other)")
            }
        }
    }

    public var name: String
    public var title: String
    public var start: Start
    /// The screen to open: "/play".
    public var open: String
    public var hello: JSONValue
    public var always: [String: JSONValue]
    public var steps: [TimedStep]

    /// The moment every script is planned for: 2026-12-24T18:30:00Z.
    public static let plannedStart: Milliseconds = 1_798_137_000_000

    /// The scripts of a scenario and of the scenarios it extends, nearest first. `folder` is `packages/native-fixtures/scenarios`.
    public static func all(of scenario: String, in folder: URL) throws -> [SocketScript] {
        struct Names: Decodable { var aliases: [String: String] }
        struct Index: Decodable {
            struct Entry: Decodable { var name: String, file: String }
            var extends: String?
            var sockets: [Entry]?
        }
        func read<T: Decodable>(_ type: T.Type, _ path: String) throws -> T {
            try JSONDecoder().decode(type, from: Data(contentsOf: folder.appending(path: path)))
        }
        var next: String? = try read(Names.self, "index.json").aliases[scenario] ?? scenario
        var scripts: [SocketScript] = []
        while let name = next {
            let index = try read(Index.self, "\(name)/index.json")
            for entry in index.sockets ?? [] where !scripts.contains(where: { $0.name == entry.name }) {
                scripts.append(try read(SocketScript.self, "\(name)/\(entry.file)"))
            }
            next = index.extends
        }
        return scripts
    }

    /// `payload` with the two replacements of the README: fields of the command that came in, and moments moved by `shift`.
    static func filled(_ payload: JSONValue, from command: JSONValue, now: Milliseconds, shift: Milliseconds) -> JSONValue {
        switch payload {
        case .string("$now"): return .int(Int64(now))
        case .string(let s) where s.hasPrefix("$"): return command[String(s.dropFirst())] ?? .null
        case .int(let n) where n >= 1_000_000_000_000: return .int(n + Int64(shift))
        case .array(let items): return .array(items.map { filled($0, from: command, now: now, shift: shift) })
        case .object(let fields): return .object(fields.mapValues { filled($0, from: command, now: now, shift: shift) })
        default: return payload
        }
    }
}
#endif
