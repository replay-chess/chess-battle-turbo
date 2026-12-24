import Foundation
import RCChess
import RCData

@testable import RCRealtime

// Reads the web's JSON: actions of `reduceClient`, stores and view states, for the tests that compare the two clients.

extension JSONValue {
    var object: [String: JSONValue] { if case .object(let o) = self { o } else { [:] } }
    var array: [JSONValue] { if case .array(let a) = self { a } else { [] } }
    /// Nil for a missing key and for null.
    func has(_ key: String) -> JSONValue? {
        guard let value = self[key], !value.isNull else { return nil }
        return value
    }
    func text(_ key: String) -> String { self[key]?.stringValue ?? "" }
    func number(_ key: String) -> Int { self[key]?.intValue ?? 0 }
    func flag(_ key: String) -> Bool { self[key]?.boolValue ?? false }
    func square(_ key: String) -> Square? { self[key]?.stringValue.flatMap(Square.init(_:)) }
    var pair: SquarePair? {
        guard let from = square("from"), let to = square("to") else { return nil }
        return SquarePair(from: from, to: to)
    }
    func side(_ key: String) -> Side? { self[key]?.stringValue.flatMap(Side.init(rawValue:)) }
}

extension RealtimeStatus {
    init?(web: String) {
        switch web {
        case "idle": self = .idle
        case "connecting": self = .connecting
        case "live": self = .live
        case "reconnecting": self = .reconnecting
        case "offline": self = .offline
        case "unauthorized": self = .unauthorized
        case "upgrade_required": self = .upgradeRequired
        default: return nil
        }
    }
}

extension GameToast.Params {
    init(web p: JSONValue?) {
        self.init(
            text: p?["text"]?.stringValue, reason: p?["reason"]?.stringValue, uci: p?["uci"]?.stringValue,
            san: p?["san"]?.stringValue, ackCode: p?["code"]?.stringValue.map(AckCode.init(rawValue:)),
            canOfferAtPly: p?["canOfferAtPly"]?.intValue, graceEndsAt: p?["graceEndsAt"]?.intValue,
            side: p?["color"]?.stringValue.flatMap(Side.init(rawValue:)))
    }
}

extension GameAction {
    /// `ClientAction` of the web.
    init?(web a: JSONValue, bot: BotGameView?) throws {
        let serverNow = a.number("serverNow")
        switch a.text("type") {
        case "replace":
            let reason: ReplaceReason = switch a.text("reason") {
            case "join": .join
            case "sync": .sync
            case "snapshot": .snapshot
            default: .local
            }
            self = .replace(try a["state"]!.decode(GameState.self), reason)
        case "event":
            let event = a["event"]!
            guard let e = GameEvent(name: event.text("name"), payload: event["payload"] ?? .null) else { return nil }
            self = .event(e)
        case "move": self = .move(uci: a.text("uci"), clientMoveId: a.text("clientMoveId"), serverNow: serverNow)
        case "moveAck": self = .moveAck(clientMoveId: a.text("clientMoveId"), Ack(a["ack"]!))
        case "moveTimeout": self = .moveTimeout(clientMoveId: a.text("clientMoveId"))
        case "illegal": self = .illegal(a.pair!)
        case "premove": self = a.has("uci").map { .premove(uci: $0.stringValue!) } ?? .clearPremove(byUser: a.text("reason") == "cancelled")
        case "conn": self = .connection(RealtimeStatus(web: a.text("conn"))!)
        case "syncFailed": self = .syncFailed
        case "view": self = .view(ply: a["ply"]?.intValue)
        case "select": self = .select(a.square("square"))
        case "promotion": self = a.has("open").map { .openPromotion($0.pair!) } ?? .closePromotion(cancelled: a.flag("cancelled"))
        case "resign": self = .resignSheet(open: a.flag("open"))
        case "toastClear": self = .clearToast
        case "toast": self = .toast(GameToastCode(rawValue: a.text("code"))!, .init(web: a["params"]))
        case "drawOffer": self = .offerDraw
        case "drawAnswer": self = .answerDraw(accept: a.flag("accept"))
        case "rematchOffer": self = .offerRematch(serverNow: serverNow)
        case "rematchAnswer": self = .answerRematch(accept: a.flag("accept"))
        case "rematchCancel": self = .cancelRematch
        case "ready": self = .ready
        case "confirmResign": self = .confirmResign
        case "abort": self = .abort
        case "cmdAck": self = .ack(GameCommand(rawValue: a.text("cmd"))!, Ack(a["ack"]!))
        case "bot": self = .bot((bot ?? BotGameView()).with(web: a["patch"]!))
        default: return nil
        }
    }
}

