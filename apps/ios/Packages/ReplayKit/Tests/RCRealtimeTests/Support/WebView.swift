import RCChess
import RCData

@testable import RCRealtime

extension JSONValue {
    /// Without keys whose value is null, so that a missing key and null are the same.
    var compact: JSONValue {
        switch self {
        case .object(let o): .object(o.filter { !$0.value.isNull }.mapValues(\.compact))
        case .array(let a): .array(a.map(\.compact))
        case .double(let d) where d == d.rounded(): .int(Int64(d))
        default: self
        }
    }

    init(_ s: String?) { self = s.map(JSONValue.string) ?? .null }
    init(_ n: Int?) { self = n.map { .int(Int64($0)) } ?? .null }
    init(_ p: SquarePair) { self = ["from": .string(p.from.name), "to": .string(p.to.name)] }
}

extension GameViewState {
    /// This view in the web's JSON, to compare the two.
    var web: JSONValue {
        func player(_ b: Bar) -> JSONValue {
            [
                "side": .string(b.side.rawValue), "state": .string(b.state.rawValue), "sub": JSONValue(b.sub?.rawValue),
                "material": JSONValue(b.material), "tag": JSONValue(b.tag?.rawValue), "online": .bool(b.online),
            ]
        }
        var toastJSON = JSONValue.null
        if let t = toast {
            var params: [String: JSONValue] = [:]
            params["text"] = t.params.text.map(JSONValue.string)
            params["reason"] = t.params.reason.map(JSONValue.string)
            params["uci"] = t.params.uci.map(JSONValue.string)
            params["san"] = t.params.san.map(JSONValue.string)
            params["code"] = t.params.ackCode.map { .string($0.rawValue) }
            params["canOfferAtPly"] = t.params.canOfferAtPly.map { JSONValue($0) }
            params["graceEndsAt"] = t.params.graceEndsAt.map { JSONValue($0) }
            params["color"] = t.params.side.map { .string($0.rawValue) }
            toastJSON = [
                "code": .string(t.code.rawValue), "kind": .string(t.kind.rawValue), "at": JSONValue(t.at),
                "params": params.isEmpty ? .null : .object(params),
            ]
        }
        var statusJSON = JSONValue.null
        if let status {
            let params: JSONValue = switch status {
            case .selectionHint(let s), .promotionCancelled(let s): ["square": .string(s.name)]
            case .rematchYourNote(let side): ["color": .string(side.rawValue)]
            default: .null
            }
            statusJSON = ["code": .string(status.code), "params": params]
        }
        let resultJSON: JSONValue = result.map { r in
            [
                "kind": .string(r.kind.rawValue), "method": JSONValue(r.method?.rawValue), "winner": JSONValue(r.winner?.rawValue),
                "ply": JSONValue(r.ply), "moveNo": JSONValue(r.moveNumber), "beforeFirstMove": .bool(r.beforeFirstMove),
                "abortedBy": JSONValue(r.abortedBy?.rawValue), "spectator": .bool(r.spectator),
            ]
        } ?? .null
        let ghostJSON: JSONValue = board.ghost.map { g in
            ["from": .string(g.squares.from.name), "to": .string(g.squares.to.name), "kind": .string(g.kind.rawValue)]
        } ?? .null
        let boardJSON: JSONValue = [
            "fen": .string(board.fen), "orientation": .string(board.orientation.rawValue),
            "lastMove": board.lastMove.map { [.string($0.from.name), .string($0.to.name)] } ?? .null,
            "checkSquare": JSONValue(board.checkSquare?.name), "dimmed": .bool(board.dimmed), "ghost": ghostJSON,
            "badges": .array(board.badges.map { ["square": .string($0.square.name), "kind": .string($0.kind.rawValue)] }),
            "input": .string(board.input.rawValue),
        ]
        return [
            "primary": .string(primary.rawValue),
            "modifiers": .array(modifiers.map(\.rawValue).sorted().map(JSONValue.string)),
            "zone": .string(zone.rawValue), "actions": .string(actions.rawValue), "bar": JSONValue(bar?.rawValue),
            "toast": toastJSON, "status": statusJSON, "bars": ["me": player(me), "opp": player(opponent)],
            "countdown": countdown.map { ["kind": .string($0.kind.rawValue), "endsAt": JSONValue($0.endsAt)] } ?? .null,
            "tick": JSONValue(tick?.rawValue), "result": resultJSON, "board": boardJSON,
            "draw": ["label": .string(draw.sent ? "sent" : "offer"), "disabled": .bool(draw.disabled)],
        ]
    }
}

/// The paths at which two JSON values differ, for a readable failure.
func differences(_ a: JSONValue, _ b: JSONValue, _ path: String = "") -> [String] {
    switch (a, b) {
    case (.object(let x), .object(let y)):
        Set(x.keys).union(y.keys).sorted().flatMap { differences(x[$0] ?? .null, y[$0] ?? .null, "\(path).\($0)") }
    default: a == b ? [] : ["\(path): \(a) but the web has \(b)"]
    }
}
