import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Somebody's challenge link (docs/native/analysis/10 §5.2). It opens without an account.
struct ChallengeAcceptScreen: View {
    let code: String

    var body: some View {
        ScreenModel { ChallengeAcceptModel(code, services: $0, navigator: $1) } content: { ChallengeAcceptView(model: $0) }
    }
}

struct ChallengeAcceptView: View {
    let model: ChallengeAcceptModel
    @Environment(\.services) private var services
    @Environment(\.toasts) private var toasts
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
            .topBarTitle("Challenge")
            .onAppear { model.toast = { [toasts] in toasts?.show($0) } }
            // Again after signing in, and when the membership begins.
            .task(id: Viewer(ref: services.session.me?.user.ref, isMember: services.session.isMember)) { await model.load() }
            .onChange(of: scenePhase) { if scenePhase == .active { Task { await model.load() } } }
    }

    private struct Viewer: Equatable {
        var ref: String?
        var isMember: Bool
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: StageSkeleton(room: .part(Self.boardPart))
        case .failed(let error): LoadFailed(error: error, what: "The Challenge") { await model.load() }
        case .missing(let reason): dead(reason)
        case .loaded(let challenge):
            let state = model.state(challenge)
            if case .unavailable(let reason) = state { dead(reason) } else { stage(challenge, state) }
        }
    }

    private static let boardPart: CGFloat = 0.42

    // MARK: A link that works

    private func stage(_ c: Challenge, _ state: JoinState) -> some View {
        let mine = ChallengeCopy.inviteeSide(c)
        let face = RCClockFace.idle(c.tc.initialSeconds * 1000)
        return PlayStage(
            board: BoardModel(fen: c.position?.fen ?? FEN.initial, orientation: mine ?? .white), label: ChallengeCopy.board(c),
            room: .part(Self.boardPart)
        ) { isCompact in
            if state == .own {
                RCPlayerBar(
                    RCPlayer("Your friend", look: .neutral, initials: "?"), note: RCPlayerNote("joins from your link"), clock: face,
                    boardEdge: .bottom, isCompact: isCompact)
            } else {
                RCPlayerBar(
                    creator(c), note: creatorNote(c, state), clock: face, boardEdge: .bottom, isCompact: isCompact)
            }
        } bottom: { isCompact in
            RCPlayerBar(
                model.me, note: RCPlayerNote(ChallengeCopy.side(state == .own ? ChallengeCopy.creatorSide(c) : mine)), clock: face,
                boardEdge: .top, isCompact: isCompact)
        } details: {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                words(c, state)
                if let problem = model.problem {
                    RCBanner(
                        problem.text, kind: .bad,
                        action: problem.gameRef.map { ref in (QueueCopy.returnToGame, { @MainActor in model.open(.game(ref: ref)) }) })
                }
            }
        } footer: {
            footer(c, state)
        }
    }

    private func creator(_ c: Challenge) -> RCPlayer {
        RCPlayer(
            c.creator.displayName, rating: c.creator.rating.map { RatingText.text($0, isProvisional: c.creator.provisional) },
            avatar: c.creator.avatarUrl.flatMap(URL.init(string:)), seed: c.creator.ref)
    }

    private func creatorNote(_ c: Challenge, _ state: JoinState) -> RCPlayerNote {
        let side = ChallengeCopy.side(ChallengeCopy.creatorSide(c))
        if case .started = state { return RCPlayerNote(side) }
        return RCPlayerNote("\(side) · waiting for you", pulses: true)
    }

    @ViewBuilder private func words(_ c: Challenge, _ state: JoinState) -> some View {
        switch state {
        case .own:
            StageHeading(
                overline: "Your own link", title: "Share This Link With a Friend",
                message: "You created this challenge. It opens for whoever you send it to.")
        case .started:
            StageHeading(
                overline: "Already started", title: "Someone Else Joined First",
                message: "\(c.creator.displayName)’s challenge is being played. You can watch it.")
        case .guest, .paywall, .ready, .mine, .unavailable:
            StageHeading(overline: ChallengeCopy.acceptOverline(c), title: ChallengeCopy.challengesYou(c), message: ChallengeCopy.acceptBody(c))
            FactRows(facts: [
                .init(
                    name: "From", value: c.creator.displayName,
                    detail: c.creator.rating.map { RatingText.text($0, isProvisional: c.creator.provisional) }),
                .init(name: "Time", value: ChallengeCopy.clockLong(c)),
                .init(name: "Colour", value: ChallengeCopy.colourLine(c)),
            ])
            if case .paywall(let reason) = state {
                Text(verbatim: MemberText.message(reason, to: "accept \(c.creator.displayName)’s challenge"))
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if state != .guest {
                RCButton("Report \(c.creator.displayName)", icon: .report, kind: .text) { model.report(c) }
            }
        }
    }

    // MARK: The buttons

    @ViewBuilder private func footer(_ c: Challenge, _ state: JoinState) -> some View {
        switch state {
        case .ready:
            RCButton(
                ChallengeCopy.accept, icon: .tabPlay, size: .large, fills: true, isLoading: model.accepting != .no,
                loadingTitle: model.accepting == .stillJoining ? "Still joining…" : "Joining…", action: model.accept
            )
            .accessibilityIdentifier("challenge-accept")
            RCButton("Decline", kind: .text, isLoading: model.isDeclining, action: model.decline)
        case .guest:
            RCButton(ChallengeCopy.signIn(c.creator.displayName), size: .large, fills: true) { model.open(.signIn) }
            RCButton("New Here? Create an Account", kind: .secondary, size: .large, fills: true) { model.open(.signUp) }
            Text("You’ll come straight back to this challenge.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                .multilineTextAlignment(.center)
        case .paywall(let reason):
            RCButton(MemberText.button(reason), size: .large, fills: true) { model.openPaywall(reason) }
        case .own:
            RCButton("Back to the Link", size: .large, fills: true) { model.open(.challenge(code: model.code)) }
        case .started(let game):
            if let game {
                RCButton("Watch the Game", icon: .spectate, size: .large, fills: true) { model.open(.game(ref: game)) }
            }
            RCButton("Play Someone Else", kind: .secondary, size: .large, fills: true, action: model.openHub)
        case .mine(let game):
            RCButton("Go to the Board", trailingIcon: .forward, size: .large, fills: true) { model.open(.game(ref: game)) }
        case .unavailable: EmptyView()
        }
    }

    // MARK: A link that leads nowhere

    /// Neutral: nothing of a dead link is shown, not even who sent it.
    private func dead(_ reason: JoinState.Reason) -> some View {
        PlayStage(board: BoardModel(fen: FEN.initial, isDimmed: true), label: "Empty board", room: .part(Self.boardPart)) { isCompact in
            RCPlayerBar(
                RCPlayer("Opponent", look: .neutral, initials: "?"), clock: .untimed, boardEdge: .bottom, isCompact: isCompact)
        } bottom: { isCompact in
            RCPlayerBar(model.me, clock: .untimed, boardEdge: .top, isCompact: isCompact)
        } details: {
            StageHeading(
                overline: reason == .expired ? "Link expired" : "Unavailable", color: reason == .expired ? RCColor.warn : RCColor.bad,
                title: reason == .expired ? "This Link Has Expired" : "This Game Doesn’t Exist",
                message: ChallengeCopy.dead(reason))
        } footer: {
            RCButton("Find Another Game", size: .large, fills: true, action: model.openHub)
        }
        .accessibilityIdentifier("challenge-unavailable")
    }
}
