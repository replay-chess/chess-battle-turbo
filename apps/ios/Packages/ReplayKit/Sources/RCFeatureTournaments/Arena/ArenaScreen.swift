import RCData
import RCDesign
import SwiftUI

/// `/t/{slug}`: the lobby before the start, the arena while it runs. A finished one goes on to its results.
struct ArenaScreen: View {
    let slug: String
    let view: TournamentView?
    let code: String?

    var body: some View {
        ScreenModel {
            ArenaModel(slug, view: view, code: code, services: $0, navigator: $1)
        } content: {
            ArenaView(model: $0)
        }
    }
}

struct ArenaView: View {
    let model: ArenaModel
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase
    @State private var isAboutShown = false
    /// Tapped in the sheet; it happens when the sheet has left the screen.
    @State private var chosen: AboutArena.Choice?
    @State private var isSharing = false
    @State private var isAskingToEnd = false
    @State private var isAskingToLeave = false

    var body: some View {
        content
            .topBarTitle(model.card?.name ?? "Tournament")
            .topBarTrailing {
                HStack(spacing: RCSpacing.s4) {
                    if model.phase == .ready, model.stage == .live { EndsIn(model: model) }
                    if model.phase == .ready {
                        RCIconButton(.more, label: "About This Arena", kind: .ghost) { isAboutShown = true }
                            .accessibilityIdentifier("arena-more")
                    }
                }
            }
            .onAppear { model.toast = { [toasts] in toasts?.show($0) } }
            .onChange(of: isOnScreen, initial: true) { isOnScreen ? model.appear() : model.disappear() }
            .onDisappear { model.disappear() }
            // Again when the person comes back: the arena went on without them.
            .task(id: Visit(isActive: isOnScreen, isSignedIn: services.session.me != nil, isMember: services.session.isMember)) {
                if isOnScreen { await model.load() }
            }
            .task(id: isOnScreen) {
                while isOnScreen, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(1))
                    await model.tick()
                }
            }
            .onChange(of: model.room.entry.state) { _, state in model.stateChanged(to: state) }
            .rcSheet(isPresented: $isAboutShown, title: "About This Arena", onClosed: follow) {
                if let card = model.card {
                    AboutArena(model: model, card: card) {
                        chosen = $0
                        isAboutShown = false
                    }
                }
            }
            .rcShareSheet(isPresented: $isSharing, text: model.shareText, url: model.inviteURL)
            .rcDialog(
                isPresented: $isAskingToEnd, title: "End the Arena Now?",
                message: "No new games start. Games in progress still count, then the results are final.", confirm: "End the Arena",
                cancel: "Keep Playing"
            ) { model.end() }
            .rcDialog(
                isPresented: $isAskingToLeave, title: "Leave This Tournament?",
                message: "Your place goes to somebody else. You can join again while there is room.", confirm: "Leave", cancel: "Stay"
            ) { model.leave() }
            .environment(\.leaveArena) { isAskingToLeave = true }
            .environment(\.shareArena) { isSharing = true }
    }

    private func follow() {
        defer { chosen = nil }
        switch chosen {
        case .share: isSharing = true
        case .report: model.report()
        case .end: isAskingToEnd = true
        case .leave: isAskingToLeave = true
        case nil: break
        }
    }

    /// Also under a notification or the control centre: the arena does not lose its place in the room for that.
    private var isOnScreen: Bool { isActive && scenePhase != .background }
    private struct Visit: Hashable { var isActive, isSignedIn, isMember: Bool }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: ArenaSkeleton()
        case .failed(let error): LoadFailed(error: error, what: "The Tournament") { await model.load() }
        case .missing: ArenaMissing(isInvite: false)
        case .cancelled(let reason):
            ScrollView {
                RCEmptyState(
                    "Tournament Cancelled", message: ArenaCopy.cancelled(reason), icon: .tournaments, art: .emptyTournaments,
                    primary: .init("Browse Tournaments") { navigator.replace(.tournaments()) })
            }
            .accessibilityIdentifier("arena-cancelled")
        case .ready:
            if model.stage == .live { LiveArena(model: model) } else { Lobby(model: model) }
        }
    }
}

/// The two questions the arena's parts can ask their screen.
private struct LeaveArenaKey: EnvironmentKey { static let defaultValue: @MainActor () -> Void = {} }
private struct ShareArenaKey: EnvironmentKey { static let defaultValue: @MainActor () -> Void = {} }
extension EnvironmentValues {
    var leaveArena: @MainActor () -> Void {
        get { self[LeaveArenaKey.self] }
        set { self[LeaveArenaKey.self] = newValue }
    }
    var shareArena: @MainActor () -> Void {
        get { self[ShareArenaKey.self] }
        set { self[ShareArenaKey.self] = newValue }
    }
}

/// "ENDS IN 18:42" in the top bar; amber for the last two minutes.
private struct EndsIn: View {
    let model: ArenaModel

    var body: some View {
        let isLast = model.isEndingSoon || model.isClosed
        VStack(alignment: .trailing, spacing: 0) {
            Text(isLast ? "Last games" : "Ends in").rcTextStyle(RCType.tag).foregroundStyle(isLast ? RCColor.warn : RCColor.textSoft)
            Text(verbatim: ArenaCopy.countdown(model.untilEnd)).rcTextStyle(RCType.clockCompact)
                .foregroundStyle(isLast ? RCColor.warn : RCColor.text)
        }
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isLast ? "Ends soon, last games" : "Ends in")
        .accessibilityValue(ArenaCopy.spoken(model.untilEnd))
        .accessibilityIdentifier("arena-ends")
    }
}

/// The rules, and what is not needed often.
private struct AboutArena: View {
    enum Choice { case share, report, end, leave }
    let model: ArenaModel
    let card: TournamentCard
    let choose: @MainActor (Choice) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text(verbatim: card.description).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                FactLine(facts: [
                    .init(name: "Format", value: ArenaCopy.format(card.durationMinutes)), .init(name: "Clock", value: card.clock.label),
                    .init(name: "Scoring", value: ArenaCopy.scoring(card.scoring)),
                ])
                ForEach(ArenaCopy.rules + [ArenaCopy.tieBreak], id: \.self) {
                    Text(verbatim: $0).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                if let host = model.room.snapshot?.tournament.host {
                    Text(verbatim: "Hosted by \(host.displayName)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 0) {
                if model.inviteURL != nil, card.phase(at: model.now) != .finishing {
                    RCMenuRow("Share the Invite Link", icon: .share) { choose(.share) }
                }
                if model.stage == .lobby, model.me?.canLeave == true {
                    RCMenuRow("Leave the Tournament", icon: .signOut) { choose(.leave) }
                }
                if model.reportTarget != nil { RCMenuRow("Report This Tournament", icon: .report) { choose(.report) } }
                if model.stage == .live, model.me?.isHost == true, !model.isClosed {
                    RCMenuRow("End the Arena", icon: .stop, isDanger: true) { choose(.end) }
                }
            }
        }
    }
}

private struct ArenaSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(spacing: RCSpacing.s12) {
                RCSkeleton(height: 120)
                ForEach(0..<7, id: \.self) { _ in RCSkeletonRow() }
                Spacer(minLength: 0)
            }
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
    }
}
