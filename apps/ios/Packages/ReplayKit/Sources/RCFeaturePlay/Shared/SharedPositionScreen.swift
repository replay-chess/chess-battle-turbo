import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

struct SharedPositionScreen: View {
    let code: String

    var body: some View {
        ScreenModel { SharedPositionModel(code, services: $0, navigator: $1) } content: { SharedPositionView(model: $0) }
    }
}

struct SharedPositionView: View {
    let model: SharedPositionModel
    @Environment(\.services) private var services
    @Environment(\.toasts) private var toasts
    @State private var isSharing = false
    @State private var asksToStop = false

    var body: some View {
        content
            .topBarTitle("Shared Position")
            .topBarTrailing { reportButton }
            .onAppear { model.toast = { [toasts] in toasts?.show($0) } }
            .task(id: Viewer(ref: services.session.me?.user.ref, isMember: services.session.isMember)) { await model.load() }
            .rcDialog(
                isPresented: $asksToStop, title: "Stop Sharing?", message: "The link stops working for everybody who has it.",
                confirm: "Stop Sharing", isDanger: true
            ) { model.stopSharing() }
    }

    private struct Viewer: Equatable {
        var ref: String?
        var isMember: Bool
    }

    /// Other people write notes and names: every shared position can be reported.
    @ViewBuilder private var reportButton: some View {
        if case .loaded(let s) = model.phase, !model.isOwner(s) {
            RCIconButton(.report, label: "Report This Position", kind: .ghost, action: model.report)
        }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: StageSkeleton()
        case .failed(let error): LoadFailed(error: error, what: "The Position") { await model.load() }
        case .missing: missing
        case .loaded(let position): stage(position)
        }
    }

    private func stage(_ s: SharedPosition) -> some View {
        let face = RCClockFace.idle(s.defaultTc.initialSeconds * 1000)
        return PlayStage(
            board: BoardModel(fen: s.fen, orientation: s.sideToMove), label: SharedPositionCopy.board(s), room: .part(0.5)
        ) { isCompact in
            RCPlayerBar(
                RCPlayer("Opponent", look: .neutral, initials: "?"), note: RCPlayerNote("Friend or bot"), clock: face, boardEdge: .bottom,
                isCompact: isCompact)
        } bottom: { isCompact in
            RCPlayerBar(model.me(s), note: RCPlayerNote(s.sideToMove.title), clock: face, boardEdge: .top, isCompact: isCompact)
        } details: {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                words(s)
                if model.isOwner(s) { owner }
                notes
            }
        } footer: {
            footer(s)
        }
    }

    @ViewBuilder private func words(_ s: SharedPosition) -> some View {
        StageHeading(overline: SharedPositionCopy.overline(s, isOwner: model.isOwner(s)), title: s.title ?? SharedPositionCopy.untitled)
        RCFlow(spacing: RCSpacing.s6) {
            ForEach(SharedPositionCopy.tags(s), id: \.self) { RCTag($0) }
        }
        .accessibilityElement(children: .combine)
        if let note = s.note, !note.isEmpty {
            Text(verbatim: "“\(note)”").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        Text(verbatim: explanation).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var explanation: String {
        switch model.viewer {
        case .guest: SharedPositionCopy.guest
        case .member: SharedPositionCopy.explain
        case .paywall(let reason): MemberText.message(reason, to: "play this position against a friend or the bot")
        }
    }

    private var owner: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            LinkField(url: model.url, justCopied: model.justCopied, copied: model.copied)
            RCButtonRow {
                RCButton("Share…", icon: .share, kind: .secondary, fills: true) { isSharing = true }
                    .rcShareSheet(isPresented: $isSharing, text: "A chess position on ReplayChess", url: model.url)
                RCButton(
                    "Stop Sharing", kind: .dangerOutline, fills: true, isLoading: model.running == .stopSharing
                ) { asksToStop = true }
            }
        }
    }

    @ViewBuilder private var notes: some View {
        if let problem = model.problem { RCBanner(problem, kind: .bad) }
        if let end = model.waitUntil { WaitLine(end: end) { HubCopy.rateLimited($0) } }
        if let game = model.liveGame {
            RCBanner(HubCopy.liveGameFirst, kind: .bad, action: (QueueCopy.returnToGame, { @MainActor in model.open(.game(ref: game)) }))
        }
    }

    @ViewBuilder private func footer(_ s: SharedPosition) -> some View {
        switch model.viewer {
        case .member:
            RCButtonRow {
                RCButton(
                    "Challenge a Friend", size: .large, fills: true, isLoading: model.running == .challenge, loadingTitle: HubCopy.creatingLink
                ) { model.challengeFriend(s) }
                RCButton(
                    "Play vs Bot", kind: .secondary, size: .large, fills: true, isLoading: model.running == .bot,
                    loadingTitle: HubCopy.creating
                ) { model.playBot(s) }
            }
            .disabled(model.waitUntil != nil)
        case .paywall(let reason):
            RCButton(MemberText.button(reason), size: .large, fills: true) { model.openPaywall(reason) }
        case .guest:
            RCButtonRow {
                RCButton("Sign In", size: .large, fills: true) { model.open(.signIn) }
                RCButton("Create Account", kind: .secondary, size: .large, fills: true) { model.open(.signUp) }
            }
        }
    }

    private var missing: some View {
        PlayStage(board: BoardModel(fen: FEN.initial, isDimmed: true), label: "Empty board", room: .part(0.45)) { isCompact in
            RCPlayerBar(
                RCPlayer("Opponent", look: .neutral, initials: "?"), note: RCPlayerNote("Friend or bot"), clock: .untimed, boardEdge: .bottom,
                isCompact: isCompact)
        } bottom: { isCompact in
            RCPlayerBar(ownPlayer(services), clock: .untimed, boardEdge: .top, isCompact: isCompact)
        } details: {
            StageHeading(
                overline: "Not found", color: RCColor.bad, title: "This Position Isn’t Available",
                message: "The link may be old, or the person who shared it removed it.")
        } footer: {
            RCButton("Browse Legend Positions", size: .large, fills: true) { model.open(.legendPositions) }
        }
        .accessibilityIdentifier("shared-position-missing")
    }
}
