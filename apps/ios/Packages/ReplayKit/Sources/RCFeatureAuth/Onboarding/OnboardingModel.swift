import Foundation
import Observation
import RCData

/// The set-up from "Welcome" to "You’re Set" (ON1 to ON8, docs/native/analysis/11 §3).
@MainActor @Observable
final class OnboardingModel {
    enum Work: Hashable { case saving, skipping, lookingUp, lichess, linking, unlinking }

    enum Lookup: Hashable {
        case none
        /// "Continue" without a name.
        case missing, wrongFormat
        case found(AccountLookup)
        case notFound(String)
        /// Until this time of the server's clock.
        case limited(until: Double)
        case linkedElsewhere, unreachable, offline
        case other(String)
    }

    /// "Is this you?"
    struct Candidate: Hashable {
        enum Recent: Hashable { case loading, games([AccountPreview.Game]), unavailable }
        var provider: ChessProvider
        var account: AccountLookup?
        var recent = Recent.loading
        var problem: String?
        var limitedUntil: Double?
    }

    enum Waiting: Hashable {
        /// Somebody has to agree first.
        case approval
        /// Paid, and the server has not said yes yet.
        case server
    }

    /// How long a tap waits for the server, and when a failed save is tried again.
    struct Pace: Sendable {
        var patience = Duration.milliseconds(1500)
        var retries: [Duration] = [.seconds(1), .seconds(3), .seconds(9)]
        var checks: [Duration] = [.seconds(2), .seconds(4), .seconds(8), .seconds(16), .seconds(30)]
        var importChecks = (first: Duration.seconds(3), firstCount: 10, later: Duration.seconds(10))
        static let atOnce = Pace(patience: .seconds(5), retries: [.zero, .zero], checks: [.zero], importChecks: (.zero, 0, .seconds(60)))
    }

    private(set) var step: OnboardingStep
    private(set) var work: Work?
    /// One sentence at the bottom of the screen.
    var notice: String?

    // Accounts
    var username = "" { didSet { if username != oldValue, lookup != .none { lookup = .none } } }
    private(set) var lookup = Lookup.none
    private(set) var lichessProblem: String?
    private(set) var candidate: Candidate?
    /// "Not Me": the field is empty and takes the cursor.
    private(set) var asksForName = false
    /// The seconds of a limit count down on the screen.
    private(set) var tick = 0

    // Level, goals, plan
    var band: RatingBand?
    private(set) var suggestion: BandSuggestion?
    var goals: Set<OnboardingGoal>
    var minutes: Int
    var plan = StorePlan.monthly { didSet { planProblem = nil } }
    private(set) var planProblem: String?
    private(set) var waiting: Waiting?

    // After the plan
    private(set) var importStatus: ImportStatus?
    private(set) var importSecondsLeft: Double?
    private(set) var isRetryingImport = false
    /// The server knows that the set-up is done, or could not be asked: the person may go on.
    private(set) var canLeave = false

    private let services: AppServices
    private let lichess: any LichessAsking
    private let pace: Pace
    private var enteredAt = 0.0
    private var unsaved: OnboardingPatch?
    private var completed: OnboardingState?
    private var linkKey = String.idempotencyKey()
    private var importStart: (ref: String, at: Double, imported: Int)?

    init(_ services: AppServices, at step: OnboardingStep? = nil, lichess: any LichessAsking, pace: Pace = Pace()) {
        self.services = services
        self.lichess = lichess
        self.pace = pace
        let me = services.session.me
        self.step = step ?? me.map(OnboardingRules.start) ?? .welcome
        goals = me?.onboarding.map { Set($0.goals).intersection(OnboardingGoal.offered) }.flatMap { $0.isEmpty ? nil : $0 } ?? OnboardingGoal.first
        minutes = [5, 10, 20].first { $0 == me?.onboarding?.dailyMinutes } ?? 10
        band = me?.onboarding?.ratingBand.flatMap { $0 == .unknown ? nil : $0 }
    }

    // MARK: What the views read

    var me: Me? { services.session.me }
    var name: String { me.map(OnboardingRules.displayName) ?? "there" }
    var isMember: Bool { services.session.isMember }
    var linked: [MeAccount] { me?.accounts?.filter { $0.provider != .unknown } ?? [] }
    var purchases: PurchaseCenter { services.purchases }
    var isBusy: Bool { work != nil || purchases.activity != .none }

