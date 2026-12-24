import Foundation
import Observation
import RCData

/// Creates sessions (07 §6). One key for each tap; the same key only for the same request that got no answer (§6.3).
@MainActor @Observable
final class SessionStarter {
    /// What is being started, for the spinner in its button.
    private(set) var running: NewSession?
    /// The server asked to wait.
    private(set) var pause: (text: String, end: Date)?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private var unanswered: (body: NewSession, key: String, at: ContinuousClock.Instant)?

    init(_ services: AppServices) { self.services = services }

    var isBusy: Bool { running != nil }
    var isPaused: Bool { pause.map { $0.end > .now } ?? false }

    /// The session, also kept on the device so that the runner opens at once and offline.
    func create(_ body: NewSession) async throws(APIError) -> TrainSession {
        running = body
        defer { running = nil }
        var key = String.idempotencyKey()
        if let last = unanswered, last.body == body, last.at.duration(to: .now) < .seconds(10) { key = last.key }
        do {
            return try await send(body, key: key)
        } catch {
            guard error.code == .idempotencyKeyReused else { throw error }
            return try await send(body, key: .idempotencyKey())
        }
    }

    private func send(_ body: NewSession, key: String) async throws(APIError) -> TrainSession {
        do {
            let session = try await services.api.value(.createSession(body, key: key))
            unanswered = nil
            await services.api.keep(session, as: .session(session.ref))
            services.analytics.capture("train_session_started", session.analytics(source: body.source))
            return session
        } catch {
            unanswered = error.code == .timeout ? (body, key, .now) : nil
            throw error
        }
    }

    /// For a button on a screen: says itself what went wrong. `words`: "Couldn’t start this session. Try again."
    func start(_ body: NewSession, words: String = "Couldn’t start this session. Try again.", say: (String) -> Void) async -> TrainSession? {
        guard running == nil, !isPaused else { return nil }
        do {
            let session = try await create(body)
            pause = nil
            return session
        } catch {
            if error.code == .rateLimited {
                let text = error.reason == "daily_puzzle_limit" ? "You’ve solved 400 puzzles today." : "Too many starts."
                pause = (text, Date.now.addingTimeInterval(Double((error.retryAfter ?? .seconds(60)).components.seconds)))
            } else if error.paywallReason == nil {
                say(SessionProblem(error)?.message ?? TrainText.failure(error, words))
            }
            return nil
        }
    }
}

extension NewSession {
    var source: String {
        switch self {
        case .daily(let source), .puzzles(let source, _, _), .weakness(_, _, _, let source), .openings(let source): source.rawValue
        case .bank(let source, _, _, _, _): source.rawValue
        case .practice: "practice"
        }
    }
}

extension TrainSession {
    /// Never refs or positions.
    func analytics(source: String) -> [String: JSONValue] {
        [
            "kind": .string(kind.rawValue), "source": .string(source), "theme": theme.map { .string($0.key) } ?? .null,
            "size": targetCount.map { .int(Int64($0)) } ?? .null, "items": .int(Int64(items.count)),
            "counts_toward_cap": .bool(countsTowardCap), "resumed": .bool(resumeIndex > 0), "widened": .bool(widened != nil),
        ]
    }
}

/// Why a session cannot be played, for a whole screen (07 §6.4).
struct SessionProblem: Hashable {
    enum Way: Hashable { case bank, train }
    var title: String
    var message: String
    var way: Way

    /// Nil for a failure that is about the connection or not known here.
    init?(_ error: APIError) {
        switch error.code {
        case .rateLimited where error.reason == "daily_puzzle_limit":
            self.init("That’s Today’s Puzzles", "You’ve solved 400 puzzles today. More tomorrow.", .bank)
        case .rateLimited:
            self.init("Take a Short Break", "You’ve started a lot of sessions this hour. Try again \(Self.when(error.retryAfter)).", .train)
        case .upstreamUnavailable where error.details?["kind"]?.stringValue == "disabled":
            self.init("Puzzles Are Taking a Break", "Puzzles are taking a break. Your Mistake Bank still works.", .bank)
        case .upstreamUnavailable:
            self.init("Puzzles Are Unavailable", "Puzzles are unavailable right now. Your Mistake Bank still works.", .bank)
        case .unavailable, .maintenance:
            self.init("Training Is Unavailable", "We couldn’t start this session. Try again shortly.", .train)
        case .notFound:
            self.init("This Session Is Gone", "Its position or game is no longer in your Mistake Bank.", .train)
        default: return nil
        }
    }

    private init(_ title: String, _ message: String, _ way: Way) { (self.title, self.message, self.way) = (title, message, way) }

    static func when(_ wait: Duration?) -> String {
        guard let seconds = wait?.components.seconds, seconds > 0 else { return "shortly" }
        return seconds <= 60 ? "in a minute" : "in \((seconds + 59) / 60) minutes"
    }
}
