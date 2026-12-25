import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

/// A conversation with the coach: about one game, or in general.
@MainActor @Observable
final class CoachModel {
    enum Phase: Equatable {
        case loading
        /// Nothing goes to the coach before the person allowed it (ARCHITECTURE R16, R33).
        case needsPermission
        case ready
        /// The analysis is not done.
        case notReady
        /// General: no analysed game yet.
        case noGames
        case missing
        case locked(PaywallReason)
        case failed(APIError)
    }

    /// A note above the composer that goes away by itself or with the next question.
    enum Notice: Equatable {
        case illegalMove, inFlight, gone
        /// Too many questions in a minute.
        case burst(until: Date)
    }

    let link: CoachLink
    private(set) var phase = Phase.loading
    private(set) var context: CoachContext?
    /// Older conversations, then those of this visit.
    private(set) var turns: [CoachTurn] = []
    private(set) var quota: CoachQuota?
    /// The turn whose answer is being written.
    private(set) var active: String?
    private(set) var isStopping = false
    var notice: Notice?
    /// The move of the what-if question, until "Back to Position".
    private(set) var whatIf: BoardMove?
    /// The answer whose arrows are on the board.
    private(set) var shown: String?
    private(set) var isLoadingOlder = false
    private(set) var isMoving = false
    private(set) var isExplainOpen: Bool
    var draft = "" { didSet { if draft != oldValue { saveDraft() } } }

    private let services: AppServices
    private let api: any APIClientProtocol
    private let client: CoachClient
    private let clock: any Clock<Duration>
    private var ply: Int?
    private var cursor: String?
    private var thread: String?
    /// General: the game on the board, for a what-if question.
    private var boardGame: String?
    private var answering: Task<Void, Never>?
    private var recovery: Task<Void, Never>?
    private var saving: Task<Void, Never>?
    private var pendingFallback: CoachFallback?
    private var hasAskedLink = false

    init(_ link: CoachLink, services: AppServices, clock: any Clock<Duration> = ContinuousClock()) {
        self.link = link
        self.services = services
        self.clock = clock
        api = services.api
        client = CoachClient(api: services.api, clock: clock)
        ply = link.ply
        isExplainOpen = link.explain
    }

    var isGeneral: Bool { link.gameRef == nil }
    var view: CoachPlyView? { context?.plyView }
    var maxQuestion: Int { context?.limits.questionMaxChars ?? CoachLink.maxQuestion }
    var isPaused: Bool { quota.map { [.reached, .ended].contains($0.state) && $0.resetsAt > services.clock.now } ?? false }
    var hasOlder: Bool { cursor != nil }

    /// No answer is being written and nothing forbids a question. (Being offline is the view's to know.)
    var canAsk: Bool {
        guard phase == .ready, active == nil, !isPaused, !isMoving, notice != .gone else { return false }
        if case .burst(let until) = notice, until > services.clock.now { return false }
        return true
    }

    var question: String { CoachText.clean(draft) }
    var canSend: Bool { canAsk && !question.isEmpty && question.count <= maxQuestion }

    /// The card that offers the explanation of the move the person came from.
    var explain: CoachPlyView.Explain? { isExplainOpen ? view?.explain : nil }

    // MARK: Loading

    func load() async {
        // Who cannot ask is not asked for a permission either.
        if let me = services.session.me, !me.entitlement.member { return phase = .locked(me.entitlement.paywallReason) }
        guard await isAllowed() else { return phase = .needsPermission }
        if phase == .needsPermission { phase = .loading }
        do {
            take(try await api.value(request.reloading()))
        } catch {
            guard error.code != .cancelled else { return }
            if error.reason == Self.permissionReason { return phase = .needsPermission }
            if let reason = error.paywallReason { return phase = .locked(reason) }
            if context != nil { return }
            phase = error.code == .notFound || error.code == .forbidden ? .missing : .failed(error)
        }
    }

    /// The person may have allowed it on another device, and the preferences may still be on their way.
    private func isAllowed() async -> Bool {
        let known = services.prefs.value.ai
        guard !known.isAllowed, known.permission == .unset else { return known.isAllowed }
        await services.prefs.refresh(ifOlderThan: nil)
        return services.prefs.value.ai.isAllowed
    }

    private static let permissionReason = "ai_permission_required"