    /// While the server is asked about a payment, the plan step is the "activating" step.
    var shown: OnboardingStep { step == .plan && purchases.activity == .activating ? .activating : step }

    /// The free days that this Apple account gets, if any (ARCHITECTURE R29).
    var trialDays: Int? { purchases.products.compactMap(\.trialDays).first }

    var offer: StoreOffer? {
        purchases.products.first { $0.plan == plan }.map { StoreOffer($0, now: now, timeZone: timeZone) }
    }

    var importCard: ImportCard {
        ImportCard(
            importStatus, linked: linked.map(\.provider), isMember: isMember, isTrial: me?.entitlement.trial.active ?? false || trialDays != nil,
            place: step == .done ? .done : .activating, secondsLeft: importSecondsLeft)
    }

    var timeZone: TimeZone { me?.user.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current }
    var now: Date { Date(timeIntervalSince1970: services.clock.nowMs / 1000) }

    /// Whole seconds until a limit ends; 0 when it has.
    func secondsLeft(until time: Double?) -> Int {
        _ = tick
        return time.map { max(0, Int((($0 - services.clock.nowMs) / 1000).rounded(.up))) } ?? 0
    }

    /// Moves `tick` while a limit runs. It ends with the limit.
    func countDown() async {
        let end: Double? = if case .limited(let until) = lookup { until } else { candidate?.limitedUntil }
        while secondsLeft(until: end) > 0 {
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            tick += 1
        }
        if case .limited = lookup { lookup = .none }
    }

    // MARK: Moving

    /// Work that belongs to the step on the screen. `.task(id: model.step)`.
    func entered() async {
        services.analytics.capture("onb_step_viewed", ["step": .string(step.rawValue)])
        enteredAt = services.clock.nowMs
        switch step {
        case .welcome: if case .ready = purchases.offers {} else { await purchases.load() }
        case .confirm: await loadCandidate()
        case .level: await loadSuggestion()
        case .plan: await enteredPlan()
        case .activating: await keepChecking()
        case .done: await finish()
        case .link, .goals, .unknown: break
        }
    }

    /// Nil where the screen has no way back.
    var previous: OnboardingStep? {
        switch step {
        case .welcome, .done, .unknown: nil
        case .link: .welcome
        case .confirm: .link
        case .level: .link
        case .goals: .level
        case .plan: .goals
        case .activating: waiting == nil ? nil : .plan
        }
    }

    func back() {
        guard work == nil, purchases.activity == .none, let previous else { return }
        step = previous
    }

    private func go(_ next: OnboardingStep) {
        services.analytics.capture("onb_step_completed", ["step": .string(step.rawValue), "ms_on_step": .int(Int64(services.clock.nowMs - enteredAt))])
        step = next
    }

    func signOut() async {
        services.analytics.capture("onb_signed_out", ["step": .string(step.rawValue)])
        if let choices, work == nil {
            work = .saving
            await patiently(persist: choices)
            work = nil
        }
        await services.session.signOut()
    }

    /// What was chosen on this step and is not saved before "Continue".
    private var choices: OnboardingPatch? {
        switch step {
        case .level:
            guard let band, let rating = startRating else { return nil }
            return OnboardingPatch(step: .level, ratingBand: .some(band), ratingBandSource: levelSource(band), initialRating: rating)
        case .goals where !goals.isEmpty: return OnboardingPatch(step: .goals, goals: OnboardingGoal.offered.filter(goals.contains), dailyMinutes: minutes)
        default: return unsaved
        }
    }

    // MARK: Welcome

    func start() async {
        services.analytics.capture("onb_get_started_clicked")
        await save(OnboardingPatch(step: linked.isEmpty ? .link : .level), then: linked.isEmpty ? .link : .level)
    }

    // MARK: Accounts

