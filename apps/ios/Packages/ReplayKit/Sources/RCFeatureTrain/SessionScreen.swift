import Observation
import RCData
import RCDesign
import SwiftUI

/// Creates or resumes the session of a link and picks its runner (07 §6, §7).
@MainActor @Observable
final class SessionModel {
    enum Stage {
        /// The person chooses a theme first, so that no session is made for nothing.
        case choosing
        case loading
        case problem(SessionProblem)
        case failed(LoadFailure)
        case paywall(PaywallReason)
        case empty(TrainSession)
        case puzzles(RunnerModel)
        case openings(OpeningsModel)
    }

    private(set) var stage: Stage
    /// The session was over already: show its summary.
    private(set) var finished: String?
    /// A theme or "Start Again" is on its way while the old session stays.
    var isSwitching: Bool { starter.isBusy }

    @ObservationIgnored let services: AppServices
    @ObservationIgnored private var link: TrainSessionLink
    @ObservationIgnored private let starter: SessionStarter
    @ObservationIgnored private var failures = 0

    init(_ services: AppServices, _ link: TrainSessionLink) {
        self.services = services
        self.link = link
        starter = SessionStarter(services)
        if case .puzzles(_, _, true, _) = link { stage = .choosing } else { stage = .loading }
    }

    /// Once when the screen opens, and again after a failure.
    func open() async {
        guard case .loading = stage else { return }
        do throws(APIError) {
            if case .resume(let ref) = link {
                try await resume(ref)
            } else if let body = NewSession(link) {
                try await play(starter.create(body))
            }
            failures = 0
        } catch {
            failures += 1
            if let reason = error.paywallReason {
                stage = .paywall(reason)
            } else if let problem = SessionProblem(error) {
                stage = .problem(problem)
            } else {
                stage = .failed(LoadFailure(error, object: "this session", failures: failures))
            }
        }
    }

    func retry() async {
        stage = .loading
        await open()
    }

    /// The stored copy of the last minute was made by the button that led here. Else the server knows how far it got; offline
    /// the stored copy will do.
    private func resume(_ ref: String) async throws(APIError) {
        let request = APIRequest<TrainSession>.session(ref)
        let stored = await services.api.cached(request)
        if let stored, let at = stored.storedAt, abs(services.clock.now.timeIntervalSince(at)) < 60 || abs(at.timeIntervalSinceNow) < 60 {
            return await play(stored.value)
        }
        do {
            await play(try await services.api.value(request.reloading()))
        } catch {
            guard error.isConnectivity, let stored else { throw error }
            await play(stored.value)
        }
    }

    private func play(_ session: TrainSession) async {
        if session.status == .completed || session.status == .abandoned, !session.items.isEmpty {
            finished = session.ref
            return
        }
        guard !session.items.isEmpty else { return stage = .empty(session) }
        link = .resume(session.ref)
        if session.kind == .openings || session.items.allSatisfy({ $0.kind == .openingLine }) {
            stage = .openings(OpeningsModel(session, services))
        } else {
            stage = .puzzles(RunnerModel(session, services))
        }
    }

    /// Another session in place of this one. False: the old one stays, and `say` got the reason.
    @discardableResult
    func change(to body: NewSession, words: String, say: (String) -> Void) async -> Bool {
        guard !starter.isBusy else { return false }
        do throws(APIError) {
            let session = try await starter.create(body)
            await play(session)
            return true
        } catch {
            say(error.isConnectivity ? "Needs a connection" : SessionProblem(error)?.message ?? words)
            return false
        }
    }

    /// Until the session is there.
    var title: String {
        switch link {
        case .daily: "Today’s Plan"
        case .puzzles: "Puzzles"
        case .resume: "Training"
        case .due, .cards, .game, .filter: "Mistake Bank"
        }
    }
}

struct SessionScreen: View {
    @State private var model: SessionModel
    @State private var showsThemes = false
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts

    init(_ services: AppServices, _ link: TrainSessionLink) { _model = State(initialValue: SessionModel(services, link)) }

