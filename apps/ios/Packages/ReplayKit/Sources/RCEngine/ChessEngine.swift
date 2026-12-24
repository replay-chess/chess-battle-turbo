import Foundation
import RCChess
import os

/// The app's chess engine, for bot games, hints and Practice. Make one and share it.
///
/// It starts with the first search and works on its own thread, one search after the other. A search never takes much
/// longer than 3 seconds. An engine that does not react is left alone and replaced, and the memory is given back a
/// minute after the last user left.
public actor ChessEngine: EngineProtocol {
    struct Limits: Sendable {
        /// Time for the engine to start.
        var start = Duration.seconds(8)
        /// After this long the search ends with the best moves so far.
        var search = Duration.seconds(3)
        /// An engine that has not answered this long after a stop is given up.
        var answerAfterStop = Duration.seconds(5)
        /// Without a user the engine stays in memory this long.
        var idle = Duration.seconds(60)
    }

    /// One engine with its thread.
    private struct Worker {
        let core: any EngineCore
        let thread: DispatchQueue
    }

    private let limits: Limits
    private let makeCore: @Sendable () -> (any EngineCore)?
    private var worker: Worker?
    /// Another game begins: clear the hash before the next search.
    private var startsNewGame = false
    private var isBusy = false
    private var turns: [CheckedContinuation<Void, Never>] = []
    private var freeing: Task<Void, Never>?
    private nonisolated let running = OSAllocatedUnfairLock<Run?>(initialState: nil)
    private nonisolated let users = OSAllocatedUnfairLock(initialState: 0)

    public init() { self.init(limits: Limits()) { ChalCore() } }

    init(limits: Limits, makeCore: @escaping @Sendable () -> (any EngineCore)?) {
        self.limits = limits
        self.makeCore = makeCore
    }

    public func newGame() { startsNewGame = true }

    public nonisolated func stop() { running.withLock { $0 }?.stop() }

    /// - Throws: `EngineError.unavailable` when the engine does not start, `.timedOut` when it had to be replaced,
    ///   `CancellationError` when the task was cancelled.
    public func search(_ search: EngineSearch) async throws -> [EngineLine] {
        guard (1...4).contains(search.multiPV), (search.nodes ?? 0) > 0 || (search.moveTime ?? .zero) > .zero else {
            throw EngineError.invalidArgument
        }
        await waitForTurn()
        defer { endTurn() }
        try Task.checkCancellation()
        let worker = try await startedWorker()
        let run = Run(worker.core, answerAfterStop: limits.answerAfterStop)
        running.withLock { $0 = run }
        worker.thread.async { [core = worker.core, startsNewGame] in
            if startsNewGame { core.newGame() }
            run.answer.give(Result { try core.search(search) })
        }
        startsNewGame = false
        let deadline = Task { [limit = limits.search] in
            try await Task.sleep(for: limit)
            run.stop()
        }
        let result = await withTaskCancellationHandler {
            await run.answer.value()
        } onCancel: {
            run.stop()
        }
        deadline.cancel()
        running.withLock { $0 = nil }
        if case .failure(EngineError.timedOut) = result { self.worker = nil }
        try Task.checkCancellation()
        return try result.get()
    }

    private func startedWorker() async throws(EngineError) -> Worker {
        if let worker { return worker }
        let thread = DispatchQueue(label: "chess-engine", qos: .userInitiated)
        let started = FirstAnswer<(any EngineCore)?>()
        thread.async { [makeCore] in started.give(makeCore()) }
        let deadline = Task { [limit = limits.start] in
            try await Task.sleep(for: limit)
            started.give(nil)
        }
        let core = await started.value()
        deadline.cancel()
        guard let core else { throw .unavailable }
        let worker = Worker(core: core, thread: thread)
        self.worker = worker
        return worker
    }

    // MARK: One search at a time

    private func waitForTurn() async {
        if isBusy { return await withCheckedContinuation { turns.append($0) } }
        isBusy = true
    }

    private func endTurn() {
        if !turns.isEmpty { return turns.removeFirst().resume() }
        isBusy = false
        freeWhenIdle()
    }

    // MARK: Memory

    public nonisolated func lease() -> EngineLease {
        users.withLock { $0 += 1 }
        return EngineLease { [weak self] in
            guard let self else { return }
            users.withLock { $0 -= 1 }
            Task { await self.freeWhenIdle() }
        }
    }

    private var isIdle: Bool { !isBusy && users.withLock { $0 } == 0 }

    private func freeWhenIdle() {
        freeing?.cancel()
        guard isIdle, worker != nil else { return }
        freeing = Task { [weak self, limit = limits.idle] in
            try? await Task.sleep(for: limit)
            guard !Task.isCancelled else { return }
            await self?.freeIfIdle()
        }
    }

    private func freeIfIdle() { if isIdle { worker = nil } }

    /// For tests: an engine is in memory.
    var hasWorker: Bool { worker != nil }
}

/// One search on the engine's thread, seen from outside.
private final class Run: Sendable {
    let answer = FirstAnswer<Result<[EngineLine], any Error>>()
    private let core: any EngineCore
    private let answerAfterStop: Duration
    private let isStopping = OSAllocatedUnfairLock(initialState: false)

    init(_ core: any EngineCore, answerAfterStop: Duration) {
        self.core = core
        self.answerAfterStop = answerAfterStop
    }

    /// Ends the search. A stop is lost when the search has not begun yet, so it is sent again until the answer is
    /// there.
    func stop() {
        let isFirst = isStopping.withLock { stopping in
            defer { stopping = true }
            return !stopping
        }
        guard isFirst else { return }
        Task { [self] in
            let end = ContinuousClock.now + answerAfterStop
            // Sent only while the answer is missing: it must not end the next search.
            while answer.whileMissing({ core.stop() }) {
                if ContinuousClock.now >= end { answer.give(.failure(EngineError.timedOut)) }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
    }
}

/// A value from a thread that cannot be interrupted, or from a deadline: the first one counts. One reader.
private final class FirstAnswer<Value: Sendable>: Sendable {
    private struct State {
        var value: Value?
        var reader: CheckedContinuation<Value, Never>?
    }
    private let state = OSAllocatedUnfairLock(initialState: State())

    func give(_ value: Value) {
        let reader = state.withLock { state -> CheckedContinuation<Value, Never>? in
            guard state.value == nil else { return nil }
            state.value = value
            defer { state.reader = nil }
            return state.reader
        }
        reader?.resume(returning: value)
    }

    func value() async -> Value {
        await withCheckedContinuation { reader in
            let value = state.withLock { state -> Value? in
                if state.value == nil { state.reader = reader }
                return state.value
            }
            if let value { reader.resume(returning: value) }
        }
    }

    /// Runs `body` when there is no value yet, before any value can come. Returns whether it ran.
    func whileMissing(_ body: @Sendable () -> Void) -> Bool {
        state.withLock { state in
            guard state.value == nil else { return false }
            body()
            return true
        }
    }
}