    func lookUp() async {
        guard work == nil else { return }
        guard let name = OnboardingRules.username(username) else {
            lookup = username.trimmingCharacters(in: .whitespaces).isEmpty ? .missing : .wrongFormat
            return
        }
        work = .lookingUp
        services.analytics.capture("onb_link_lookup_submitted", ["provider": "chesscom"])
        let answer: Lookup
        do throws(APIError) { answer = .found(try await services.api.value(.lookUpChessCom(name))) } catch {
            switch error.code {
            case .notFound: answer = .notFound(name)
            case .validationFailed: answer = .wrongFormat
            case .conflict: answer = .linkedElsewhere
            case .rateLimited: answer = .limited(until: end(of: error))
            case .upstreamUnavailable, .unavailable, .timeout, .internal: answer = .unreachable
            case .cancelled: answer = .none
            default: answer = error.isConnectivity ? .offline : .other(error.message)
            }
        }
        work = nil
        lookup = answer
    }

    private func end(of error: APIError) -> Double {
        services.clock.nowMs + Double((error.retryAfter ?? .seconds(60)).components.seconds) * 1000
    }

    func continueFromLink() async {
        guard case .found(let account) = lookup else {
            if !linked.isEmpty, username.isEmpty { return await save(OnboardingPatch(step: .level), then: .level) }
            return await lookUp()
        }
        guard account.status != .isPrivate else { return await save(OnboardingPatch(step: .level), then: .level) }
        candidate = Candidate(provider: .chesscom, account: account)
        linkKey = .idempotencyKey()
        go(.confirm)
    }

    func skipLinking() async {
        services.analytics.capture("onb_step_skipped", ["step": "link"])
        await save(OnboardingPatch(step: .level), then: .level, work: .skipping)
    }

    func connectLichess() async {
        guard work == nil else { return }
        work = .lichess
        lichessProblem = nil
        services.analytics.capture("onb_link_lichess_clicked")
        defer { work = nil }
        let request = LichessRequest(environment: services.config.environment)
        let exchange: LichessExchange
        do throws(LichessFailure) {
            exchange = request.exchange(code: try request.code(from: try await lichess.ask(request)), context: .onboarding)
        } catch {
            switch error {
            case .cancelled: break
            case .denied: lichessProblem = "Access wasn’t approved on Lichess. Try again, or skip."
            case .stale: lichessProblem = "The Lichess sign-in expired, so nothing was linked. Try again."
            case .unreachable: lichessProblem = "Lichess didn’t answer. Try again."
            }
            return
        }
        do throws(APIError) { take(try await services.api.value(.linkLichess(exchange))) } catch {
            lichessProblem =
                switch (error.code, error.reason) {
                case (.conflict, "already_linked"): "You already have a Lichess account linked. Disconnect it in Settings first."
                case (.conflict, _): "This Lichess account is linked to another ReplayChess account."
                case (.rateLimited, _): "Too many attempts. Wait a minute, then try again."
                default: error.isConnectivity ? "Couldn’t reach the server. Check your connection and try again." : "Lichess didn’t answer. Try again."
                }
            return
        }
        services.analytics.capture("onb_link_lichess_result", ["result": "linked", "reason": "unknown"])
        candidate = Candidate(provider: .lichess)
        go(.confirm)
    }

    private func take(_ answer: AccountLinked) {
        services.session.update { me in
            let account = answer.account
            var all = (me.accounts ?? []).filter { $0.provider != account.provider }
            all.append(MeAccount(provider: account.provider, username: account.username, status: account.status, lastSyncAt: account.lastSyncAt))
            me.accounts = all
            if let onboarding = answer.onboarding, !onboarding.done { me.onboarding = onboarding }
        }
        if let found = BandSuggestion(answer.account.ratings, provider: answer.account.provider) { suggest(found) }
    }

    // MARK: Is this you?

    func loadCandidate() async {
        // After a restart: Lichess was linked, and nobody has said yes yet.
        if candidate == nil { candidate = Candidate(provider: linked.contains { $0.provider == .lichess } ? .lichess : .chesscom) }
        guard var next = candidate else { return }
        if case .games = next.recent { return }
        next.problem = nil
        next.limitedUntil = nil
        next.recent = .loading
        candidate = next
        do throws(APIError) {
            let preview = try await services.api.value(
                .accountPreview(next.provider, username: next.provider == .chesscom ? next.account?.profile.username : nil))
            next.account = next.account ?? preview.account
            next.recent = preview.recent.map(Candidate.Recent.games) ?? .unavailable
        } catch {
            guard error.code != .cancelled else { return }
            next.recent = .unavailable
            // With an account from the search the page is useful without its last games.
            if next.account == nil {
                if error.code == .rateLimited {
                    next.limitedUntil = end(of: error)
                    next.problem = "Too many attempts."
                } else {
                    next.problem =
                        error.isConnectivity
                        ? "Couldn’t reach the server. Check your connection and try again."
                        : "\(next.provider.siteName) didn’t answer. Try again in a moment."
                }
            }
        }
        guard step == .confirm, candidate?.provider == next.provider else { return }
        candidate = next
    }

