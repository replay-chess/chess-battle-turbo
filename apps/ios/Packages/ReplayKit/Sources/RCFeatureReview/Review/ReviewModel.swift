import Foundation
import Observation
import RCChess
import RCData
import RCDesign
import RCRealtime

/// One review: the game, the grades as they arrive, the move on the board, and the walk through the key moments.
@MainActor @Observable
final class ReviewModel {
    enum Phase: Equatable {
        case loading
        case ready
        /// Not the person's game, or no game at all.
        case missing
        case locked(PaywallReason)
        case failed(APIError)
    }

    struct Writing: Equatable {
        var done: Int
        /// 0: not known yet.
        var of: Int
    }

    struct Failure: Equatable {
        /// Nil: the analysis did not start.
        var failedAtPly: Int?
        var retryable: Bool
        var retryAt: Date?
    }

    /// Where the analysis stands.
    enum Stage: Equatable {
        /// Nobody asked for it, and this person cannot.
        case notReviewed
        case queued(etaSec: Int?)
        case running
        /// All moves are graded; the coach looks for the moments.
        case writing(Writing)
        case failed(retryable: Bool, retryAt: Date?)
        case skipped
        case done

        var isWorking: Bool {
            switch self {
            case .queued, .running, .writing: true
            case .notReviewed, .failed, .skipped, .done: false
            }
        }
    }

    let link: ReviewLink
    private(set) var phase = Phase.loading
    private(set) var review: GameReview?
    private(set) var line: GameLine?
    private(set) var grades: GameGrades?
    /// The ply on the board; -1 is the start.
    private(set) var ply = -1
    /// The person has stepped: the board stays where it is when new grades arrive.
    private(set) var hasStepped = false
    private(set) var isStale = false
    private(set) var isRetrying = false
    var isFlipped = false
    /// Open while the person looks for the better moves.
    private(set) var walk: MomentWalk?
    /// Shown once by the view.
    var toast: RCToast?

    private(set) var failure: Failure?
    private var writing: Writing?
    private var etaSec: Int?
    private let services: AppServices
    private let api: any APIClientProtocol
    private let clock: any Clock<Duration>
    /// Something about this game was heard since the last look.
    private var heard = false
    private var nextGapRead = 0
    private var hasRequested = false
    private var opensMoment: Int?

    init(_ link: ReviewLink, services: AppServices, clock: any Clock<Duration> = ContinuousClock()) {
        self.link = link
        self.services = services
        self.clock = clock
        api = services.api
        opensMoment = link.moment
    }

    var ref: String { link.ref }
    var canWrite: Bool { services.session.isMember }
    /// Those this build can show.
    var moments: [ReviewMoment] { (review?.review?.moments ?? []).filter { KeyMoment($0) != nil } }
    var orientation: Side {
        let side = review?.you ?? .white
        return isFlipped ? side.opposite : side
    }

    var stage: Stage? {
        guard let review else { return nil }
        switch review.status {
        case .done: return .done
        case .skipped: return .skipped
        case .failed:
            return .failed(retryable: failure?.retryable ?? true, retryAt: failure?.retryAt)
        case .running: return writing.map(Stage.writing) ?? .running
        case .queued: return .queued(etaSec: etaSec ?? review.analysis?.queue?.etaSec)
        case .none, .unknown: return canWrite ? .queued(etaSec: nil) : .notReviewed
        }
    }

    var progress: ReviewText.Progress {
        let analysis = review?.analysis
        return ReviewText.Progress(
            gradedPlies: analysis?.gradedPlies ?? 0, totalPlies: analysis?.totalPlies ?? line?.moves.count ?? 0,
            writing: writing.map { ($0.done, $0.of) })
    }

    // MARK: Loading

    func appeared() async {
        guard review == nil else { return }
        if let stored = await api.cached(.review(ref)) { take(stored.value) }
        await load()
    }

    func load() async {
        do {
            let fresh = try await api.value(.review(ref).reloading())
            isStale = false
            take(fresh)
            await requestIfNeeded()
        } catch {
            guard error.code != .cancelled else { return }
            if let reason = error.paywallReason, review == nil {
                phase = .locked(reason)
            } else if review != nil {
                isStale = true
            } else {
                phase = [.notFound, .forbidden].contains(error.code) ? .missing : .failed(error)
            }
        }
    }

    private func take(_ fresh: GameReview) {
        let isFirst = review == nil
        if fresh.status != .running { writing = nil }
        etaSec = nil
        review = fresh
        if isFirst || line?.moves.count != fresh.moves.split(separator: " ").count { line = fresh.line }
        grades = fresh.analysis?.grades
        failure = fresh.analysis?.failure.map { Failure(failedAtPly: $0.failedAtPly, retryable: $0.retryable, retryAt: $0.retryAt) }
        nextGapRead = 0
        phase = line == nil ? .failed(APIError(code: .contractMismatch)) : .ready
        if isFirst {
            let last = (line?.moves.count ?? 0) - 1
            ply = line?.clamped(link.ply ?? last) ?? -1
            hasStepped = link.ply != nil
        }
        if fresh.status == .done, let index = opensMoment {
            opensMoment = nil
            openMoment(index)
        }
    }

