import RCChess
import RCData
import Testing

@testable import RCRealtime

/// Port of the reducer part of apps/web/features/play/queue/queue-machine.test.ts.
@Suite("The queue's states")
struct QueueModelTests {
    static let start: Milliseconds = 1_800_000_000_000
    static let ticket = QueueTicket(
        pool: .blitz, preset: .m5i3, joinedAt: start + 500, serverNow: start + 500, rating: .init(value: 1_184, provisional: false),
        range: .init(min: 1_084, max: 1_284, plusMinus: 100), widenAt: start + 20_500, mergeAt: start + 40_500,
        timeoutAt: start + 60_500, studySeconds: 30, preview: nil)
    static let wide = QueueRange(min: 984, max: 1_384, plusMinus: 200)
    static let match = QueueMatch(
        gameRef: "cm3p9q7m10005slzponline5k", you: .white,
        opponent: .init(ref: "u", displayName: "ilya.k", initials: "IK", avatarUrl: nil, rating: 1_212, provisional: false),
        preset: .m5i3, merged: false, rated: true, pairCap: nil, startsAt: start + 9_500, serverNow: start + 6_500)

    private let T = Self.start
    private let ok = QueueModel.Event.joined(Self.ticket, now: Self.start, sentAt: Self.start - 120)
    private var matched: QueueModel.Event { .matched(Self.match, now: T) }

    private func run(_ events: QueueModel.Event..., from: QueueModel = QueueModel()) -> QueueModel {
        events.reduce(into: from) { $0.apply($1) }
    }

    @Test("the answer starts the search on the server's clock") func joined() {
        let m = run(ok)
        #expect(m.state == .searching)
        #expect(m.since == Self.ticket.joinedAt)
        #expect(m.joined?.offset == 500)
        #expect(m.joined?.answerTime == 120)
        #expect(m.elapsed(at: T + 7_000) == 7_000)
    }

    @Test("a wider range, and the opponent just played") func widened() {
        let m = run(ok, .status(Self.wide, merged: true))
        #expect(m.state == .widened)
        #expect(m.widened == .init(range: Self.wide, merged: true))
        let held = run(ok, .held(until: T + 500 + 21_400, now: T))
        #expect(held.state == .searching)
        #expect(held.held == .init(until: T + 21_900, seconds: 22))
        #expect(run(ok, .held(until: T, now: T), .status(Self.wide, merged: false)).held != nil)
        #expect(run(.held(until: T, now: T)).held == nil)
    }

    @Test("a search that goes on past the widening starts wide") func resumedWide() {
        var late = Self.ticket
        late.serverNow = late.widenAt + 1_000
        late.range = Self.wide
        let m = run(.joined(late, now: T, sentAt: T))
        #expect(m.state == .widened)
        #expect(m.widened?.merged == false)
        late.serverNow = late.mergeAt! + 1_000
        #expect(run(.joined(late, now: T, sentAt: T)).widened?.merged == true)
    }

    @Test("joining again keeps the wider range and the time") func rejoin() {
        let m = run(ok, .status(Self.wide, merged: true), .restarting)
        #expect(m.isRestarting)
        let again = run(.joined(Self.ticket, now: T + 25_000, sentAt: T + 25_000), from: m)
        #expect(again.state == .widened)
        #expect(!again.isRestarting)
        #expect(again.since == Self.ticket.joinedAt)
        #expect(again.widened?.merged == true)
    }

    @Test("offline keeps the time; back online is a new attempt") func offline() {
        let m = run(ok, .offline)
        #expect(m.state == .offline)
        let back = run(.online, from: m)
        #expect(back.state == .initializing)
        #expect(back.attempt == 1)
        #expect(back.since == Self.ticket.joinedAt)
        #expect(run(ok, .online).state == .searching)
    }