    func thatsMe() async {
        guard work == nil, let account = candidate?.account, let provider = candidate?.provider else { return }
        candidate?.problem = nil
        services.analytics.capture("onb_confirm_accepted", ["provider": .string(provider.rawValue)])
        guard provider == .chesscom else { return await save(OnboardingPatch(step: .level), then: .level) }
        work = .linking
        do throws(APIError) { take(try await services.api.value(.linkChessCom(account.profile.username, context: .onboarding, key: linkKey))) } catch {
            work = nil
            switch (error.code, error.reason) {
            case (.conflict, "already_linked"):
                try? await services.session.refresh()
                return go(.level)
            case (.conflict, "profile_closed"): candidate?.problem = "Chess.com says this account is closed."
            case (.conflict, _): candidate?.problem = Self.elsewhere
            case (.rateLimited, _): candidate?.problem = "Too many attempts. Wait a minute, then try again."
            default:
                // The same key again: a link that was made while the answer got lost is not made twice.
                candidate?.problem =
                    error.isConnectivity
                    ? "Couldn’t reach the server. Check your connection and try again."
                    : error.code == .upstreamUnavailable ? "Chess.com didn’t answer. Try again in a moment." : "Couldn’t link the account. Try again."
            }
            return
        }
        work = nil
        go(.level)
    }

    static let elsewhere = "This Chess.com account is linked to another ReplayChess account. Sign in with that account, or contact us."

    func notMe() async {
        guard work == nil, let provider = candidate?.provider else { return }
        services.analytics.capture("onb_confirm_not_me", ["provider": .string(provider.rawValue)])
        if provider == .lichess {
            work = .unlinking
            do throws(APIError) { _ = try await services.api.value(.unlinkAccount(.lichess, deleteGames: false)) } catch {
                work = nil
                candidate?.problem = "Couldn’t remove the Lichess link. Try again."
                return
            }
            work = nil
            services.session.update { $0.accounts?.removeAll { $0.provider == .lichess } }
        }
        candidate = nil
        suggestion = nil
        username = ""
        lookup = .none
        asksForName = provider == .chesscom
        step = .link
    }

    // MARK: Level

    private func suggest(_ found: BandSuggestion) {
        suggestion = found
        // Somebody who picked a level by hand keeps it.
        if band == nil || me?.onboarding?.ratingBandSource != "self" { band = found.band }
    }

    private func loadSuggestion() async {
        guard suggestion == nil, !linked.isEmpty else { return }
        guard let accounts = try? await services.api.value(.accounts()) else { return }
        let found = accounts.items.compactMap { BandSuggestion($0.ratings, provider: $0.provider) }.first
        guard let found, suggestion == nil else { return }
        let picked = band
        suggestion = found
        if picked == nil { band = found.band }
    }

    /// The rating that the puzzles start from.
    var startRating: Int? { band.map { $0 == suggestion?.band ? suggestion!.initialRating : $0.midpoint } }

    func saveLevel() async {
        guard let band, let rating = startRating else { return }
        let source = levelSource(band)
        services.analytics.capture(
            "onb_level_selected", ["band": .string(band.rawValue), "source": source == "self" ? (suggestion == nil ? "manual" : "changed") : "suggested"])
        await save(OnboardingPatch(step: .goals, ratingBand: .some(band), ratingBandSource: source, initialRating: rating), then: .goals)
    }

    private func levelSource(_ band: RatingBand) -> String { suggestion.flatMap { $0.band == band ? $0.source : nil } ?? "self" }

