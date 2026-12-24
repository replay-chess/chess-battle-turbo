import Foundation
import Testing

@testable import RCData

@Suite("Event streams")
struct EventStreamTests {
    func parse(_ pieces: [String]) -> [ServerSentEvent] {
        var parser = EventStreamParser()
        return pieces.flatMap { parser.append(Data($0.utf8)) }
    }

    @Test("fields, comments, several data lines and all three line ends")
    func fields() {
        #expect(parse(["event: meta\nid: 3\ndata: {\"a\":1}\n\n"]) == [ServerSentEvent(event: "meta", data: #"{"a":1}"#, id: "3")])
        #expect(parse(["event:x\r\ndata:1\r\ndata: 2\r\n\r\n"]) == [ServerSentEvent(event: "x", data: "1\n2")])
        #expect(parse(["event: x\rdata: 1\r\rdata: 2\r\r"]).map(\.data) == ["1", "2"])
        #expect(parse(["data: 1\n\n"]) == [ServerSentEvent(event: "message", data: "1")])
        #expect(parse([": ping\n\nevent: ping\n\n"]).filter { !$0.data.isEmpty } == [])
        // An event that the end of the stream cut is not an event.
        #expect(parse(["event: done\ndata: {}\n"]) == [])
    }

    @Test("pieces can be cut anywhere, also inside a letter")
    func pieces() {
        let text = Data("event: delta\r\ndata: {\"d\":\"Züge ♞\"}\r\n\r\nevent: done\r\ndata: {}\r\n\r\n".utf8)
        for size in 1...text.count {
            var parser = EventStreamParser()
            var events: [ServerSentEvent] = []
            for start in stride(from: 0, to: text.count, by: size) { events += parser.append(text[start..<min(start + size, text.count)]) }
            #expect(events.map(\.event) == ["delta", "done"], "pieces of \(size)")
            #expect(events.first?.data == #"{"d":"Züge ♞"}"#)
        }
    }

    @Test("a stream that is silent for 25 seconds is dead, a ping keeps it alive")
    @MainActor func silence() async throws {
        let clock = TestClock()
        let server = StubTransport(clock: clock, replies: [
            .events([(.zero, "event: a\ndata: 1\n\n"), (.seconds(20), ": ping\n\n"), (.seconds(20), "event: b\ndata: 2\n\n"), (.seconds(500), "")])
        ])
        let api = client(server, clock: clock)
        let result = Task { () -> ([String], APIErrorCode?) in
            var seen: [String] = []
            do {
                for try await event in try await api.openEvents(APIRequest(.post, "/api/x", body: EmptyBody(), cache: .none)) { seen.append(event.event) }
                return (seen, nil)
            } catch { return (seen, (error as? APIError)?.code) }
        }
        for step in [20, 5, 15, 10, 25] {
            // The next piece and the watch.
            #expect(await until { clock.sleeping == 2 })
            await settle()
            clock.advance(by: .seconds(step))
        }
        let (seen, code) = await result.value
        #expect(seen == ["a", "b"])
        #expect(code == .timeout)
    }
}

@Suite("Coach")
struct CoachClientTests {
    static let start = """
        event: meta
        data: {"threadRef":"cm3ekb078sasg1xhekwd7hu77","userMessageRef":"cmwh6scdc6uartuez5sqau5wa","coachMessageRef":"cmrn08jyffltln1453af9ue8f","model":"llm","replay":false}

        event: sentence
        data: {"i":0,"text":"Take the bishop.","verified":true,"checks":[]}

        event: from_the_future
        data: {"x":1}


        """
    static let end = """
        event: done
        data: {"verified":true,"counted":true,"truncated":false,"stopped":false}


        """
    static let whole = StubTransport.Reply.events([(.zero, start), (.zero, end)])

    func question(_ text: String = "What should I train?") -> CoachQuestion { CoachQuestion(scope: .general, kind: .typed, question: text) }

    func collect(
        _ transport: any HTTPTransport, auth: any AuthProviding = StubAuth(), clock: any Clock<Duration> = ContinuousClock(),
        _ question: CoachQuestion? = nil
    ) async -> ([CoachStreamEvent], APIError?) {
        var events: [CoachStreamEvent] = []
        let coach = CoachClient(api: client(transport, auth: auth, clock: clock), clock: clock)
        do {
            for try await event in coach.ask(question ?? self.question()) { events.append(event) }
            return (events, nil)
        } catch { return (events, error as? APIError) }
    }

    func text(_ events: [CoachStreamEvent]) -> [String] {
        events.compactMap { if case .sentence(let sentence) = $0 { sentence.text } else { nil } }
    }