extension BotGameView {
    func with(web p: JSONValue) -> Self {
        var v = self
        if let x = p["thinking"]?.boolValue { v.thinking = x }
        if let h = p["hint"] {
            v.hint = h.isNull ? nil : Hint(level: h.number("level"), text: h.text("text"), arrow: h["arrow"]?.pair)
        }
        if let x = p["engineError"]?.boolValue { v.engineError = x }
        if let x = p["otherTab"]?.boolValue { v.otherWindow = x }
        return v
    }
}

/// The parts of the web's `ClientGame` beside `state`, as this client's fields.
struct WebStore: Equatable {
    var joined, needsSync, serverError, flash, resignOpen, sawEnd, alreadyEnded, acceptedRematch, rematchClosed, animate: Bool
    var connection: RealtimeStatus?
    var disconnectedAt, restartingAt, view: Int?
    var lastServerMessageAt, syncFailures: Int
    var pending, outbox: QueuedMove?
    var premove: Premove?
    var selected, promotionCancelled: Square?
    var promotion: SquarePair?
    var toast: GameToast?
    var rematchStarted: String?
    var slots: Set<String>

    init(_ g: ClientGame) {
        joined = g.joined
        needsSync = g.needsSync
        serverError = g.serverError
        flash = g.flashBackToLive
        resignOpen = g.resignOpen
        sawEnd = g.sawEnd
        alreadyEnded = g.alreadyEnded
        acceptedRematch = g.acceptedRematch
        rematchClosed = g.rematchClosed
        animate = g.animate
        connection = g.connection
        disconnectedAt = g.disconnectedAt
        restartingAt = g.restartingAt
        view = g.view
        lastServerMessageAt = g.lastServerMessageAt
        syncFailures = g.syncFailures
        pending = g.pending
        outbox = g.outbox
        premove = g.premove
        selected = g.selected
        promotionCancelled = g.promotionCancelled
        promotion = g.promotion
        toast = g.toast
        rematchStarted = g.rematchStarted
        let o = g.optimistic
        slots = Set([
            o.draw.map { _ in "draw" }, o.drawAnswer.map { _ in "drawAnswer" }, o.rematch.map { _ in "rematch" },
            o.rematchAnswer.map { _ in "rematchAnswer" }, o.ready ? "ready" : nil,
        ].compactMap(\.self))
    }

    init(web s: JSONValue) {
        joined = s.flag("joined")
        needsSync = s.flag("needsSync")
        serverError = s.flag("serverError")
        flash = s.flag("flashBackToLive")
        resignOpen = s.flag("resignOpen")
        sawEnd = s.flag("sawEnd")
        alreadyEnded = s.flag("alreadyEnded")
        acceptedRematch = s.flag("acceptedRematch")
        rematchClosed = s.flag("rematchClosed")
        animate = s.flag("animate")
        connection = RealtimeStatus(web: s.text("conn"))
        disconnectedAt = s["disconnectedAt"]?.intValue
        restartingAt = s["restarting"]?["restartAt"]?.intValue
        view = s["view"]?.intValue
        lastServerMessageAt = s.number("lastServerMessageAt")
        syncFailures = s.number("syncFailures")
        let queued = { (m: JSONValue) in
            QueuedMove(clientMoveId: m.text("clientMoveId"), uci: m.text("uci"), ply: m.number("ply"), san: m.text("san"))
        }
        pending = s.has("pending").map(queued)
        outbox = s.has("outbox").map(queued)
        premove = s.has("premove").map { Premove(uci: $0.text("uci"), squares: $0.pair!) }
        selected = s.square("selected")
        promotionCancelled = s["promotionCancelled"]?.square("square")
        promotion = s["promotion"]?.pair
        toast = s.has("toast").map { GameToast(web: $0) }
        rematchStarted = s["rematchStarted"]?["newRef"]?.stringValue
        slots = Set((s["optimistic"] ?? .null).object.keys)
    }
}

extension GameToast {
    init(web t: JSONValue) {
        self.init(GameToastCode(rawValue: t.text("code"))!, at: t.number("at"), .init(web: t["params"]))
    }
}

extension GameEffect {
    init(web o: JSONValue) {
        switch o.text("type") {
        case "send": self = .send(GameCommand(rawValue: o.text("cmd"))!, o["payload"]!)
        case "sync": self = .sync
        default:
            // "/game/<ref>"
            self = .open(ref: o.text("to").split(separator: "/").last.map(String.init) ?? "", accepted: o.flag("acceptedRematch"))
        }
    }
}