    func skipLevel() async {
        services.analytics.capture("onb_step_skipped", ["step": "level"])
        await save(OnboardingPatch(step: .goals), then: .goals, work: .skipping)
    }

    // MARK: Goals

    func toggle(_ goal: OnboardingGoal) { if goals.remove(goal) == nil { goals.insert(goal) } }

    var day: SampleDay { SampleDay(goals, minutes: minutes) }

    func saveGoals() async {
        guard !goals.isEmpty else { return }
        await save(
            OnboardingPatch(step: .plan, goals: OnboardingGoal.offered.filter(goals.contains), dailyMinutes: minutes), then: isMember ? .done : .plan)
    }

    func skipGoals() async {
        services.analytics.capture("onb_step_skipped", ["step": "goals"])
        await save(OnboardingPatch(step: .plan, goals: [.stopBlundering], dailyMinutes: 10), then: isMember ? .done : .plan, work: .skipping)
    }

    // MARK: Plan

    private func enteredPlan() async {
        planProblem = nil
        if isMember { return step = .done }
        await loadOffers()
    }

    func loadOffers() async {
        await purchases.load()
        services.analytics.capture("onb_plan_viewed", ["plan_default": .string(plan.rawValue), "is_trial_eligible": .bool(trialDays != nil)])
    }

    func buy() async { after(await purchases.buy(plan, from: .onboarding)) }
    func restore() async { after(await purchases.restore()) }

    private func after(_ answer: PurchaseCenter.Answer) {
        planProblem = nil
        switch answer {
        case .active: go(.done)
        case .besideOther:
            notice = answer.message
            go(.done)
        case .waitingForApproval:
            waiting = .approval
            go(.activating)
        case .notActivated:
            waiting = .server
            go(.activating)
        case .cancelled: break
        default: planProblem = answer.message
        }
    }

    /// "Not Now": the app opens without a membership, on this device and for this person (ARCHITECTURE R12, R22).
    func declinePlan() {
        guard let ref = me?.user.ref else { return }
        services.prefs.updateDevice { $0.planDeclinedBy.insert(ref) }
    }

    // MARK: Activating

    /// "Check Again".
    func checkAgain() async { if await purchases.checkAgain() == .active || isMember { step = .done } }

    private func keepChecking() async {
        guard waiting == .server else { return }
        var checks = pace.checks[...]
        while !Task.isCancelled, step == .activating, !isMember {
            do { try await Task.sleep(for: checks.popFirst() ?? pace.checks.last ?? .seconds(30)) } catch { return }
            await checkAgain()
        }
    }

    /// An approval, or a payment that came through: the session knows it before this screen does.
    func membershipChanged() { if isMember, step == .plan || step == .activating { step = .done } }

    // MARK: Done

    private func finish() async {
        guard !canLeave else { return }
        guard isMember, let person = me?.user.ref else { return canLeave = true }
        // An answer that could not be saved yet: the last call of the set-up takes no answers.
        if let unsaved { Task { await persist(unsaved) } }
        for wait in [.zero] + pace.retries {
            if wait > .zero { try? await Task.sleep(for: wait) }
            guard me?.user.ref == person else { return }
            do throws(APIError) {
                completed = try await services.api.value(.updateOnboarding(OnboardingPatch(complete: true))).onboarding
                break
            } catch {
                if error.code == .conflict {
                    // The server knows of no membership. What this phone remembers may be old, so it asks once; if the two
                    // still do not agree, the person goes on and `SetupFinisher` tries again later.
                    try? await services.session.refresh()
                    if !isMember { return step = .plan }
                    break
                }
                guard Self.isWorthAnotherTry(error) else { break }
            }
        }
        canLeave = true
    }

    /// Opens the app, and `route` in it.
    func leave(to route: AppRoute? = nil, with navigator: any Navigator) {
        services.analytics.capture("onb_done_cta_clicked", ["cta": route == nil ? "home" : "first_position"])
        if let route { navigator.push(route) }
        if let completed {
            services.session.update {
                $0.onboarding = completed
                $0.user.onboarded = true
            }
        } else {
            // The server hears of it later (`SetupFinisher`).
            declinePlan()
        }
    }

    // MARK: The import

