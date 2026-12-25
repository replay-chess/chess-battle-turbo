import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

struct ChallengeShareScreen: View {
    let code: String

    var body: some View {
        ScreenModel { ChallengeShareModel(code, services: $0, navigator: $1) } content: { ChallengeShareView(model: $0) }
    }
}

struct ChallengeShareView: View {
    let model: ChallengeShareModel
    @Environment(\.toasts) private var toasts
    @Environment(\.scenePhase) private var scenePhase
    @State private var isSharing = false

    var body: some View {
        content
            .topBarTitle(model.challenge.map { "Friend Game · \(ChallengeCopy.clock($0))" } ?? "Friend Game")
            .onAppear {
                model.toast = { [toasts] in toasts?.show($0) }
                model.appear()
            }
            .onDisappear { model.disappear() }
            .task { await model.load() }
            .task(id: model.phase) { await model.waitForTheEnd() }
            .onChange(of: scenePhase) { if scenePhase == .active { Task { await model.load() } } }
    }

    @ViewBuilder private var content: some View {
        if let challenge = model.challenge, model.phase != .loading, model.phase != .missing {
            stage(challenge)
        } else {
            switch model.phase {
            case .failed(let error): LoadFailed(error: error, what: "The Challenge") { await model.load() }
            case .missing:
                ScrollView {
                    RCEmptyState(
                        "This Game Doesn’t Exist", message: "It may have been cancelled, or the link is mistyped.", icon: .tabPlay,
                        art: .error404, primary: .init("Back to Play", run: model.openHub))
                }
            default: StageSkeleton(room: .part(Self.boardPart))
            }
        }
    }

    private static let boardPart: CGFloat = 0.44

    private func stage(_ c: Challenge) -> some View {
        let isJoined = if case .joined = model.phase { true } else { false }
        let side = ChallengeCopy.creatorSide(c)
        let face = RCClockFace.idle(c.tc.initialSeconds * 1000)
        return PlayStage(
            board: BoardModel(fen: c.position?.fen ?? FEN.initial, orientation: side ?? .white, isDimmed: !isJoined),
            label: ChallengeCopy.board(c), room: .part(Self.boardPart), hasFooter: hasFooter
        ) { isCompact in
            RCPlayerBar(
                RCPlayer("Your friend", look: .neutral, initials: "?"),
                note: RCPlayerNote(isJoined ? "Joined" : "Not joined yet", pulses: model.phase == .waiting), clock: face, boardEdge: .bottom,
                isCompact: isCompact)
        } bottom: { isCompact in
            RCPlayerBar(
                model.me, note: RCPlayerNote("\(ChallengeCopy.side(side)) · you"), clock: face, boardEdge: .top, isCompact: isCompact)
        } details: {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                StageHeading(
                    overline: ChallengeCopy.overline(c, to: nil), title: ChallengeCopy.title,
                    message: model.opponentName.map(ChallengeCopy.sendTo))
                details
                if let problem = model.problem { RCBanner(problem, kind: .bad) }
            }
        } footer: {
            footer
        }
    }

    // MARK: The words

    @ViewBuilder private var details: some View {
        switch model.phase {
        case .waiting:
            link
            waiting
            QRCode(url: model.url)
            RCButton("Cancel Challenge", kind: .text, isLoading: model.isCancelling, loadingTitle: "Cancelling…", action: model.cancel)
        case .joined:
            RCBanner("Your friend joined", kind: .good)
        case .expired:
            StateLine(overline: "Link expired", color: RCColor.warn, text: ChallengeCopy.expired)
        case .cancelled:
            StateLine(overline: "Cancelled", color: RCColor.textSoft, text: ChallengeCopy.cancelled)
        case .loading, .failed, .missing: EmptyView()
        }
    }

    private var link: some View {
        VStack(alignment: .leading, spacing: RCSpacing.fieldGap) {
            Overline("Your Link")
            LinkField(url: model.url, justCopied: model.justCopied, copied: model.copied)
            if model.justCopied {
                HStack(spacing: RCSpacing.s6) {
                    RCIcon.selected.scaled(size: RCSize.iconControl)
                    Text(verbatim: ChallengeCopy.copiedLine).rcTextStyle(RCType.ui)
                }
                .foregroundStyle(RCColor.good)
            }
        }
    }

    private var waiting: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                RCSpinner().alignmentGuide(.firstTextBaseline) { $0[.bottom] - RCSpacing.s2 }
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: "Waiting for your friend · \(elapsedText(model.waited))").rcTextStyle(RCType.button)
                        .foregroundStyle(RCColor.text)
                    Text(verbatim: ChallengeCopy.waitingNote).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(RCSpacing.cardPaddingCompact)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RCColor.bg, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Waiting for your friend. \(ChallengeCopy.waitingNote)")
        .accessibilityIdentifier("challenge-waiting")
    }

    // MARK: The buttons

    private var hasFooter: Bool { ![.loading, .missing].contains(model.phase) }

    @ViewBuilder private var footer: some View {
        switch model.phase {
        case .waiting:
            RCButton("Share Link", icon: .share, size: .large, fills: true) { isSharing = true }
                .rcShareSheet(isPresented: $isSharing, text: model.challenge.map(ChallengeCopy.shareText) ?? "", url: model.url)
        case .joined:
            RCButton("Go to the Board", trailingIcon: .forward, size: .large, fills: true, action: model.openGame)
        case .expired, .cancelled:
            RCButton(
                model.phase == .expired ? "Create a New Link" : "New Link", size: .large, fills: true, isLoading: model.isCreating,
                loadingTitle: HubCopy.creatingLink, action: model.createAgain)
            RCButton("Back to Play", kind: .secondary, size: .large, fills: true, action: model.openHub)
        case .loading, .failed, .missing: EmptyView()
        }
    }
}

private struct StateLine: View {
    let overline: String
    let color: Color
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            Overline(overline, color: color)
            Text(verbatim: text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