    private var request: APIRequest<CoachContext> {
        link.gameRef.map { .coachContext(game: $0, ply: ply, explain: isExplainOpen) } ?? .generalCoachContext(ply: ply)
    }

    private func take(_ fresh: CoachContext) {
        let isFirst = context == nil
        context = fresh
        quota = fresh.quota
        thread = fresh.thread?.ref ?? thread
        ply = fresh.plyView?.ply ?? ply
        // What was asked during this visit stays as it is, also when the server has it by now.
        let live = turns.filter { $0.ask != nil }
        let known = Set(live.flatMap { [$0.userRef, $0.answer?.ref].compactMap(\.self) })
        turns = CoachTurn.turns(fresh.messages.filter { !known.contains($0.ref) }) + live
        cursor = fresh.nextCursor
        let status = fresh.analysis.status
        if isGeneral, fresh.plyView == nil {
            phase = status == .none || status == .unknown ? .noGames : .notReady
        } else {
            phase = status == .done && fresh.plyView != nil ? .ready : .notReady
        }
        guard phase == .ready else { return }
        if isFirst {
            draft = savedDraft() ?? ""
            if let asked = link.question, !hasAskedLink {
                hasAskedLink = true
                ask(.typed, asked)
            }
        }
        // An answer that another device or the last visit began.
        if active == nil, recovery == nil, let open = turns.last, open.answer?.isWorking == true { recover(open.id) }
        if isGeneral, boardGame == nil { Task { await findBoardGame() } }
    }

    /// The server does not say which game the general board shows: it is the newest analysed one.
    private func findBoardGame() async {
        guard let shown = context?.latestGame, let page = try? await api.value(.myGames(GamesFilter())) else { return }
        guard let game = page.first(where: { $0.analysisStatus == .done }), game.opponent.name == shown.opponentName else { return }
        boardGame = game.ref
    }

    func loadOlder() async {
        guard let thread, let cursor, !isLoadingOlder else { return }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        guard let page = try? await api.value(.olderCoachMessages(thread: thread, before: cursor)) else { return }
        let known = Set(turns.flatMap { [$0.id, $0.answer?.ref].compactMap(\.self) })
        turns = CoachTurn.turns(page.items.filter { !known.contains($0.ref) }) + turns
        self.cursor = page.nextCursor
    }

    func allow() {
        services.prefs.update { $0.ai.permission = .allowed }
        // The server has to know before the first question.
        services.prefs.retrySync()
        phase = .loading
    }

    /// Waits while "Allow" is on its way to the server.
    private func permissionSaved() async {
        for _ in 0..<80 where services.prefs.sync == .saving && !Task.isCancelled { try? await clock.sleep(for: .milliseconds(250)) }
    }

    func decline() { services.prefs.update { $0.ai.permission = .declined } }

    // MARK: Asking

    func send() {
        guard canSend else { return }
        let text = question
        draft = ""
        ask(.typed, text)
    }

    func ask(_ suggestion: CoachSuggestion) { ask(.chip, suggestion.label, chipKey: suggestion.key) }

    func askExplanation() {
        guard let explain else { return }
        ask(.explain, explain.question)
    }

    /// A move on the coach's board asks "What if Nd5?"
    func play(_ move: BoardMove) {
        guard canAsk, canAskWhatIf, let fen = view?.position.fen, var chess = try? Chess(fen: fen), let played = chess.play(move) else { return }
        whatIf = move
        shown = nil
        ask(.whatif, "What if \(played.san)?", whatIf: played.uci)
    }

    var canAskWhatIf: Bool { !isGeneral || boardGame != nil }

    func backToPosition() { whatIf = nil }

    private func ask(_ kind: CoachQuestion.Kind, _ text: String, chipKey: String? = nil, whatIf uci: String? = nil) {
        guard canAsk else { return }
        let text = String(CoachText.clean(text).prefix(maxQuestion))
        guard !text.isEmpty else { return }
        let game = isGeneral ? (kind == .whatif ? boardGame : nil) : link.gameRef
        let body = CoachQuestion(
            scope: isGeneral ? .general : .game, threadRef: thread, gameRef: game, ply: game == nil ? nil : view?.ply, kind: kind, chipKey: chipKey,
            question: text, whatIfUci: uci)
        if kind != .whatif { whatIf = nil }
        if kind == .explain { isExplainOpen = false }
        turns.append(CoachTurn(id: body.clientId, question: text, ask: body, answer: CoachAnswer(ply: game == nil ? nil : view?.ply, state: .thinking(nil))))
        services.analytics.capture("coach_question_asked", ["kind": .string(kind.rawValue), "scope": .string(body.scope.rawValue)])
        begin(body.clientId)
    }