    /// Follows the import while its card is on the screen.
    func watchImport() async {
        guard !linked.isEmpty else { return }
        var count = 0
        while !Task.isCancelled {
            if let status = try? await services.api.value(.importStatus()) {
                importStatus = status
                measure(status.runs.first)
                if ImportCard.isSettled(status) { return }
            }
            count += 1
            do { try await Task.sleep(for: count <= pace.importChecks.firstCount ? pace.importChecks.first : pace.importChecks.later) } catch { return }
        }
    }

    private func measure(_ run: ImportRun?) {
        guard let run, run.phase == .saving, let total = run.total, total > run.imported else {
            importStart = nil
            importSecondsLeft = nil
            return
        }
        guard let start = importStart, start.ref == run.ref else { return importStart = (run.ref, services.clock.nowMs, run.imported) }
        let seconds = (services.clock.nowMs - start.at) / 1000
        let saved = run.imported - start.imported
        importSecondsLeft = saved > 0 && seconds > 0 ? Double(total - run.imported) * seconds / Double(saved) : nil
    }

    func retryImport(_ ref: String) async {
        guard !isRetryingImport else { return }
        isRetryingImport = true
        defer { isRetryingImport = false }
        do throws(APIError) {
            importStatus?.runs = [try await services.api.value(.retryImport(ref)).run]
        } catch {
            notice = error.code == .rateLimited ? "One retry at a time. Try again in half a minute." : "Couldn’t retry the import. Try again."
        }
    }

    // MARK: Saving

    /// Goes on as soon as the server has the answer, or after a moment: the save goes on by itself.
    private func save(_ patch: OnboardingPatch, then next: OnboardingStep, work: Work = .saving) async {
        guard self.work == nil else { return }
        self.work = work
        await patiently(persist: patch)
        self.work = nil
        go(next)
    }

    /// Returns when it is saved, or after a moment: it goes on by itself then.
    private func patiently(persist patch: OnboardingPatch) async {
        let (signal, done) = AsyncStream<Void>.makeStream()
        Task {
            await persist(patch)
            done.finish()
        }
        let timer = Task { [pace] in
            try? await Task.sleep(for: pace.patience)
            done.finish()
        }
        for await _ in signal {}
        timer.cancel()
    }

    private func persist(_ patch: OnboardingPatch) async {
        // The tries go on for a while. After a sign-out they would write into the account of whoever is there then.
        guard let person = me?.user.ref else { return }
        var patch = patch
        if let zone = me?.user.timeZone, zone != TimeZone.current.identifier { patch.timeZone = TimeZone.current.identifier }
        // What an earlier step could not save goes along; the newer answers win.
        let all = unsaved.map { patch.over($0) } ?? patch
        unsaved = all
        for wait in [.zero] + pace.retries {
            if wait > .zero {
                try? await Task.sleep(for: wait)
                // A later answer took this one along.
                guard unsaved == all else { return }
            }
            guard me?.user.ref == person else { return }
            do throws(APIError) {
                let saved = try await services.api.value(.updateOnboarding(all))
                guard me?.user.ref == person else { return }
                if unsaved == all { unsaved = nil }
                services.session.update { me in
                    if !saved.onboarding.done { me.onboarding = saved.onboarding }
                    me.user.timeZone = saved.timeZone
                }
                return
            } catch {
                guard Self.isWorthAnotherTry(error) else {
                    if error.code != .cancelled, error.code != .unauthorized { services.analytics.report(error, context: "onboarding.save") }
                    break
                }
            }
        }
        if me?.user.ref == person { notice = "Couldn’t save. We’ll retry." }
    }

    private static func isWorthAnotherTry(_ error: APIError) -> Bool { error.isTransient || error.isConnectivity || error.code == .rateLimited }
}

extension OnboardingPatch {
    /// This patch, and from `older` what this one does not say.
    func over(_ older: OnboardingPatch) -> OnboardingPatch {
        OnboardingPatch(
            step: step ?? older.step, ratingBand: ratingBand ?? older.ratingBand, ratingBandSource: ratingBandSource ?? older.ratingBandSource,
            initialRating: initialRating ?? older.initialRating, goals: goals ?? older.goals, dailyMinutes: dailyMinutes ?? older.dailyMinutes,
            timeZone: timeZone ?? older.timeZone, complete: complete)
    }
}