    var body: some View {
        Group {
            switch model.stage {
            case .choosing:
                page("Choose a Theme") {
                    ScrollView { ThemePicker(themes: nil, selected: nil) { await play($0) }.padding(RCSpacing.screenMargin).trainColumn() }
                }
            case .loading: page(model.title) { RunnerSkeleton() }
            case .problem(let problem): page(model.title) { ProblemView(problem: problem) }
            case .failed(let failure):
                page(model.title) {
                    ScrollView {
                        RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) { await model.retry() }
                            .padding(.horizontal, RCSpacing.screenMargin)
                    }
                }
            case .paywall(let reason): GatePage(place: .session, reason: reason)
            case .empty(let session): page(session.header.title) { EmptySessionView(session: session) }
            case .puzzles(let runner): RunnerView(model: runner, session: model) { showsThemes = true }.id(ObjectIdentifier(runner))
            case .openings(let runner): OpeningsView(model: runner).id(ObjectIdentifier(runner))
            }
        }
        // Here and not in the runner, because a choice replaces the runner.
        .rcSheet(isPresented: $showsThemes, title: "Choose a Theme", height: .large) {
            if case .puzzles(let runner) = model.stage {
                ThemePicker(themes: runner.themeList, selected: runner.session.theme?.key) { theme in
                    if await play(theme) { showsThemes = false }
                }
            }
        }
        .task { await model.open() }
        .onChange(of: model.finished) { _, ref in
            if let ref { navigator.replace(.trainSummary(ref: ref)) }
        }
    }

    @discardableResult
    private func play(_ theme: String) async -> Bool {
        await model.change(to: .puzzles(source: .picker, theme: theme), words: "Puzzles are unavailable right now. Your Mistake Bank still works.") {
            toasts?.show($0, kind: .error)
        }
    }

    private func page(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Train") { navigator.pop() }, title: title) { EmptyView() }
            content().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .background { RCColor.bg.ignoresSafeArea() }
    }
}

/// Nothing to train right now (07 §6.5).
private struct EmptySessionView: View {
    let session: TrainSession
    @Environment(\.navigator) private var navigator

    var body: some View {
        let words = Self.words(session.empty)
        ScrollView {
            RCEmptyState(
                words.title, message: words.message, icon: .statusGood, art: session.empty == .nothingMatches ? nil : .caughtUp,
                primary: .init("Back to Train") { navigator.pop() },
                link: session.kind == .puzzles ? nil : .init("Open Mistake Bank") { navigator.replace(.mistakeBank()) })
                .padding(.horizontal, RCSpacing.screenMargin)
        }
    }

    static func words(_ reason: TrainSession.Empty?) -> (title: String, message: String) {
        switch reason {
        case .capReached:
            ("Today’s Reviews Are Done", "You reviewed today’s positions. The rest come back tomorrow, so each day stays short.")
        case .nothingMatches:
            ("Nothing Matches These Filters", "No position in your bank matches this filter. Clear a filter to see positions again.")
        case .caughtUp, .unknown, nil:
            ("All Caught Up", "Nothing is due right now. Your next positions come back on their schedule.")
        }
    }
}

private struct ProblemView: View {
    let problem: SessionProblem
    @Environment(\.navigator) private var navigator

    var body: some View {
        ScrollView {
            RCEmptyState(
                problem.title, message: problem.message, icon: .timeLeft,
                primary: problem.way == .bank
                    ? .init("Open Mistake Bank") { navigator.replace(.mistakeBank()) } : .init("Back to Train") { navigator.pop() })
                .padding(.horizontal, RCSpacing.screenMargin)
        }
    }
}

struct RunnerSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                RCSkeleton(width: 160, height: 20)
                RCSkeleton(width: 220, height: 10)
                RCColor.fill.aspectRatio(1, contentMode: .fit).frame(maxWidth: 420)
                RCSkeleton(height: 72)
            }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.s12)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
    }
}