    @Test("refusals") func refusals() {
        func failure(_ code: AckCode, _ retry: Milliseconds? = nil, _ ref: String? = nil) -> QueueModel.Failure? {
            run(.refused(code, retryAfterMs: retry, gameRef: ref, now: T)).failure
        }
        #expect(failure(.alreadyInGame, nil, "g") == .init(kind: .inGame(ref: "g"), code: .alreadyInGame))
        #expect(failure(.rateLimited, 272_000) == .init(kind: .rateLimited(retryAt: T + 272_000), code: .rateLimited))
        #expect(failure(.notMember)?.kind == .paywall)
        #expect(failure(AckCode(rawValue: "invalid")) == .init(kind: .general, code: .internal))
        #expect(run(.unanswered).failure == .init(kind: .general, code: .timeout))
        #expect(run(.connectFailed).failure == .init(kind: .general, code: .connect))
        #expect(run(ok, .connectFailed).state == .searching)
    }

    @Test("moved to another device; “Search Here Instead” keeps the time") func moved() {
        let m = run(ok, .moved)
        #expect(m.state == .error)
        #expect(m.failure?.kind == .moved)
        let again = run(.retry, from: m)
        #expect(again.state == .initializing)
        #expect(again.since == Self.ticket.joinedAt)
        #expect(again.attempt == 1)
        #expect(run(matched, from: m).state == .error)
    }

    @Test("the server could not create the game: the next search is a new one") func creationFailed() {
        let m = run(ok, .creationFailed)
        #expect(m.failure == .init(kind: .general, code: .internal))
        #expect(m.since == nil)
    }

    @Test("nobody found, then a game against the computer") func timeout() {
        let t = run(ok, .timeout(searched: 60_012))
        #expect(t.state == .timeout)
        #expect(t.searched == 60_012)
        #expect(run(.retry, from: t).state == .initializing)
        #expect(run(.retry, from: t).since == nil)
        let creating = run(.botStart, from: t)
        #expect(creating.state == .creating)
        let failed = run(.botFailed(retryAt: nil), from: creating)
        #expect(failed.failure == .init(kind: .botFailed(retryAt: nil), code: .internal))
        #expect(run(.retry, from: failed).state == .creating)
        #expect(run(.botStart, from: failed).state == .creating)
        #expect(run(ok, .botStart).state == .searching)
        let limited = run(.botFailed(retryAt: 123_000), from: creating)
        #expect(limited.failure == .init(kind: .botFailed(retryAt: 123_000), code: .rateLimited))
    }

    @Test("cancel works from every state but a match and a bot game") func cancel() {
        for from in [QueueModel(), run(ok), run(ok, .moved), run(ok, .timeout(searched: 1)), run(ok, .offline)] {
            let c = run(.cancel, from: from)
            #expect(c.state == .cancelling)
            #expect(c.cancelledFrom == from.state)
        }
        #expect(run(ok, matched, .cancel).state == .matched)
        #expect(run(ok, .timeout(searched: 1), .botStart, .cancel).state == .creating)
    }

    @Test("a match wins over cancelling, and counts once") func matchedOnce() {
        let m = run(ok, .cancel, matched)
        #expect(m.state == .matched)
        var other = Self.match
        other.gameRef = "other"
        #expect(run(.matched(other, now: T), from: m).match?.match.gameRef == Self.match.gameRef)
    }

    @Test("late messages change nothing") func late() {
        let t = run(ok, .timeout(searched: 6_000))
        for e in [ok, .status(Self.wide, merged: true), .moved, .unanswered, .restarting] { #expect(run(e, from: t) == t) }
    }

    @Test("the countdown runs on the server's clock") func countdown() throws {
        let m = try #require(run(ok, matched).match)
        #expect(m.total == 3_000)
        #expect(m.remaining(at: T) == 3_000)
        #expect(m.remaining(at: T + 2_100) == 900)
        #expect(m.remaining(at: T + 3_500) == 0)
    }

    @Test("stopped in the background: only the person starts a new search") func stopped() {
        let m = run(ok, .stopped)
        #expect(m.failure?.kind == .stopped)
        #expect(run(.retry, from: m).since == nil)
        #expect(run(ok, matched, .stopped).state == .matched)
    }
}