    /// Opening an unreviewed game asks for its analysis.
    private func requestIfNeeded() async {
        guard canWrite, !hasRequested, let review else { return }
        let isOld = review.status == .done && (review.analysis?.version ?? 1) < 1
        guard review.status == .none || isOld else { return }
        hasRequested = true
        do {
            let queued = try await api.value(.analyse(ref, reason: isOld ? .regrade : .opened))
            guard !isOld else { return }
            self.review?.status = queued.status == .none ? .queued : queued.status
            etaSec = queued.etaSec
        } catch {
            guard !isOld else { return }
            switch error.code {
            case .conflict: self.review?.status = .skipped
            case .gone: failForGood()
            case .cancelled: hasRequested = false
            default:
                failToStart()
                toast = RCToast(ReviewCopy.cannotStart, kind: .error, action: .init("Retry") { [weak self] in self?.retry() })
            }
        }
    }

    private func failForGood() {
        review?.status = .failed
        failure = Failure(failedAtPly: grades?.gradedPlies, retryable: false)
    }

    /// The request did not arrive: "Retry Analysis" is there, and nothing pretends to work.
    private func failToStart() {
        review?.status = .failed
        failure = Failure(retryable: true)
        hasRequested = false
    }

    func retry() {
        guard canWrite, !isRetrying, let before = review else { return }
        isRetrying = true
        writing = nil
        let failure = failure
        review?.status = .queued
        self.failure = nil
        Task {
            defer { isRetrying = false }
            do throws(APIError) {
                let isNew = before.analysis == nil
                if isNew {
                    etaSec = try await api.value(.analyse(ref)).etaSec
                } else {
                    etaSec = try await api.value(.retryAnalysis(ref)).etaSec
                }
            } catch {
                switch error.code {
                case .conflict: break  // It runs already.
                case .gone: failForGood()
                default:
                    review = before
                    self.failure = failure
                    toast = RCToast(ReviewCopy.retryFailed, kind: .error)
                }
            }
        }
    }

    // MARK: While the analysis runs

    func take(_ event: RealtimeEvent) {
        if event.name == RealtimeEvent.resync {
            if stage != .done { Task { await load() } }
            return
        }
        guard let change = AnalysisEvent(event), change.ref == ref, let review else { return }
        heard = true
        switch change.kind {
        case .queued(_, let eta):
            guard review.status != .done, review.status != .running else { return }
            self.review?.status = .queued
            etaSec = eta
        case .progress(let progress): merge(progress)
        case .writing(let at, let of):
            guard review.status != .done else { return }
            self.review?.status = .running
            writing = Writing(done: at ?? 0, of: of ?? 0)
        case .failed(let failed):
            guard review.status != .done else { return }
            self.review?.status = .failed
            writing = nil
            failure = Failure(failedAtPly: failed.failedAtPly, retryable: failed.retryable)
            // It knows when the next automatic try is.
            Task { await load() }
        case .done, .text: Task { await load() }
        }
    }

    private func merge(_ progress: AnalysisEvent.Progress) {
        guard let review, review.status != .done, review.status != .skipped else { return }
        let update = GameGrades.Update(
            from: progress.from, gradedPlies: progress.gradedPlies, totalPlies: progress.totalPlies, evals: progress.evals,
            best: progress.best, judgements: progress.j)
        guard let grades = grades ?? emptyGrades(total: progress.totalPlies) else { return }
        switch grades.merging(update) {
        case .stale: break
        case .updated(let next):
            self.grades = next
            self.review?.status = .running
            writing = nil
            if review.analysis != nil { self.review?.analysis?.take(next) }
        case .gap:
            // Moves are missing: read the review again, but not with every message.
            self.review?.status = .running
            guard progress.gradedPlies >= nextGapRead else { return }
            nextGapRead = Self.checkpoint(after: progress.gradedPlies, of: progress.totalPlies)
            Task { await load() }
        }
        if review.analysis == nil { Task { await load() } }
    }

    private func emptyGrades(total: Int) -> GameGrades? { GameGrades(gradedPlies: 0, totalPlies: total, evals: [], best: "", judgements: "") }

    /// Where the server saves a running analysis: every 10 to 40 plies.
    nonisolated static func checkpoint(after graded: Int, of total: Int) -> Int {
        let spacing = min(40, max(10, (total + 6) / 7))
        return (graded / spacing + 1) * spacing
    }

