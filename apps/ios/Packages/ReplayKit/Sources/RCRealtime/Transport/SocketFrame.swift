import Foundation
import RCChess
import RCData

/// The nine frames of Engine.IO 4 with Socket.IO 5 that this protocol uses: text only, one namespace, no attachments
/// (docs/native/analysis/03 §3.3).
enum SocketFrame: Equatable {
    /// `0{…}`
    case open(pingInterval: Milliseconds, pingTimeout: Milliseconds, maxPayload: Int)
    /// `1`
    case close
    /// `2`, with the text that the answer repeats.
    case ping(String)
    /// `3`
    case pong(String)
    /// `40{…}`: the credentials on the way out, the session id on the way in.
    case connect(JSONValue)
    /// `41`
    case disconnect
    /// `42["name",payload]`, or `42<id>[…]` when an answer is wanted.
    case event(name: String, payload: JSONValue, id: Int?)
    /// `43<id>[payload]`
    case ack(id: Int, payload: JSONValue)
    /// `44{"message":…,"data":…}`: the server refused the connection.
    case refused(message: String, data: JSONValue?)

    init?(_ text: String) {
        guard let kind = text.first else { return nil }
        let rest = text.dropFirst()
        switch kind {
        case "0":
            guard let json = Self.json(rest) else { return nil }
            self = .open(
                pingInterval: json["pingInterval"]?.intValue ?? 10_000, pingTimeout: json["pingTimeout"]?.intValue ?? 8_000,
                maxPayload: json["maxPayload"]?.intValue ?? 16_384)
        case "1": self = .close
        case "2": self = .ping(String(rest))
        case "3": self = .pong(String(rest))
        case "4":
            guard let packet = rest.first else { return nil }
            let body = rest.dropFirst()
            switch packet {
            case "0": self = .connect(Self.json(body) ?? .null)
            case "1": self = .disconnect
            case "2", "3":
                let digits = body.prefix { $0.isASCII && $0.isNumber }
                let id = Int(digits)
                guard let items = Self.json(body.dropFirst(digits.count))?.arrayValue else { return nil }
                if packet == "3" {
                    guard let id else { return nil }
                    self = .ack(id: id, payload: items.first ?? .null)
                } else {
                    guard let name = items.first?.stringValue else { return nil }
                    self = .event(name: name, payload: items.count > 1 ? items[1] : .null, id: id)
                }
            case "4":
                let json = Self.json(body) ?? .null
                self = .refused(message: json["message"]?.stringValue ?? "", data: json["data"])
            default: return nil
            }
        default: return nil
        }
    }

    var text: String {
        switch self {
        case .open(let interval, let timeout, let max):
            "0" + Self.string([
                "sid": "scripted", "upgrades": [], "pingInterval": .int(Int64(interval)), "pingTimeout": .int(Int64(timeout)),
                "maxPayload": .int(Int64(max)),
            ])
        case .close: "1"
        case .ping(let s): "2" + s
        case .pong(let s): "3" + s
        case .connect(let body): "40" + Self.string(body)
        case .disconnect: "41"
        case .event(let name, let payload, let id): "42" + (id.map(String.init) ?? "") + Self.string([.string(name), payload])
        case .ack(let id, let payload): "43\(id)" + Self.string([payload])
        case .refused(let message, let data): "44" + Self.string(["message": .string(message), "data": data ?? .null])
        }
    }

    private static func json(_ text: Substring) -> JSONValue? {
        try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    private static func string(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
}
