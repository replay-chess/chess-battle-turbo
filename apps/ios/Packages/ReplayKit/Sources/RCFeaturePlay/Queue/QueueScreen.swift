import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The search for an opponent, the match and "nobody there" (docs/native/analysis/10 §4).
struct QueueScreen: View {
    let link: QueueLink

    var body: some View {
        ScreenModel { QueueScreenModel(link, services: $0, navigator: $1) } content: { QueueView(screen: $0) }
    }
}

struct QueueView: View {
    let screen: QueueScreenModel
    @Environment(\.rcReduceMotion) private var reduceMotion

    private var search: QueueController { screen.search }
    private var model: QueueModel { search.model }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Play", action: back), title: QueueCopy.line(screen.timeControl, rated: model.match?.match.rated ?? true)) {}
            RCRule()
            PlayStage(board: screen.board, label: screen.boardLabel) { isCompact in
                opponentBar(isCompact)
            } bottom: { isCompact in
                RCPlayerBar(
                    screen.me, note: RCPlayerNote(myNote), clock: screen.timeControl.startFace, boardEdge: .top, isCompact: isCompact)
            } details: {
                details
            } footer: {
                footer
            }
        }
        .background(RCColor.bg)
        .task { await screen.start() }
        .onDisappear { search.stop() }
        .onChange(of: model.state) { screen.stateChanged() }
        .rcKeepsScreenOn(model.state.isSearch || model.state == .matched)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("queue-\(model.state.rawValue)")
        .accessibilityElement(children: .contain)
    }

    /// Back is Cancel while a search runs; after a match the game counts, so Back opens it.
    private func back() {
        switch model.state {
        case .matched: search.openGame()
        case .cancelling, .creating: break
        default: search.cancel()
        }
    }

    private var myNote: String {
        model.match.map { "You play \($0.match.you.title)" } ?? QueueCopy.colorWish(screen.link.color)
    }

    private func opponentBar(_ isCompact: Bool) -> some View {
        ZStack {
            RCPlayerBar(
                screen.opponent, note: opponentNote, clock: screen.timeControl.startFace, boardEdge: .bottom, isCompact: isCompact
            )
            .id(screen.opponent)
            .transition(reduceMotion ? .opacity : .offset(x: -RCSpacing.s12).combined(with: .opacity))
        }
        .rcAnimation(RCMotion.pop, value: screen.opponent)
    }

    private var opponentNote: RCPlayerNote {
        switch model.state {
        case .initializing, .searching, .widened: RCPlayerNote("Searching", pulses: true)
        case .timeout, .creating: RCPlayerNote("Nobody found")
        case .matched: RCPlayerNote(model.match.map { $0.match.you.opposite.title } ?? "")
        case .cancelling, .error, .offline: RCPlayerNote("Not searching")
        }
    }

    // MARK: The words

    private var details: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                heading
                switch model.state {
                case .initializing, .searching, .widened: searching
                case .matched: matched
                case .cancelling, .creating:
                    HStack(spacing: RCSpacing.s8) {
                        RCSpinner()
                        Text("One moment…").rcTextStyle(RCType.buttonSecondary)
                    }
                    .foregroundStyle(RCColor.textSoft)
                case .timeout, .error, .offline: EmptyView()
                }
            }
        }
    }

    private var heading: some View {
        let text = QueueCopy.heading(
            model, tc: screen.link.timeControl, clock: elapsedText(model.state == .timeout ? model.searched ?? 0 : search.elapsed),
            wait: wait.map(ClockText.countdown) ?? "")
        let (color, icon): (Color, RCIcon?) =
            switch model.state {
            case .matched: (RCColor.good, .selected)
            case .error: (RCColor.bad, .statusWarn)
            case .offline: (RCColor.warn, .offline)
            default: (RCColor.textSoft, nil)
            }
        return StageHeading(overline: text.overline, color: color, icon: icon, title: text.title, message: text.message)
    }

    /// How long a button has to wait, after too many aborted or too many bot games.
    private var wait: Milliseconds? {
        let until: Milliseconds? =
            switch model.failure?.kind {
            case .rateLimited(let at): at
            case .botFailed(let at): at
            default: nil
            }
        return until.map(search.left(until:)).flatMap { $0 > 0 ? $0 : nil }
    }

    @ViewBuilder private var searching: some View {
        FactRows(facts: [
            .init(name: "Time", value: QueueCopy.timeRow(model, tc: screen.link.timeControl)),
            .init(name: "Position", value: position),
            .init(name: "Rating", value: model.widened.map { QueueCopy.range($0.range) } ?? model.joined.map { QueueCopy.range($0.ticket.range) } ?? "Near yours"),
        ])
        if model.isRestarting { RCBanner(QueueCopy.restarting, kind: .warn) }
        if model.held != nil {
            RCBanner(QueueCopy.held(search.heldFor.map { ($0 + 999) / 1000 }))
        } else if let widened = model.widened {
            RCBanner(QueueCopy.widened(widened, pool: model.joined?.ticket.pool ?? screen.link.timeControl.pool))
        }
    }

    private var position: String {
        if model.joined == nil, screen.link.position == .legend { return "Legend position" }
        return QueueCopy.position(model.joined?.ticket.preview)
    }

    @ViewBuilder private var matched: some View {
        let studySeconds = model.joined?.ticket.studySeconds ?? 0
        if let match = model.match {
            if match.match.pairCap == true { RCBanner(QueueCopy.pairCapNote) }
            if match.match.merged, match.match.preset != screen.link.timeControl { RCBanner(QueueCopy.mergedNote) }
            if let start = screen.matchStart {
                HStack(spacing: RCSpacing.s12) {
                    if search.remaining > 0 {
                        RCCountdown(until: start, total: Double(match.total) / 1000)
                        Overline(QueueCopy.countdown(studySeconds: studySeconds))
                    } else {
                        RCSpinner(size: RCSize.iconControl)
                        VStack(alignment: .leading, spacing: RCSpacing.s2) {
                            Text("Starting").rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                            Text(verbatim: QueueCopy.ready(studySeconds: studySeconds)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        }
                    }
                }
                .frame(minHeight: RCSize.touchTarget)
            }
            if let preview = model.joined?.ticket.preview {
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: preview.name).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    Text(verbatim: QueueCopy.detail(preview)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: The buttons

    @ViewBuilder private var footer: some View {
        switch model.state {
        case .initializing, .searching, .widened: button(QueueCopy.cancel, .secondary, search.cancel)
        case .cancelling:
            RCButton(QueueCopy.cancel, kind: .secondary, size: .large, fills: true, isLoading: true, loadingTitle: "Cancelling…") {}
        case .creating: RCButton(QueueCopy.playBot, size: .large, fills: true, isLoading: true, loadingTitle: "Creating game…") {}
        case .matched:
            RCButton(QueueCopy.goToBoard, trailingIcon: .forward, size: .large, fills: true, action: search.openGame)
                .accessibilityHint("Opens the board by itself a second after the countdown.")
        case .offline: button(QueueCopy.backToPlay, .secondary, search.cancel)
        case .timeout:
            button(QueueCopy.playBot, .primary, screen.playBot)
            ButtonRow {
                button(QueueCopy.tryAgain, .secondary, search.retry)
                button(QueueCopy.backToPlay, .secondary, search.cancel)
            }
        case .error: errorButtons
        }
    }

    @ViewBuilder private var errorButtons: some View {
        switch model.failure?.kind {
        case .inGame(.some): button(QueueCopy.returnToGame, .primary, screen.returnToGame)
        case .moved: button(QueueCopy.searchHere, .primary, search.retry)
        case .botFailed: button(QueueCopy.tryAgain, .primary, screen.playBot).disabled(wait != nil)
        case .rateLimited: button(QueueCopy.tryAgain, .primary, search.retry).disabled(wait != nil)
        default: button(QueueCopy.tryAgain, .primary, search.retry)
        }
        button(QueueCopy.backToPlay, .secondary, search.cancel)
    }

    private func button(_ title: String, _ kind: RCButton.Kind, _ action: @escaping @MainActor () -> Void) -> some View {
        RCButton(title, kind: kind, size: .large, fills: true, action: action)
    }
}