    private func begin(_ id: String) {
        notice = nil
        recovery?.cancel()
        recovery = nil
        active = id
        isStopping = false
        pendingFallback = nil
        answering = Task { await answer(id) }
    }

    /// "Try Again"
    func retry(_ id: String) {
        guard canAsk, let index = turns.firstIndex(where: { $0.id == id }), turns[index].answer?.canRetry == true else { return }
        turns[index].answer = CoachAnswer(ref: turns[index].answer?.ref, ply: turns[index].answer?.ply, state: .thinking(nil))
        begin(id)
    }

    private func answer(_ id: String) async {
        let waitsUntil = services.clock.now.addingTimeInterval(100)
        var refusals = 0
        await permissionSaved()
        while active == id, let turn = turns.first(where: { $0.id == id }) {
            let stream: AsyncThrowingStream<CoachStreamEvent, any Error>
            if let ref = turn.answer?.ref { stream = client.retry(ref) } else if let ask = turn.ask { stream = client.ask(ask) } else { break }
            do {
                for try await event in stream {
                    guard active == id else { return }
                    if notice == .inFlight { notice = nil }
                    try apply(event, to: id)
                }
                break
            } catch {
                guard active == id, !Task.isCancelled else { return }
                let error = error as? APIError ?? APIError(code: .internal)
                if error.reason == Self.permissionReason, services.prefs.value.ai.isAllowed, refusals < 2 {
                    // "Allow" was pressed a moment ago and the server does not know it yet. A refused question counts for the
                    // limit of questions in a minute, so there are not many tries.
                    refusals += 1
                    services.prefs.retrySync()
                    try? await clock.sleep(for: .seconds(1))
                    await permissionSaved()
                    continue
                }
                if error.code == .inFlight, services.clock.now < waitsUntil {
                    // The same question again: it is counted once.
                    notice = .inFlight
                    try? await clock.sleep(for: error.retryAfter ?? .seconds(2))
                    continue
                }
                failed(id, error)
                break
            }
        }
        if active == id { active = nil }
        isStopping = false
    }

    private func update(_ id: String, _ change: (inout CoachAnswer) -> Void) {
        guard let index = turns.firstIndex(where: { $0.id == id }), var answer = turns[index].answer else { return }
        change(&answer)
        turns[index].answer = answer
    }

    private func apply(_ event: CoachStreamEvent, to id: String) throws(APIError) {
        switch event {
        case .meta(let meta):
            thread = meta.threadRef
            if let index = turns.firstIndex(where: { $0.id == id }) { turns[index].userRef = meta.userMessageRef }
            update(id) {
                $0.ref = meta.coachMessageRef
                $0.isReplay = meta.replay
            }
        case .status(let status):
            update(id) {
                switch status.phase {
                case .rechecking: $0.state = .rechecking
                case .writing: if !$0.sentences.isEmpty { $0.state = .writing }
                case .thinking, .engine, .unknown: $0.state = .thinking(status.label)
                }
            }
        case .sentence(let sentence):
            let held = turns.first { $0.id == id }?.answer?.sentences.count
            // A sentence is missing: what follows would not read right.
            guard held == sentence.i else { throw APIError(code: .network) }
            guard sentence.verified else { return }
            update(id) {
                $0.sentences.append(.init(text: sentence.text, checks: sentence.checks))
                $0.state = .writing
            }
        case .annotation(let annotation, _): update(id) { $0.merge(annotation) }
        case .retract(let retract):
            update(id) {
                $0.sentences.removeSubrange(min(max(0, retract.fromIndex), $0.sentences.count)...)
                $0.state = .rechecking
            }
        case .fallback(let fallback): pendingFallback = fallback
        case .quota(let quota): self.quota = quota
        case .done(let done):
            update(id) {
                $0.isVerified = done.verified
                $0.state = done.stopped ? .stopped : pendingFallback.map(CoachAnswer.State.fallback) ?? .complete
            }
        case .failed(let failure):
            update(id) {
                $0.isRetryable = failure.retryable
                $0.state = .failed(CoachAnswer.couldNotAnswer)
            }
        }
    }

