import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The open game: board, players, and what the moment needs under them. Everything is drawn from one `GameViewState`.
struct GameStageView: View {
    @Bindable var stage: GameStage
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var screenActive
    @Environment(\.accessibilityVoiceOverEnabled) private var hasVoiceOver

    var body: some View {
        // Read once: a picture shows one state.
        let game = stage.controller.game
        let view = game.viewState(serverNow: stage.controller.serverNow)
        let _ = stage.moment
        GeometryReader { screen in
            let isShortLandscape = screen.size.width > screen.size.height && screen.size.height < RCSize.compactStageHeight
            VStack(spacing: 0) {
                if !isShortLandscape { topBar(view) }
                GeometryReader { place in
                    let layout = StageLayout(place.size)
                    if layout.isSide {
                        side(game, view, layout, holdsTopBar: isShortLandscape)
                    } else {
                        stack(game, view, layout)
                    }
                }
            }
        }
        .modifier(GameSheets(stage: stage, back: back))
        .countsLateFrames()
        .onAppear { stage.appear { navigator.replace(.game(ref: $0)) } }
        .onDisappear { stage.disappear() }
        .onChange(of: game) { old, new in stage.changed(from: old, to: new) }
        .onChange(of: stage.completed != nil) { stage.completionArrived() }
        .task(id: stage.nextMoment) { await stage.watchTime() }
        .task(id: game.toast) { await stage.fadeToast() }
        .task(id: stage.note) { await stage.fadeNote() }
        .keepsScreenOn(game.isPlayingNow && screenActive)
        .accessibilityAction(.escape) { back() }
    }

    private func back() {
        if stage.live != nil, stage.controller.game.isPlayingNow {
            stage.question = .leave
        } else {
            navigator.pop()
        }
    }

    // MARK: Layouts

