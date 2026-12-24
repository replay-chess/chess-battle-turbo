import RCData

/// The events that tell how a game's analysis goes (`packages/contracts/src/socket/analysis.ts`).
struct AnalysisEvent: Equatable {
    struct Done: Decodable, Equatable {
        var accuracy: Int?
        var momentsCount: Int
        var headline: String?
        var isClean: Bool
    }

    struct Progress: Decodable, Equatable {
        var from: Int
        var gradedPlies: Int
        var totalPlies: Int
        var evals: [Int]
        var best: String
        var j: String
    }

    struct Failed: Decodable, Equatable {
        var gradedPlies: Int
        var totalPlies: Int
        var failedAtPly: Int
        var retryable: Bool
        var code: AnalysisFailure
    }

    enum Kind: Equatable {
        case queued(position: Int, etaSec: Int)
        case progress(Progress)
        /// The coach's part has started: searches done, and their number when it is known.
        case writing(at: Int?, of: Int?)
        case done(Done)
        case failed(Failed)
        /// The coach's words were replaced by better ones.
        case text
    }

    static let names: Set<String> = [
        "analysis:queued", "analysis:progress", "analysis:writing", "analysis:done", "analysis:failed", "review:text_ready",
    ]

    var ref: String
    var kind: Kind

    /// Nil for other events and for a shape this build cannot read.
    init?(_ event: RealtimeEvent) {
        let payload = event.payload
        guard let ref = payload["gameRef"]?.stringValue else { return nil }
        self.ref = ref
        func read<T: Decodable>(_ type: T.Type) -> T? { try? payload.decode(type) }
        switch event.name {
        case "analysis:queued":
            kind = .queued(position: payload["position"]?.intValue ?? 0, etaSec: payload["etaSec"]?.intValue ?? 0)
        case "analysis:progress":
            guard let progress = read(Progress.self) else { return nil }
            kind = .progress(progress)
        case "analysis:writing": kind = .writing(at: payload["at"]?.intValue, of: payload["of"]?.intValue)
        case "analysis:done":
            guard let done = read(Done.self) else { return nil }
            kind = .done(done)
        case "analysis:failed":
            guard let failed = read(Failed.self) else { return nil }
            kind = .failed(failed)
        case "review:text_ready": kind = .text
        default: return nil
        }
    }
}
