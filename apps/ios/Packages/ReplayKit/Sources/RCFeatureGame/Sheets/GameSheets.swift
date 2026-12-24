import RCBoard
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// Everything that opens over the game: one thing at a time, and never over the running clock without saying so.
struct GameSheets: ViewModifier {
    @Bindable var stage: GameStage
    let back: @MainActor () -> Void
    /// What a menu row opens, once the menu is gone.
    @State private var next: (@MainActor () -> Void)?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    func body(content: Content) -> some View {
        content
            .rcSheet(isPresented: shown(.moves), title: "Moves", height: .medium) { moves }
            .rcSheet(isPresented: shown(.more), title: "More", onClosed: runNext) {
                MoreMenu(stage: stage, close: closeThen)
            }
            .rcSheet(isPresented: shown(.board), title: "Board settings", height: .large) { BoardSheet(isClockRunning: isClockRunning) }
            .rcSheet(isPresented: shown(.share), title: "Share or Download This Game") { ShareSheet(stage: stage) }
            .rcSheet(isPresented: shown(.watch), title: "Watch Another Game", height: .medium, onClosed: runNext) {
                LiveGamesSheet(current: stage.ref, close: closeThen)
            }
            .rcSheet(isPresented: shown(.result), height: .large, onClosed: runNext) {
                // The card scrolls inside and keeps its buttons in sight, so it takes the height of the sheet.
                GameOverCard(stage: stage, view: stage.controller.view, leave: closeThen)
                    .containerRelativeFrame(.vertical) { height, _ in max(0, height - RCSpacing.s8 - RCSpacing.s12) }
                    .padding(.horizontal, -RCSpacing.sheetPadding)
            }
            .rcDialog(
                isPresented: asks(.resign), title: "Resign this game?", message: GameCopy.resignMessage(stage.seats, stage.state, isReviewed: stage.isOnServer),
                confirm: "Resign", cancel: "Keep Playing"
            ) { stage.controller.resign() }
            .rcDialog(
                isPresented: asks(.abort), title: "Abort this game?", message: "Nobody wins, and it is not rated.", confirm: "Abort Game",
                cancel: "Keep Playing"
            ) { stage.controller.abort() }
            .rcDialog(
                isPresented: asks(.leave), title: "Leave this game?", message: GameCopy.leaveMessage(stage.state), confirm: "Leave",
                cancel: "Keep Playing"
            ) { navigator.pop() }
            .rcDialog(
                isPresented: asks(.restart), title: LegendCopy.restartTitle, message: LegendCopy.restartMessage, confirm: "Restart",
                cancel: "Keep Playing"
            ) { Task { await stage.playAgain(.restart) { navigator.showPaywall($0) } } }
    }

    private func shown(_ sheet: GameStage.Sheet) -> Binding<Bool> {
        Binding { stage.sheet == sheet } set: { isShown in
            if isShown { stage.sheet = sheet } else if stage.sheet == sheet { stage.sheet = nil }
        }
    }

    private func asks(_ question: GameStage.Question) -> Binding<Bool> {
        Binding { stage.question == question } set: { if !$0, stage.question == question { stage.question = nil } }
    }

    private func closeThen(_ action: @escaping @MainActor () -> Void) {
        next = action
        stage.sheet = nil
    }

    private func runNext() {
        let action = next
        next = nil
        action?()
    }

    private var isClockRunning: Bool { stage.state.phase == .playing && stage.state.tc != nil && stage.state.clocks.run == stage.mySide }

    private var moves: some View {
        let game = stage.controller.game
        return RCMoveList(
            RCMoveItem.list(stage.sans, startPly: game.state.startPly), earlier: stage.earlierMoves, current: game.view ?? game.state.absolutePly
        ) { ply in
            stage.show(ply: ply)
            stage.sheet = nil
        }
    }
}

/// "More": what a game needs now and then.
private struct MoreMenu: View {
    let stage: GameStage
    /// Closes the menu, then does it.
    let close: (@escaping @MainActor () -> Void) -> Void
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        let view = stage.controller.view
        let isPlaying = stage.controller.game.isPlayingNow
        VStack(spacing: 0) {
            if let legend = stage.legend { header(legend) }
            if let position = stage.state.position, stage.legend == nil { header(position) }
            if !stage.sans.isEmpty { RCMenuRow("Moves", icon: .moveList) { close { stage.sheet = .moves } } }
            RCMenuRow("Flip Board", icon: .flipBoard) { close { stage.isFlipped.toggle() } }
            if stage.legend != nil, isPlaying, let device = stage.device {
                let isOn = device.bot.allowsAssists
                RCMenuRow("Hints and Undo", icon: .hint, note: isOn ? nil : LegendCopy.assistsNote, isOn: isOn) { close { device.bot.setAssists(!isOn) } }
                if isOn { RCMenuRow("Restart", icon: .rematch) { close { stage.question = .restart } } }
            }
            RCMenuRow("Sound · \(isSoundOn ? "On" : "Off")", icon: isSoundOn ? .soundOn : .soundOff) { toggleSound() }
            RCMenuRow("Board settings", icon: .settingsBoard) { close { stage.sheet = .board } }
            if !isPlaying, !stage.isBot { people }
            if isShareable { RCMenuRow("Share or Download This Game", icon: .share) { close { stage.sheet = .share } } }
            if stage.mySide != nil, !stage.isBot { RCMenuRow("Report This Game", icon: .report) { close { report() } } }
            if isPlaying {
                if canAbort(view) {
                    RCMenuRow("Abort Game", icon: .close, isDanger: true) { close { stage.question = .abort } }
                } else if stage.state.phase == .playing {
                    RCMenuRow("Resign…", icon: .resign, isDanger: true) { close { stage.question = .resign } }
                }
            }
        }
    }

    private var isShareable: Bool { stage.mySide == nil || stage.state.phase == .ended }

    private func report() {
        guard let player = stage.state.players[stage.seats.opponentSide].ref else { return }
        navigator.present(.report(.game(ref: stage.ref, playerRef: player, name: stage.seats.opponent)))
    }

    private func canAbort(_ view: GameViewState) -> Bool { view.actions == .abort || stage.device?.bot.game.canAbort == true }

    @ViewBuilder
    private var people: some View {
        ForEach([stage.state.players.w, stage.state.players.b].filter { !$0.isBot && $0.ref != services.session.me?.user.ref }, id: \.displayName) { player in
            if let ref = player.ref {
                RCMenuRow("Profile of \(player.displayName)", icon: .tabProfile) { close { navigator.push(.playerRef(ref)) } }
            }
        }
    }

    private func header(_ legend: LegendGame) -> some View {
        head(
            stage.state.position?.name ?? "\(legend.heroName) vs \(legend.opponentName)",
            "\(LegendCopy.subtitle(legend, clock: stage.state.tc?.label)). \(LegendCopy.saved)")
    }

    private func header(_ position: GamePosition) -> some View {
        head(position.name, [position.event, position.year.map(String.init), position.afterLabel].compactMap { $0 }.joined(separator: " · "))
    }

    private func head(_ title: String, _ note: String) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: title).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
            if !note.isEmpty { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, RCSpacing.s12)
        .accessibilityElement(children: .combine)
    }

    // MARK: Sound

    private var isSoundOn: Bool { services.prefs.value.sound.volume > 0 && services.prefs.value.sound.board }

    private func toggleSound() {
        let turnOn = !isSoundOn
        services.prefs.update {
            $0.sound.board = turnOn
            if turnOn, $0.sound.volume == 0 { $0.sound.volume = SoundPreferences().volume }
        }
        if turnOn { services.sounds.play(.move) }
    }
}