    private func stack(_ game: ClientGame, _ view: GameViewState, _ layout: StageLayout) -> some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                bar(top: true, game, view, layout)
                board(game, view)
                    .frame(maxWidth: showsCard(view) && !layout.isCompact ? layout.boardSide(zone: StageLayout.card) : nil)
                bar(top: false, game, view, layout)
            }
            .frame(maxWidth: RCSize.maxBoardPlay)
            .layoutPriority(1)
            if showsCard(view), !layout.isCompact {
                GameOverCard(stage: stage, view: view).frame(maxHeight: .infinity)
            } else {
                VStack(spacing: 0) {
                    strip(game, view)
                    StageZone(stage: stage, game: game, view: view, isCompact: layout.isCompact)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: RCSize.maxBoardPlay)
                .layoutPriority(1)
                Spacer(minLength: 0)
                bottom(game, view, layout).layoutPriority(1)
            }
        }
        .frame(maxWidth: .infinity)
        .onChange(of: showsCard(view) && layout.isCompact, initial: true) { _, isDue in
            // On a short screen the card would push the board away: it opens over it, once.
            if isDue { stage.openCardOnce() }
        }
    }

    private func side(_ game: ClientGame, _ view: GameViewState, _ layout: StageLayout, holdsTopBar: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(spacing: 0) {
                bar(top: true, game, view, layout)
                board(game, view)
                bar(top: false, game, view, layout)
            }
            .frame(width: layout.boardSide(zone: 0))
            .frame(maxHeight: .infinity, alignment: .center)
            RCRule(axis: .vertical)
            VStack(spacing: 0) {
                if holdsTopBar { topBar(view) }
                if showsCard(view) {
                    GameOverCard(stage: stage, view: view).frame(maxHeight: .infinity)
                } else {
                    MoveListPanel(stage: stage, game: game).frame(maxHeight: .infinity)
                    VStack(spacing: 0) {
                        if view.zone == .viewing { viewingBar(game) }
                        StageZone(stage: stage, game: game, view: view, isCompact: layout.isCompact)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutPriority(1)
                    bottom(game, view, layout).layoutPriority(1)
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func showsCard(_ view: GameViewState) -> Bool { view.zone == .result && !stage.isBrowsing }

    // MARK: Parts

    private func topBar(_ view: GameViewState) -> some View {
        RCTopBar(.back(label: "Back", action: back), title: stage.title) {
            if view.zone == .result {
                RCButton(stage.isBrowsing ? "Result" : "Moves", kind: .text, size: .small) { stage.toggleBrowsing() }
                    .accessibilityIdentifier("game-browse")
            }
        }
    }

    private func board(_ game: ClientGame, _ view: GameViewState) -> some View {
        RCBoardView(stage.board(game, view, premoves: services.prefs.value.board.premove != .off, whiteBelow: whiteBelow), onEvent: stage.boardDid)
    }

    private var whiteBelow: Bool { services.prefs.value.board.orientation == .white }

    private func bar(top: Bool, _ game: ClientGame, _ view: GameViewState, _ layout: StageLayout) -> some View {
        let isMineBelow = stage.orientation(view, whiteBelow: whiteBelow) == view.me.side
        let isMe = top != isMineBelow
        let bar = isMe ? view.me : view.opponent
        return PlayerSeat(stage: stage, game: game, view: view, bar: bar, isMe: isMe, isTop: top, isCompact: layout.isCompact)
    }

    @ViewBuilder
    private func strip(_ game: ClientGame, _ view: GameViewState) -> some View {
        if view.zone == .viewing, game.state.phase != .ended {
            viewingBar(game)
        } else if !stage.sans.isEmpty {
            RCMoveStrip(
                RCMoveItem.list(stage.sans, startPly: game.state.startPly), current: game.view ?? game.state.absolutePly,
                onSelect: { stage.show(ply: $0) }, onList: { stage.sheet = .moves })
        }
    }

    private func viewingBar(_ game: ClientGame) -> some View {
        let label = GameCopy.viewing(ply: game.view ?? 0, startPly: game.state.startPly, sans: stage.sans)
        let isRunning = game.state.tc != nil && game.state.clocks.run != nil
        return RCViewingBar(
            "Viewing \(label)\(isRunning ? " · clock running" : "")", isFlashing: game.flashBackToLive || stage.device?.movedWhileViewing == true
        ) { stage.show(ply: nil) }
    }

    @ViewBuilder
    private func bottom(_ game: ClientGame, _ view: GameViewState, _ layout: StageLayout) -> some View {
        VStack(spacing: 0) {
            GameOffers(stage: stage, view: view)
            if hasVoiceOver, view.board.input == .move {
                RCMoveField(fen: view.board.fen) { stage.controller.move($0) }.padding(.horizontal, RCSpacing.s16).padding(.vertical, RCSpacing.s8)
            }
            GameControls(stage: stage, game: game, view: view)
        }
    }
}

/// The moves of a wide screen, always in sight.
private struct MoveListPanel: View {
    let stage: GameStage
    let game: ClientGame

    var body: some View {
        let sans = stage.sans
        if sans.isEmpty {
            Color.clear
        } else {
            let current = game.view ?? game.state.absolutePly
            ScrollViewReader { scroll in
                ScrollView {
                    RCMoveList(
                        RCMoveItem.list(sans, startPly: game.state.startPly), earlier: stage.earlierMoves, current: current,
                        onSelect: { stage.show(ply: $0) }
                    )
                    .padding(.horizontal, RCSpacing.s16).padding(.vertical, RCSpacing.s8)
                }
                .scrollBounceBehavior(.basedOnSize)
                // A row of the list has the number of its move.
                .onChange(of: current, initial: true) { withAnimation { scroll.scrollTo((current + 1) / 2) } }
            }
        }
    }
}

/// One player: who it is, how they are, and their clock.
private struct PlayerSeat: View {
    let stage: GameStage
    let game: ClientGame
    let view: GameViewState
    let bar: GameViewState.Bar
    let isMe: Bool
    let isTop: Bool
    let isCompact: Bool
    @Environment(\.services) private var services

    var body: some View {
        let seat = game.state.players[bar.side]
        if bar.state == .skeleton {
            RCPlayerBarSkeleton(isCompact: isCompact)
        } else {
            RCPlayerBar(
                player(seat), note: GameCopy.note(bar, showsMaterial: services.prefs.value.pieces.materialDiff), outcome: outcome,
                away: away(seat), isDimmed: bar.state == .disconnected, isToMove: view.tick == bar.side || (view.tick == nil && bar.sub == .yourMove),
                clock: stage.clock(bar.side, game), clockLabel: "\(name(seat))’s clock", boardEdge: isTop ? .bottom : .top, isCompact: isCompact)
        }
    }

    private func name(_ seat: GamePlayer) -> String { isMe || stage.playsAs == nil ? seat.displayName : stage.seats.opponent }

    private func player(_ seat: GamePlayer) -> RCPlayer {
        var rating: String?
        if let playsAs = stage.playsAs {
            if isMe { rating = "as \(playsAs.me)" }
        } else if let value = seat.rating, !(seat.isBot && seat.displayName.contains("\(value)")) {
            rating = seat.isBot ? "≈\(value)" : GameCopy.rating(value, isProvisional: seat.provisional == true)
        }
        return RCPlayer(
            name(seat), rating: rating, avatar: seat.avatarUrl.flatMap(URL.init(string:)), seed: seat.ref, look: seat.isBot ? .neutral : .person)
    }

    private var outcome: RCPlayerOutcome? {
        switch bar.tag {
        case .won: .won
        case .lost: .lost
        case .draw: .draw
        case nil: nil
        }
    }

    private func away(_ seat: GamePlayer) -> RCPlayerAway? {
        guard !isMe, view.zone == .opponentAway, let end = seat.graceEndsAt else { return nil }
        return RCPlayerAway(until: stage.date(end))
    }
}

extension View {
    /// Only in a debug build that is started for it.
    @ViewBuilder
    fileprivate func countsLateFrames() -> some View {
        #if DEBUG && os(iOS)
            if FrameMeter.isOn { modifier(FrameMeter()) } else { self }
        #else
            self
        #endif
    }

    /// The screen does not go dark while the person thinks about a move.
    @ViewBuilder
    fileprivate func keepsScreenOn(_ isOn: Bool) -> some View {
        #if os(iOS)
            onChange(of: isOn, initial: true) { UIApplication.shared.isIdleTimerDisabled = $1 }
                .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        #else
            self
        #endif
    }
}
