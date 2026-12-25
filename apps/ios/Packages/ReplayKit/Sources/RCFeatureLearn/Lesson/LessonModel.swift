import Foundation
import RCChess
import RCData

/// What a member did in a lesson that the server may not know yet. Kept on the device: hints used on moves that are still
/// open, and the run itself while its events wait for a connection.
struct LessonMemory: Codable, Equatable {
    var contentVersion: Int
    /// Plies.
    var hinted: Set<Int> = []
    var lastPly: Int?
    var isCompleted = false
    var results: [Int: LessonResult] = [:]

    init(contentVersion: Int) { self.contentVersion = contentVersion }

    init(_ player: LessonPlayer) {
        contentVersion = player.script.contentVersion
        hinted = player.hinted
        isCompleted = player.phase == .done
        lastPly = isCompleted ? nil : player.ply
        results = player.results
    }

    static func file(_ slug: String) -> String { "lesson-\(slug)" }
}

/// A finished run, for the last page of the lesson.
struct LessonFinish: Equatable {
    /// Whose run it is.
    var person: String?
    var slug: String
    var source: LessonSource?
    var results: LessonResults
    /// The write that holds the end of the run.
    var writeID: String
    /// The server's answer.
    var saved: LessonSaved?
    /// The server will not take this run, for example of a lesson that is gone.
    var isRefused = false
    /// The lesson has another text on the server now.
    var isOutdated = false

    var stars: Int { LessonScore.stars(results) }
    /// On this device only, until there is a connection.
    var isWaiting: Bool { saved == nil && !isRefused }
}

/// The run that was finished last, for `.lessonComplete`. The server's answer may come after the player is gone.
@MainActor @Observable
final class FinishedLessons {
    static let shared = FinishedLessons()
    private(set) var last: LessonFinish?

    func finish(_ slug: String, of person: String?) -> LessonFinish? {
        last.flatMap { $0.slug == slug && $0.person == person ? $0 : nil }
    }

    func add(_ finish: LessonFinish) { last = finish }

    /// Waits for the answer to a run that is still on the device, until another run is finished.
    func follow(_ results: AsyncStream<QueuedWriteResult>, _ id: String) async {
        for await result in results {
            guard last?.writeID == id else { return }
            switch result {
            case .sent(id, let data):
                last?.saved = try? data.decode(LessonSaved.self)
                return
            case .refused(id, _):
                last?.isRefused = true
                return
            default: continue
            }
        }
    }
}

/// The lesson player: loads a lesson, runs it and sends what happened (docs/native/analysis/09 §5.7).
@MainActor @Observable
final class LessonModel {
    let slug: String
    let source: LessonSource?
    private(set) var lesson: LessonPayload?
    private(set) var player: LessonPlayer?
    private(set) var error: APIError?
    /// The end of the run is on its way.
    private(set) var isFinishing = false

    private let services: AppServices
    private let finished: FinishedLessons
    private var pace = LessonPace()
    /// Events that are in the queue, by their number.
    private var queued = 0
    /// Opening a lesson is not a start: nothing is sent before the member does something.
    private var hasActed = false
    private var ending: Task<LessonFinish, Never>?
    private var writes: Set<String> = []
    /// Writes go into the queue in the order they were made.
    private var chain: Task<Void, Never>?

    init(slug: String, source: LessonSource?, services: AppServices, finished: FinishedLessons = .shared) {
        self.slug = slug
        self.source = source
        self.services = services
        self.finished = finished
    }

    // MARK: Loading

    func load() async {
        guard player == nil else { return }
        error = nil
        do {
            open(try await services.api.value(.lesson(slug)))
        } catch {
            guard error.code != .cancelled else { return }
            // The whole lesson is on the device once it was opened, so it runs without a connection.
            if error.isTransient, let stored = await services.api.cached(.lesson(slug)) { return open(stored.value) }
            self.error = error
        }
    }

    func reload() async {
        player = nil
        lesson = nil
        await load()
    }

    private func open(_ detail: LessonDetail) {
        lesson = detail.lesson
        let script = Self.script(detail.lesson)
        player = LessonPlayer(
            script, runId: Self.newRun(), at: now, progress: Self.progress(detail.progress, memory: memory, isWaiting: hasUnsentRun))
        queued = 0
        hasActed = false
        ending = nil
        pace = LessonPace()
        services.sounds.prepare()
    }

    nonisolated static func script(_ lesson: LessonPayload) -> LessonScript {
        LessonScript(
            legend: lesson.legend.short, legendSide: lesson.legendColor, startPly: lesson.startPly, endPly: lesson.endPly,
            startFEN: lesson.startFen,
            steps: lesson.steps.map { step in
                LessonScript.Step(
                    ply: step.ply, san: step.san, uci: step.uci, fen: step.fen, narration: step.narration,
                    checkpoint: step.checkpoint.map {
                        LessonScript.Checkpoint(
                            prompt: $0.prompt, hint: $0.hint, correctText: $0.correctText, badge: LessonBadge(wire: $0.badge),
                            alsoAccept: $0.alsoAccept)
                    })
            }, intro: lesson.intro, outro: lesson.outro, contentVersion: lesson.contentVersion)
    }

