import Foundation
import Testing
import os

@testable import RCData

/// Answers one endpoint from a list, the last one again and again.
private final class ListAPI: APIClientProtocol {
    typealias Reply = Result<MeBadges, APIError>
    private let state: OSAllocatedUnfairLock<(replies: [Reply], asked: Int, stored: MeBadges?)>

    init(_ replies: [Reply], stored: MeBadges? = nil) { state = OSAllocatedUnfairLock(initialState: (replies, 0, stored)) }
    var asked: Int { state.withLock { $0.asked } }

    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        let reply = state.withLock { s in
            s.asked += 1
            return s.replies.count > 1 ? s.replies.removeFirst() : s.replies[0]
        }
        return APIResponse(value: try reply.get() as! Value)
    }
    func cached<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async -> APIResponse<Value>? {
        state.withLock { $0.stored }.map { APIResponse(value: $0 as! Value, isCached: true) }
    }
    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { throw APIError(code: .unavailable) }
    func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> { AsyncThrowingStream { $0.finish() } }
}

@MainActor
@Suite("A screen's data")
struct ScreenLoadTests {
    private let one = MeBadges(bankDue: 1, trainDot: true)
    private let two = MeBadges(bankDue: 2, trainDot: true)

    @Test("the copy on the device stays when the connection is gone")
    func offline() async {
        let load = ScreenLoad(ListAPI([.failure(APIError(code: .offline))], stored: one)) { .badges() }
        await load.appeared()
        #expect(load.value == one)
        #expect(load.isOffline)
        #expect(LoadFailure(load, "your badges") == nil)
    }

    @Test("a failed refresh keeps what is shown, and a good answer clears the error")
    func refresh() async {
        let load = ScreenLoad(ListAPI([.success(one), .failure(APIError(code: .internal, status: 500)), .success(two)])) { .badges() }
        await load.load()
        await load.load(fresh: true)
        #expect(load.value == one)
        #expect(load.error?.code == .internal)
        await load.load(fresh: true)
        #expect(load.value == two)
        #expect(load.error == nil && load.failures == 0 && !load.isLoading)
    }

    @Test("a screen out of view waits with its load until it is back")
    func hidden() async {
        let api = ListAPI([.success(one)])
        let load = ScreenLoad(api) { .badges() }
        await load.appeared()
        load.disappeared()
        load.changed()
        await Task.yield()
        #expect(api.asked == 1)
        await load.appeared()
        #expect(api.asked == 2)
    }

    @Test("many events in a row are one load now")
    func events() async throws {
        let api = ListAPI([.success(one)])
        let load = ScreenLoad(api) { .badges() }
        await load.appeared()
        for _ in 0..<5 { load.changed() }
        while api.asked < 2 { try await Task.sleep(for: .milliseconds(1)) }
        for _ in 0..<5 { load.changed() }
        try await Task.sleep(for: .milliseconds(20))
        #expect(api.asked == 2)
    }

    @Test("the words of a first load that failed")
    func words() {
        func words(_ code: APIErrorCode, status: Int? = nil, _ failures: Int = 1) -> LoadFailure {
            LoadFailure(APIError(code: code, status: status, requestID: "abcdefgh1234"), object: "your home page", failures: failures)
        }
        #expect(words(.internal, status: 500).title == "Couldn’t load your home page")
        #expect(words(.internal, status: 500).message == "Trying again usually fixes it.")
        #expect(words(.internal, status: 500, 2).message == "Still not working. We’ve been notified and are looking at it.\nEvent ID abcdefgh")
        #expect(words(.forbidden, status: 403, 2).message.hasPrefix("Still not working. Try again in a minute."))
        #expect(words(.timeout, 2).message.hasPrefix("Still too slow."))
        #expect(words(.offline).title == "Needs a connection")
        #expect(LoadFailure(APIError(code: .rateLimited, retryAfter: .seconds(30)), object: "x").wait == .seconds(30))
    }

    @Test("no reason of the paywall names a price or the website", arguments: PaywallReason.allCases)
    func gate(reason: PaywallReason) {
        let gate = MemberGate(reason, offer: "The coach plans your training.", keep: "training")
        let text = [gate.title, gate.message, gate.button].joined(separator: " ")
        #expect(!text.contains("$") && !text.lowercased().contains("web") && !gate.button.isEmpty)
    }
}