    /// Seconds without the socket at which the server is asked instead, the first 3 are patience.
    nonisolated static let offlineChecks: Set<Int> = {
        var times: Set<Int> = [5, 9, 17]
        var next = 32
        while next <= 183 {
            times.insert(next)
            next += 15
        }
        return times
    }()
    nonisolated static let silence = 45

    /// Runs while the analysis works and the screen is open: asks the server when the events do not come.
    func poll(isLive: @MainActor () -> Bool) async {
        var (offline, quiet) = (0, 0)
        while stage?.isWorking == true {
            do { try await clock.sleep(for: .seconds(1)) } catch { return }
            if isLive() {
                offline = 0
                quiet = heard ? 0 : quiet + 1
                heard = false
                if quiet >= Self.silence {
                    quiet = 0
                    await check()
                }
            } else {
                quiet = 0
                offline += 1
                if Self.offlineChecks.contains(offline) { await check() }
            }
        }
    }

    private func check() async {
        guard let status = try? await api.value(.reviewStatus(ref)), let review else { return }
        let now = status.analysis
        if now.status.isOpen, now.gradedPlies <= (grades?.gradedPlies ?? 0) {
            self.review?.status = now.status
            etaSec = now.etaSec
        } else if now.status != .none || review.status != .none {
            await load()
        }
    }

    /// Back in front: what happened meanwhile.
    func resumed() async {
        if phase == .ready, stage != .done || isStale { await load() }
    }

    // MARK: The board

    func show(_ next: Int) {
        guard let line else { return }
        let next = line.clamped(next)
        hasStepped = true
        guard next != ply else { return }
        ply = next
    }

    func step(_ by: Int) {
        let before = ply
        show(ply + by)
        if ply != before { services.haptics.play(.select) }
    }

    /// White's chance to win on the board, and the score for the viewer. Nil: not graded yet.
    var evaluation: Evaluation? {
        grades?.evaluation(at: walk?.run.evaluatedPosition ?? ply + 1)
    }

    /// "19.Qd2", its grade and why.
    struct MoveLine: Equatable {
        var move: String
        var judgement: Judgement?
        var label: String
        var reason: String?
    }

    var moveLine: MoveLine? {
        guard let line, line.moves.indices.contains(ply) else { return nil }
        guard let judgement = grades?.judgement(of: ply) else {
            let text = ReviewCopy.ungraded(stage)
            return MoveLine(move: line.text(of: ply), label: text.label, reason: text.reason)
        }
        return MoveLine(
            move: line.text(of: ply), judgement: judgement, label: "\(judgement.label).", reason: ReviewText.reason(line, grades, ply: ply))
    }

    // MARK: Moments

    /// "Start Review": the first moment, or where the last visit stopped.
    func startReview() {
        guard let progress = review?.review?.progress else { return }
        openMoment(MomentRun.start(saved: progress.momentIndex, isCompleted: progress.completedAt != nil, count: moments.count))
    }

    func openMoment(_ index: Int) {
        guard let review, let line, !moments.isEmpty else { return }
        walk = MomentWalk(review, in: line, at: min(max(index, 0), moments.count - 1), services: services) { [weak self] ply, result, attempts in
            self?.settle(ply, result, attempts)
        }
    }

    func leaveMoments() {
        guard let walk else { return }
        ply = walk.run.moment.ply
        hasStepped = true
        walk.flushSoon()
        self.walk = nil
    }

    /// Back to the moment before; from the first one to the summary.
    func previousMoment() {
        guard let walk else { return }
        if walk.index > 0 { walk.go(to: walk.index - 1) } else { leaveMoments() }
    }

    /// The first answer of a moment is part of the review from now on.
    private func settle(_ ply: Int, _ result: MomentRun.Result, _ attempts: Int) {
        guard let index = review?.review?.moments.firstIndex(where: { $0.ply == ply }), review?.review?.moments[index].result == nil else { return }
        review?.review?.moments[index].result = MomentResult(rawValue: result.rawValue)
        review?.review?.moments[index].attempts = attempts
    }

    // MARK: Ways out

    /// The coach is for members, after the analysis.
    var canAskCoach: Bool { services.session.flag("coach") && canWrite && stage == .done }

    /// The coach's board shows the position before a ply. A move with an error is explained.
    var coachLink: CoachLink {
        if let moment = walk?.run.moment { return CoachLink(gameRef: ref, ply: moment.ply, explain: true, from: .moment) }
        let isError = grades?.judgement(of: ply).map { [.inaccuracy, .mistake, .miss, .blunder].contains($0) } ?? false
        return CoachLink(gameRef: ref, ply: isError ? ply : max(0, ply + 1), explain: isError, from: .summary)
    }

    func pgn() async throws(APIError) -> Data { try await api.data(.reviewPGN(ref)).value }
}