    /// Where the member stopped: what the server knows, with the hints of this device. While a run still waits to be sent,
    /// the device knows more than the server.
    static func progress(_ run: LessonRun?, memory: LessonMemory?, isWaiting: Bool) -> LessonPlayer.Progress? {
        if isWaiting, let memory {
            return LessonPlayer.Progress(
                isCompleted: memory.isCompleted, lastPly: memory.lastPly, contentVersion: memory.contentVersion, results: memory.results,
                hinted: memory.hinted)
        }
        guard let run, run.status == .inProgress || run.status == .completed else { return nil }
        let known = run.checkpoints.compactMap { ply, result in Int(ply).flatMap { ply in LessonResult(result).map { (ply, $0) } } }
        return LessonPlayer.Progress(
            isCompleted: run.status == .completed, lastPly: run.lastPly, contentVersion: run.contentVersion,
            results: Dictionary(known) { a, _ in a },
            hinted: memory.flatMap { $0.contentVersion == run.contentVersion ? $0.hinted : nil } ?? [])
    }

    private static func newRun() -> String { UUID().uuidString.lowercased() }

    // MARK: The person's actions

    func togglePlay() {
        guard let player else { return }
        act { player.isPlaying ? $0.pause() : $0.play() }
    }

    func next() { act { [now] in $0.next(at: now) } }
    func previous() { act { $0.previous() } }

    func showHint() {
        services.haptics.play(.select)
        act { $0.showHint() }
    }

    func showMove() { act { [now] in $0.showMove(at: now) } }

    func play(_ uci: String) {
        guard let move = UCIMove(uci) else { return }
        act { [now] in $0.play(move, at: now) }
        if case .wrong = player?.phase {
            services.sounds.play(.illegal)
            services.haptics.play(.answerWrong)
        }
    }

    func changeSpeed() {
        guard var player else { return }
        player.speed = player.speed.next
        self.player = player
        services.haptics.play(.valueStep)
        services.analytics.capture("learn_lesson_speed_changed", ["lesson": .string(slug), "speed": .string(player.speed.label)])
    }

    /// The lesson runs on by itself: how long until the next move.
    func wait() -> Duration? {
        guard let player else { return nil }
        return pace.wait(for: player, at: now).map { .milliseconds($0) }
    }

    func tick() {
        pace.ticked(at: now)
        change { [now] in $0.tick(at: now) }
    }

    /// The app goes to the background: the lesson waits, and what happened is safe.
    func leave() {
        if player?.isPlaying == true { change { $0.pause() } }
        keep()
    }

    private func act(_ change: (inout LessonPlayer) -> Void) {
        hasActed = true
        self.change(change)
    }

    private func change(_ change: (inout LessonPlayer) -> Void) {
        guard var player else { return }
        let before = player
        change(&player)
        self.player = player
        guard player != before else { return }
        if player.ply == before.ply + 1, let san = player.script.step(player.ply)?.san {
            services.sounds.play(.of(san: san))
            services.haptics.play(player.results.count > before.results.count ? .answerCorrect : .of(san: san))
        }
        remember()
        if player.phase == .done, before.phase != .done {
            services.haptics.play(.achievement)
            finish()
        } else if player.results.count > before.results.count {
            keep()
        }
    }

    // MARK: Saving

    /// Time that does not jump and stands still while the device sleeps.
    private var now: Milliseconds { Milliseconds(ProcessInfo.processInfo.systemUptime * 1000) }

    private var person: String? { services.session.me?.user.ref }
    private var memory: LessonMemory? { person.flatMap { services.files.read(LessonMemory.self, LessonMemory.file(slug), of: $0) } }

    private var hasUnsentRun: Bool { services.writes.pending.contains { $0.path.contains("/lessons/\(slug)/") } }

    private func remember() {
        guard hasActed, let person, let player else { return }
        try? services.files.write(LessonMemory(player), LessonMemory.file(slug), of: person)
    }

    /// Puts everything that happened into the durable queue.
    func keep() {
        let batches = pendingWrites()
        guard !batches.isEmpty else { return }
        chain = Task { [services, chain] in
            await chain?.value
            for write in batches { try? await services.writes.enqueue(write) }
        }
        watch()
    }

    /// The events since the last time, at most 20 in one write.
    private func pendingWrites() -> [QueuedWrite] {
        guard hasActed, let player, let run = UUID(uuidString: player.runId) else { return [] }
        var result: [QueuedWrite] = []
        while queued < player.events.count {
            let events = player.batch(after: queued).compactMap(LessonEvent.init)
            queued = min(queued + 20, player.events.count)
            let update = LessonProgressUpdate(runId: run, events: events, from: source)
            if let write = try? QueuedWrite(id: "lesson/\(player.runId)/\(queued)", .saveLesson(slug, update), at: services.clock.now) {
                result.append(write)
                writes.insert(write.id)
            }
        }
        return result
    }