    /// Nothing came, or the answer broke off.
    private func failed(_ id: String, _ error: APIError) {
        let answer = turns.first { $0.id == id }?.answer
        if error.isConnectivity || error.isTransient, answer?.ref != nil {
            update(id) { $0.state = .failed($0.sentences.isEmpty ? CoachAnswer.couldNotAnswer : CoachAnswer.connectionLost) }
            return recover(id)
        }
        if error.reason == Self.permissionReason {
            takeBack(id)
            return phase = .needsPermission
        }
        if let reason = error.paywallReason {
            takeBack(id)
            return phase = .locked(reason)
        }
        switch error.code {
        case .rateLimited:
            takeBack(id)
            notice = .burst(until: services.clock.now.addingTimeInterval(Double((error.retryAfter ?? .seconds(60)).components.seconds)))
        case .fairUseLimit:
            takeBack(id)
            Task { await load() }
        case .illegalMoves, .illegalPosition:
            takeBack(id)
            whatIf = nil
            notice = .illegalMove
        case .notFound:
            takeBack(id)
            notice = .gone
        case .conflict where error.reason == "analysis_not_done":
            takeBack(id)
            Task { await load() }
        case .conflict where error.reason == "not_retryable":
            update(id) {
                $0.isRetryable = false
                $0.state = .failed(CoachAnswer.couldNotAnswer)
            }
        case .conflict where answer?.ref != nil:
            // "already_completed": the answer is there.
            update(id) { $0.state = .failed(CoachAnswer.couldNotAnswer) }
            recover(id)
        default: update(id) { $0.state = .failed(CoachAnswer.couldNotAnswer) }
        }
    }

    /// The question was not taken: it goes back to where it came from.
    private func takeBack(_ id: String) {
        guard let index = turns.firstIndex(where: { $0.id == id }) else { return }
        let turn = turns[index]
        if turn.ask?.kind == .typed, draft.isEmpty { draft = turn.question ?? "" }
        if turn.ask?.kind == .explain { isExplainOpen = true }
        if turn.ask?.kind == .whatif { whatIf = nil }
        turns.remove(at: index)
    }

    /// Reads the answer that the server has by now. It closes a dead one after ninety seconds.
    private func recover(_ id: String) {
        guard let ref = turns.first(where: { $0.id == id })?.answer?.ref else { return }
        recovery?.cancel()
        recovery = Task {
            for _ in 0..<30 {
                if let message = try? await api.value(.coachMessage(ref)) {
                    guard !Task.isCancelled else { return }
                    switch message.status {
                    case .complete, .fallback, .aborted: update(id) { $0 = CoachAnswer(message) }
                    case .failed, .unknown: break
                    case .streaming:
                        try? await clock.sleep(for: .seconds(3))
                        continue
                    }
                    break
                }
                try? await clock.sleep(for: .seconds(3))
                if Task.isCancelled { return }
            }
            if turns.first(where: { $0.id == id })?.answer?.isWorking == true { update(id) { $0.state = .failed(CoachAnswer.couldNotAnswer) } }
            recovery = nil
        }
    }

    /// "Stop": the checked sentences stay.
    func stop() {
        guard let id = active, !isStopping else { return }
        isStopping = true
        let target = turns.first { $0.id == id }?.answer?.ref ?? id
        Task {
            await client.stop(target)
            // The stream ends by itself with what was stopped. If not, it is closed.
            try? await clock.sleep(for: .seconds(2))
            guard active == id else { return }
            active = nil
            isStopping = false
            answering?.cancel()
            update(id) { $0.state = .stopped }
        }
    }

    /// The person leaves: an answer nobody waits for ends.
    func leave() {
        recovery?.cancel()
        saving?.cancel()
        storeDraft()
        guard let id = active else { return }
        let target = turns.first { $0.id == id }?.answer?.ref ?? id
        active = nil
        answering?.cancel()
        Task { [client] in await client.stop(target) }
    }

