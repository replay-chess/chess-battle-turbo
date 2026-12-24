import Foundation
import RCData
import Testing

/// A clock on which nothing takes time.
struct InstantClock: Clock {
    typealias Instant = ContinuousClock.Instant
    var now: Instant { .now }
    var minimumResolution: Duration { .zero }
    func sleep(until deadline: Instant, tolerance: Duration?) async throws {
        try Task.checkCancellation()
        await Task.yield()
    }
}

@MainActor
func eventually(_ what: String = "", sourceLocation: SourceLocation = #_sourceLocation, _ condition: @MainActor () -> Bool) async throws {
    for _ in 0..<2000 {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("did not happen in time \(what)", sourceLocation: sourceLocation)
}

enum Refs {
    static let loss = "cmuiis3aktoq8d299j90i4r67"
    static let running = "cmxf814kvxykm9wdry95a7m5q"
    static let queued = "cmvhevzu8q99ebvoyg9ts8oyg"
    static let failed = "cmt4oupo6mkyev37mimi4zi90"
    static let skipped = "cmp16ilxj7afsp2i6jwpytdlp"
    static let unrequested = "cmd2o9kwbldd38x6wwozhl8ak"
    static let clean = "cmzwltlt61g31kjd1t89541z3"
    static let partial = "cmmz91twhkzcnpmq8f8pm73i4"
}
