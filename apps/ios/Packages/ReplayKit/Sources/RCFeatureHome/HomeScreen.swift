import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The first tab. A member sees what to do next; anybody else the membership card and what is open to them (R12).
struct HomeScreen: View {
    @Environment(\.services) private var services

    var body: some View {
        if let me = services.session.me {
            if me.entitlement.member {
                MemberHome(services).id(me.user.ref)
            } else {
                VisitorHome(name: me.user.name, reason: me.entitlement.paywallReason)
            }
        }
    }
}

private struct MemberHome: View {
    @State private var model: HomeModel
    @State private var width: CGFloat = 0
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.tabReselectCount) private var reselects
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.toasts) private var toasts

    init(_ services: AppServices) { _model = State(initialValue: HomeModel(services)) }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                content
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.top, RCSpacing.s8)
                    .padding(.bottom, RCSpacing.s16)
                    .frame(maxWidth: isWide ? 1120 : 620)
                    .frame(maxWidth: .infinity)
                    .id("top")
            }
            .refreshable { await model.refresh() }
            .onChange(of: reselects) {
                withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { reader.scrollTo("top", anchor: .top) }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .follows(model.home)
        .task { await model.listen() }
        .onChange(of: model.home.value?.state) { _, state in
            guard let state, let home = model.home.value else { return }
            services.analytics.capture(
                "home_viewed",
                ["state": .string(state.rawValue), "due": .int(Int64(home.bank.due)), "has_continue": .bool(home.continue != nil)])
        }
    }

    /// Two columns: an iPad, an unfolded phone.
    private var isWide: Bool { width >= 700 }
    private var gap: CGFloat { isShort ? RCSpacing.s8 : RCSpacing.cardGap }
    /// 07 §3.1: a small phone shows less.
    private var isShort: Bool { !isWide && RCScreen.height <= 700 }

    @ViewBuilder private var content: some View {
        if let reason = model.home.error?.paywallReason {
            MemberGateCard(reason)
        } else if let home = model.home.value {
            if isWide { wide(home) } else { narrow(home) }
        } else if let failure = LoadFailure(model.home, "your home page") {
            LoadFailureView(failure: failure) { await model.home.load(fresh: true) }
        } else {
            HomeSkeleton(isWide: isWide)
        }
    }

    private func narrow(_ home: Home) -> some View {
        VStack(alignment: .leading, spacing: gap) {
            HomeHeader(home: home, isOffline: model.home.isOffline)
            if let row = home.import { ImportCard(row: row) }
            next(home, isWide: false)
            BankCard(home: home, start: start)
            WeekCard(home: home, showsNote: !isShort)
            if !isShort { PlayCard() }
            RecentCard(games: home.recent)
        }
    }

    private func wide(_ home: Home) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            HStack(alignment: .center, spacing: RCSpacing.s16) {
                HomeHeader(home: home, isOffline: model.home.isOffline)
                RCButton("New Game", icon: .playMoves) { navigator.push(.play()) }
            }
            HStack(alignment: .top, spacing: RCSpacing.s16) {
                VStack(spacing: RCSpacing.s16) {
                    if let row = home.import { ImportCard(row: row) }
                    next(home, isWide: true)
                    BankCard(home: home, start: start)
                    WeekCard(home: home, showsNote: true)
                }
                .frame(maxWidth: .infinity)
                VStack(spacing: RCSpacing.s16) {
                    PlayCard()
                    RecentCard(games: home.recent)
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    @ViewBuilder private func next(_ home: Home, isWide: Bool) -> some View {
        if let next = home.continue {
            ContinueCard(next: next, isWide: isWide, showsNote: !isShort)
        } else if let start = home.startHere {
            StartHereCard(start: start, offersImport: !home.hasLinkedAccount, isWide: isWide)
        }
    }

    /// Starts a session, which needs the server.
    private func start(_ link: TrainSessionLink) {
        guard !model.home.isOffline else {
            toasts?.show("Needs a connection", kind: .warning)
            return
        }
        navigator.push(.trainSession(link))
    }
}

/// A person without a membership: the card, and the parts of the app that are open to them.
private struct VisitorHome: View {
    let name: String
    let reason: PaywallReason
    @Environment(\.navigator) private var navigator

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.cardGap) {
                Text(verbatim: "Welcome, \(name).").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.bottom, RCSpacing.s4)
                MemberGateCard(reason)
                RCCard("Open to you", padding: .none) {
                    RCStack {
                        RCRow("Play a Bot", subtitle: "On this phone, at your level", icon: .playMoves) {
                            navigator.push(.play(PlayHubLink(tab: .bot)))
                        }
                        RCRow("Legends", subtitle: "Their games, positions and first lessons", icon: .leader) { navigator.push(.legends) }
                        RCRow("Openings", subtitle: "Every line, move by move", icon: .openingLines) { navigator.push(.openings) }
                        RCRow("Tournaments", subtitle: "See what is on", icon: .tournaments) { navigator.push(.tournaments()) }
                    }
                }
            }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.s8)
            .padding(.bottom, RCSpacing.s16)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
    }
}

/// The membership card in place of a member's screen.
struct MemberGateCard: View {
    private let reason: PaywallReason
    @Environment(\.navigator) private var navigator

    init(_ reason: PaywallReason) { self.reason = reason }

    var body: some View {
        let gate = MemberGate(
            reason, offer: "The coach reviews every game you play, turns your mistakes into puzzles and plans your training.", keep: "training")
        RCCard(padding: .hero) {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                if RCArt.membership.isAvailable {
                    RCArt.membership.image.resizable().scaledToFit().frame(width: 112, height: 112)
                        .frame(maxWidth: .infinity).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: gate.title).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    Text(verbatim: gate.message).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
                if reason == .trialAvailable {
                    RCFeatureList(["A review of every game", "A Mistake Bank from your own games", "A Weakness Profile and drills"])
                }
                RCButton(gate.button, size: .large, fills: true) { navigator.showPaywall(reason) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("member-gate")
    }
}

/// The first load failed. After "too many requests" the button comes back when the wait is over.
struct LoadFailureView: View {
    let failure: LoadFailure
    let retry: @MainActor () async -> Void
    @State private var end: Date?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = end.map { max(0, $0.timeIntervalSince(context.date)) } ?? 0
            RCErrorState(
                failure.title,
                message: left > 0 ? "\(failure.message) Try again in \(RCCountdown.text(left))." : failure.message,
                art: failure.isOffline ? .offline : .error500, retry: left > 0 ? nil : retry)
        }
        .onChange(of: failure, initial: true) { _, failure in
            end = failure.wait.map { Date.now.addingTimeInterval(Double($0.components.seconds)) }
        }
    }
}