    /// Back in front. A stream that broke meanwhile recovers by itself; limits and the analysis may have changed.
    func resumed() async {
        guard active == nil, phase != .needsPermission else { return }
        await load()
    }

    /// The limit is over, or a minute has passed.
    func unlock() async {
        if case .burst(let until) = notice, until <= services.clock.now { notice = nil }
        if quota.map({ [.reached, .ended].contains($0.state) && $0.resetsAt <= services.clock.now }) == true { await load() }
    }

    func take(_ event: RealtimeEvent) async {
        guard phase == .notReady || event.name == RealtimeEvent.resync, active == nil else { return }
        if let ref = event.payload["gameRef"]?.stringValue, let mine = link.gameRef, ref != mine { return }
        await load()
    }

    // MARK: The board

    /// What an answer can draw on the board that is shown.
    func drawing(of answer: CoachAnswer) -> CoachAnnotation? {
        guard let view, answer.ply == nil || answer.ply == view.ply else { return nil }
        return answer.ply == nil ? nil : CoachDrawing.drawable(answer, on: view.position.fen)
    }

    /// The answer is about another position of this game.
    func isElsewhere(_ answer: CoachAnswer) -> Bool {
        guard !isGeneral, let ply = answer.ply, let view else { return false }
        return ply != view.ply
    }

    func toggleDrawing(_ id: String) {
        shown = shown == id ? nil : id
        whatIf = nil
    }

    /// "Go to This Position"
    func open(_ answer: CoachAnswer, in id: String) async {
        guard let next = answer.ply, active == nil else { return }
        isMoving = true
        defer { isMoving = false }
        ply = next
        isExplainOpen = false
        whatIf = nil
        await load()
        shown = drawing(of: answer) == nil ? nil : id
    }

    var board: BoardModel? {
        guard let view else { return nil }
        let position = view.position
        var model = BoardModel(fen: position.fen, orientation: position.orient, transition: .review)
        if let last = position.lastMove { model.lastMove = UCIMove("\(last.from)\(last.to)") }
        if let chess = try? Chess(fen: position.fen) {
            if chess.isCheck { model.check = chess.king(chess.turn) }
            if canAsk, canAskWhatIf { model.input = .move(chess.turn, chess.boardTargets) }
        }
        if let whatIf { model.arrows.append(BoardArrow(from: whatIf.from, to: whatIf.to, paint: .standard)) }
        if let shown, let answer = turns.first(where: { $0.id == shown })?.answer, let drawing = drawing(of: answer) {
            for arrow in drawing.arrows {
                guard let from = Square(arrow.from), let to = Square(arrow.to) else { continue }
                model.arrows.append(BoardArrow(from: from, to: to, paint: arrow.tone.paint))
            }
            for name in drawing.squares { if let square = Square(name) { model.highlights[square] = .yellow } }
        }
        return model
    }

    /// "Position after 18…Bg3, White to move. Play a move to ask what if."
    var boardLabel: String {
        guard let label = view?.position.label else { return "Coach’s board" }
        let parts = label.components(separatedBy: " · ")
        let place = "Position " + parts[0].prefix(1).lowercased() + parts[0].dropFirst()
        return "\(([place] + parts.dropFirst()).joined(separator: ", "))." + (canAsk && canAskWhatIf ? " Play a move to ask what if." : "")
    }

    // MARK: The draft

    private var draftFile: String { "coach-draft-\(link.gameRef ?? "general")" }
    private func savedDraft() -> String? { services.session.me.flatMap { services.files.read(String.self, draftFile, of: $0.user.ref) } }

    private func saveDraft() {
        saving?.cancel()
        saving = Task {
            try? await clock.sleep(for: .milliseconds(300))
            if !Task.isCancelled { storeDraft() }
        }
    }

    private func storeDraft() {
        guard let ref = services.session.me?.user.ref, context != nil else { return }
        if draft.isEmpty {
            services.files.remove(draftFile, of: ref)
        } else {
            try? services.files.write(String(draft.prefix(2 * maxQuestion)), draftFile, of: ref)
        }
    }
}

extension CoachAnnotation.Arrow.Tone {
    var paint: BoardArrow.Paint {
        switch self {
        case .best: .line(.pv1)
        case .second: .line(.pv2)
        case .bad: .color(RCColor.Values.bad.light)
        case .neutral, .unknown: .standard
        }
    }
}