    func ids(_ server: StubTransport) throws -> [String?] {
        try server.requests.map { try JSONDecoder().decode(JSONValue.self, from: #require($0.httpBody))["clientId"]?.stringValue }
    }

    @Test("a whole answer")
    func whole() async throws {
        let server = StubTransport(replies: [Self.whole])
        let (events, error) = await collect(server)
        #expect(error == nil)
        #expect(text(events) == ["Take the bishop."])
        #expect(events.count == 3)
        #expect(events.last?.isTerminal == true)
        #expect(server.requests.count == 1)
        #expect(server.requests[0].value(forHTTPHeaderField: "Accept") == "text/event-stream")
        #expect(try ids(server)[0]?.wholeMatch(of: /[0-9a-f-]{36}/) != nil)
    }

    @Test("an answer that ends without its last event is a lost connection, and is not asked again by itself", arguments: [true, false])
    func cut(_ cutsOff: Bool) async {
        let server = StubTransport(replies: [.events([(.zero, Self.start)], cutsOff: cutsOff)])
        let (events, error) = await collect(server)
        #expect(text(events) == ["Take the bishop."])
        #expect(error?.code == .network)
        #expect(server.requests.count == 1)
    }

    @Test("a question that never got through is sent once more after a second, with the same id")
    func again() async throws {
        let clock = TestClock()
        let server = StubTransport(replies: [.fails(.networkConnectionLost), Self.whole])
        let answer = Task { await collect(server, clock: clock) }
        while server.requests.count < 1 || !clock.asked.contains(.seconds(1)) { await settle() }
        clock.advance(by: .seconds(1))
        let (events, error) = await answer.value
        #expect(error == nil)
        #expect(text(events) == ["Take the bishop."])
        let sent = try ids(server)
        #expect(sent.count == 2)
        #expect(sent[0] == sent[1])

        let broken = StubTransport(replies: [.fails(.networkConnectionLost)])
        #expect(await collect(broken).1?.code == .network)
        #expect(broken.requests.count == 2)
    }

    @Test("no answer after four seconds: the question goes out again and the first answer counts")
    func slow() async throws {
        let clock = TestClock()
        let server = StubTransport(clock: clock) { _, number in
            if number == 0 { try await clock.sleep(for: .seconds(60)) }
            return Self.whole
        }
        let answer = Task { await collect(server, clock: clock) }
        while server.requests.count < 1 || !clock.asked.contains(.seconds(4)) { await settle() }
        clock.advance(by: .seconds(4))
        let (events, error) = await answer.value
        #expect(error == nil)
        #expect(text(events) == ["Take the bishop."])
        #expect(server.requests.count == 2)
    }

    @Test(
        "a refusal is an error of the API and is not repeated",
        arguments: [(402, "subscription_required"), (429, "coach_limit"), (403, "game_in_progress"), (409, "already_completed")])
    func refusals(_ status: Int, _ code: String) async {
        let server = StubTransport(replies: [.error(status, code)])
        let (events, error) = await collect(server)
        #expect(events.isEmpty)
        #expect(error?.status == status)
        #expect(error?.code == APIErrorCode(rawValue: code))
        #expect(server.requests.count == 1)
    }

    @Test("the recorded streams", arguments: ["What now?", "test cut", "test error", "test fallback", "test last-answer", "test retraction"])
    func recorded(_ question: String) async throws {
        let transport = try FixtureTransport(scenario: "member-default", speed: 1000)
        let (events, error) = await collect(transport, auth: FixtureAuth(transport.person), self.question(question))
        guard case .meta? = events.first else { return #expect(Bool(false), "no meta") }
        switch question {
        case "test cut":
            #expect(error?.code == .network)
            #expect(events.last?.isTerminal == false)
        case "test error":
            #expect(error == nil)
            guard case .failed? = events.last else { return #expect(Bool(false), "no failure") }
        default:
            #expect(error == nil)
            guard case .done? = events.last else { return #expect(Bool(false), "no end") }
        }
        if question == "test retraction" { #expect(events.contains { if case .retract = $0 { true } else { false } }) }
        if question == "test fallback" { #expect(events.contains { if case .fallback = $0 { true } else { false } }) }
        #expect(transport.misses.isEmpty)
    }

    @Test("stop is told to the server")
    func stop() async {
        let server = StubTransport(replies: [.json("{}", status: 204)])
        await CoachClient(api: client(server)).stop("cmrn08jyffltln1453af9ue8f")
        #expect(server.lines == ["POST /api/coach/messages/cmrn08jyffltln1453af9ue8f/stop"])
    }
}
