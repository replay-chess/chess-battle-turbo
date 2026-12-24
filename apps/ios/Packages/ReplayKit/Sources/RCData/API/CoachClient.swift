import Foundation

/// Asks the AI coach and reads its answer as it is written (docs/native/analysis/08 §13.4 to §13.6).
///
///     for try await event in coach.ask(question) { model.apply(event) }
///
/// A stream ends normally only after `.done` or `.failed`. Before the first event it throws what the server said (402,
/// 409 `in_flight`, 429 …); after it, a lost connection throws a connectivity error: read `coachMessage(ref)` then.
/// Cancel the reader to leave; call `stop` first when the person pressed Stop.
public struct CoachClient: Sendable {
    typealias Events = AsyncThrowingStream<ServerSentEvent, any Error>

    /// No answer after this long: the same question goes out once more, and the first answer counts.
    static let secondAttemptAfter = Duration.seconds(4)
    static let retryAfter = Duration.seconds(1)

    private let api: any APIClientProtocol
    private let clock: any Clock<Duration>

    public init(api: any APIClientProtocol, clock: any Clock<Duration> = ContinuousClock()) {
        self.api = api
        self.clock = clock
    }

    public func ask(_ question: CoachQuestion) -> AsyncThrowingStream<CoachStreamEvent, any Error> { read(.askCoach(question)) }

    /// Writes a stopped, failed or fallback answer again. 409 `already_completed`: read the message instead.
    public func retry(_ messageRef: String) -> AsyncThrowingStream<CoachStreamEvent, any Error> { read(.retryCoach(messageRef)) }

    /// Ends the answer on the server; the open stream then finishes with `.done` within two seconds. `id` is the coach
    /// message's ref, or the question's `clientId` while there was no event yet.
    public func stop(_ id: String) async { _ = try? await api.send(.stopCoach(id)) }

    private func read(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<CoachStreamEvent, any Error> {
        AsyncThrowingStream { reader in
            let task = Task {
                do {
                    var isSecondTry = false
                    while true {
                        var hasEvents = false
                        do {
                            for try await raw in try await open(request) {
                                hasEvents = true
                                guard let event = try CoachStreamEvent(raw) else { continue }
                                reader.yield(event)
                                if event.isTerminal { return reader.finish() }
                            }
                            // The body ended without a last event.
                            throw APIError(code: .network)
                        } catch {
                            let error = APIError(error)
                            guard !hasEvents, !isSecondTry, error.isTransient, error.code != .maintenance else { throw error }
                            isSecondTry = true
                            try await clock.sleep(for: Self.retryAfter)
                        }
                    }
                } catch {
                    reader.finish(throwing: APIError(error))
                }
            }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    private enum Arrival {
        case answer(Result<Events, APIError>)
        case late
    }

    /// Asks, and asks once more when no headers came. The slower answer is read to its end and thrown away: closing it
    /// could stop the answer that both connections share.
    private func open(_ request: APIRequest<ServerSentEvent>) async throws -> Events {
        let (arrivals, arrive) = AsyncStream<Arrival>.makeStream()
        var attempts: [Task<Void, Never>] = []
        func start() {
            attempts.append(
                Task { [api] in
                    do { arrive.yield(.answer(.success(try await api.openEvents(request)))) } catch { arrive.yield(.answer(.failure(APIError(error)))) }
                })
        }
        start()
        let timer = Task { [clock] in
            try await clock.sleep(for: Self.secondAttemptAfter)
            arrive.yield(.late)
        }
        defer { timer.cancel() }

        var pending = 1
        var failure: APIError?
        for await arrival in arrivals {
            switch arrival {
            case .late:
                pending += 1
                start()
            case .answer(.success(let events)):
                if pending > 1 {
                    Task.detached {
                        for await case .answer(let slower) in arrivals {
                            if let rest = try? slower.get() { do { for try await _ in rest {} } catch {} }
                            break
                        }
                    }
                }
                return events
            case .answer(.failure(let error)):
                pending -= 1
                failure = failure ?? error
                if pending == 0 { throw error }
            }
        }
        // The reader left.
        for attempt in attempts { attempt.cancel() }
        throw failure ?? APIError(code: .cancelled)
    }
}