    private func finish() {
        guard let player else { return }
        let batches = pendingWrites()
        var finish = LessonFinish(person: person, slug: slug, source: source, results: player.results, writeID: batches.last?.id ?? "", saved: nil)
        ending = Task { [services, chain, finished] in
            await chain?.value
            for write in batches.dropLast() { try? await services.writes.enqueue(write) }
            if let last = batches.last {
                let later = services.writes.results()
                do {
                    switch try await services.writes.deliver(last) {
                    case .sent(_, let data): finish.saved = try? data.decode(LessonSaved.self)
                    case .refused(_, let error):
                        finish.isRefused = true
                        finish.isOutdated = error.code == .conflict
                    case nil: Task { await finished.follow(later, last.id) }
                    }
                } catch {
                    // Not even the device could keep it.
                    finish.isRefused = true
                }
            }
            if !finish.isOutdated { finished.add(finish) }
            return finish
        }
        watch()
    }

    /// "Finish Lesson": waits for the server, but not longer than three seconds. Nil when the lesson has changed on the
    /// server: it starts again.
    func end() async -> LessonFinish? {
        guard let ending else { return nil }
        isFinishing = true
        defer { isFinishing = false }
        let finish = await ending.value
        return finish.isOutdated || self.ending != ending ? nil : finish
    }

    @ObservationIgnored private var watcher: Task<Void, Never>?
    /// The lesson changed on the server while the member was in it.
    private(set) var wasUpdated = false

    /// Listens for a refusal of this run.
    private func watch() {
        guard watcher == nil else { return }
        let results = services.writes.results()
        watcher = Task { [weak self] in
            for await result in results {
                guard let self else { return }
                guard case .refused(let id, let error) = result, self.writes.contains(id), error.code == .conflict else { continue }
                for id in self.writes { await self.services.writes.remove(id) }
                self.writes = []
                if let person = self.person { self.services.files.remove(LessonMemory.file(self.slug), of: person) }
                self.wasUpdated = true
            }
        }
    }

    func reloadAfterUpdate() async {
        wasUpdated = false
        await reload()
    }

    func stop() {
        leave()
        watcher?.cancel()
        watcher = nil
    }
}

extension LessonResult {
    init?(_ wire: CheckpointResult) {
        switch wire {
        case .firstTry: self = .firstTry
        case .afterWrong: self = .afterWrong
        case .hint: self = .hint
        case .shown: self = .shown
        case .unknown: return nil
        }
    }

    var wire: CheckpointResult {
        switch self {
        case .firstTry: .firstTry
        case .afterWrong: .afterWrong
        case .hint: .hint
        case .shown: .shown
        }
    }
}

extension LessonEvent {
    init(_ event: LessonPlayer.Event) {
        switch event.kind {
        case .start(let resume, let version): self = .start(seq: event.sequence, resume: resume, contentVersion: version)
        case .checkpoint(let ply, let result): self = .checkpoint(seq: event.sequence, ply: ply, result: result.wire)
        case .position(let ply): self = .position(seq: event.sequence, ply: ply)
        case .complete(let hints, let shown, let firstTry, let duration):
            self = .complete(seq: event.sequence, hints: hints, shown: shown, firstTry: firstTry, durationMs: duration)
        }
    }
}

/// The words around the player.
enum LessonWords {
    /// "Opera Game"
    static func short(_ title: String) -> String { title.hasPrefix("The ") ? String(title.dropFirst(4)) : title }

    /// "Opera Game · 1 / 3"
    static func bar(_ lesson: LessonPayload, _ challenge: LessonPlayer.Challenge) -> String {
        challenge.parts.isEmpty ? short(lesson.title) : "\(short(lesson.title)) · \(challenge.number) / \(challenge.parts.count)"
    }

    /// "Morphy · Paris 1858"
    static func game(_ lesson: LessonPayload) -> String {
        let event = lesson.event.trimmed
        let when = event.contains(String(lesson.year)) ? event : LearnText.line([event]) + (event.isEmpty ? "" : " ") + String(lesson.year)
        return LearnText.line([lesson.legend.short, when])
    }

    /// "17.Rd8# · 1–0": under the last board.
    static func ending(_ lesson: LessonPayload) -> String {
        guard let last = lesson.steps.last else { return "" }
        let move = GameText.numbered(last.san, ply: last.ply)
        return last.san.hasSuffix("#") ? "\(move) · \(last.ply % 2 == 1 ? "1–0" : "0–1")" : move
    }

    /// "Final position: Rd8 is checkmate."
    static func finalBoard(_ lesson: LessonPayload) -> String {
        guard let last = lesson.steps.last else { return "Final position" }
        return last.san.hasSuffix("#") ? "Final position: \(last.san.dropLast()) is checkmate." : "Final position, after \(last.san)."
    }
}
