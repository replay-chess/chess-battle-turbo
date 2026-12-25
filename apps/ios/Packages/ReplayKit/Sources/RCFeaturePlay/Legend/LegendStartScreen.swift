import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// Opens a practice game from a legend position (docs/native/analysis/10 §3): the unfinished one when there is one, else a
/// new one. The screen shows for a moment only, unless something goes wrong.
@MainActor @Observable
final class LegendStartModel {
    enum Phase: Hashable {
        case starting
        case gone
        /// "The game didn’t start. Request abc."
        case failed(String)
        case wait(until: Date)
        case paywall(PaywallReason)
    }

    struct Board: Hashable {
        var fen: String
        var side: Side
        var title: String
        var note: String
        var label: String
    }

    private(set) var phase = Phase.starting
    private(set) var board: Board?
    /// Rises with every try.
    private(set) var attempt = 0

    let slug: String
    let entry: LegendEntry
    let color: ColorChoice?
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var keys = IntentKey()

    init(slug: String, entry: LegendEntry, color: ColorChoice?, services: AppServices, navigator: any Navigator) {
        self.slug = slug
        self.entry = entry
        // Random is decided here: the server knows only sides.
        self.color = color.map { $0 == .random ? (Bool.random() ? .white : .black) : $0 }
        self.services = services
        self.navigator = navigator
    }

    func start() async {
        phase = .starting
        async let picture: Void = loadBoard()
        await openGame()
        await picture
    }

    private func openGame() async {
        guard services.session.isMember else {
            if let reason = services.session.me?.entitlement.paywallReason { phase = .paywall(reason) }
            return
        }
        let game = NewGame(
            mode: .legend, start: .legendPosition(slug: slug), color: color?.forNewGame ?? .auto, tc: nil,
            reason: entry == .next ? .next : .new, entry: entry)
        do {
            if entry != .next, let open = try? await services.api.value(.legendResume(slug)).gameRef {
                guard !Task.isCancelled else { return }
                return navigator.replace(.game(ref: open))
            }
            let created: CreatedGame<GameState> = try await services.api.value(.createGame(game, key: keys.key(for: game)))
            keys.finish()
            guard !Task.isCancelled else { return }
            navigator.replace(.game(ref: created.game.state.ref))
        } catch {
            failed(error)
        }
    }

    private func failed(_ error: APIError) {
        guard error.code != .cancelled else { return }
        if let reason = error.paywallReason {
            phase = .paywall(reason)
        } else if error.status == 404 {
            phase = .gone
        } else if error.status == 429 {
            phase = .wait(until: services.clock.now.addingTimeInterval((error.retryAfter ?? .seconds(30)).inSeconds))
        } else if error.code == .timeout {
            phase = .failed("Starting is taking longer than usual.")
        } else if error.isConnectivity {
            phase = .failed("The game didn’t start. Check your connection.")
        } else {
            phase = .failed("The game didn’t start." + (error.requestID.map { " Request \($0)." } ?? ""))
        }
    }

    private func loadBoard() async {
        guard board == nil else { return }
        let request = APIRequest.position(slug, version: services.session.me?.catalogVersion)
        if let p = try? await services.api.value(request) {
            let event = p.event ?? ""
            let year = p.year.map(String.init).flatMap { event.contains($0) ? nil : $0 }
            let note = [event.isEmpty ? nil : event, year, p.sideToMove.toMove].compactMap(\.self).joined(separator: " · ")
            board = Board(fen: p.fen, side: color?.side ?? p.heroSide, title: p.title ?? "\(p.white) vs \(p.black)", note: note, label: p.label)
        }
    }

    func tryAgain() { attempt += 1 }
    func openPositions() { navigator.replace(.legendPositions) }
    func openPaywall(_ reason: PaywallReason) { navigator.showPaywall(reason) }
}

struct LegendStartScreen: View {
    let slug: String
    let entry: LegendEntry
    let color: ColorChoice?

    var body: some View {
        ScreenModel {
            LegendStartModel(slug: slug, entry: entry, color: color, services: $0, navigator: $1)
        } content: {
            LegendStartView(model: $0)
        }
    }
}

struct LegendStartView: View {
    let model: LegendStartModel
    @Environment(\.services) private var services

    var body: some View {
        PlayStage(
            board: BoardModel(fen: model.board?.fen ?? FEN.initial, orientation: model.board?.side ?? .white, isDimmed: model.board == nil),
            label: model.board.map { "\($0.title). \($0.label)" } ?? "Board", hasFooter: model.phase != .starting
        ) { _ in
            EmptyView()
        } bottom: { _ in
            EmptyView()
        } details: {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                if let board = model.board {
                    StageHeading(overline: "Legend Practice", title: board.title, message: board.note)
                } else {
                    Overline("Legend Practice")
                    if model.phase == .starting { RCSkeleton(width: 220, height: RCSpacing.s24) }
                }
                state
            }
        } footer: {
            footer
        }
        // Leaving the screen stops the request; the game it may have made is found again the next time.
        .task(id: Attempt(number: model.attempt, isMember: services.session.isMember, isKnown: services.session.me != nil)) { await model.start() }
    }

    private struct Attempt: Equatable {
        var number: Int
        var isMember, isKnown: Bool
    }

    @ViewBuilder private var state: some View {
        switch model.phase {
        case .starting:
            HStack(spacing: RCSpacing.s8) {
                RCSpinner()
                Text("Starting the game…").rcTextStyle(RCType.buttonSecondary)
            }
            .foregroundStyle(RCColor.text)
            .accessibilityElement(children: .combine)
        case .gone: line("This position isn’t available any more")
        case .failed(let text): line(text)
        case .wait(let end): WaitLine(end: end) { "Too many new games. Try again in \(ClockText.countdown($0 * 1000))." }
        case .paywall(let reason): line(MemberText.message(reason, to: "play this position with the coach’s review after the game"))
        }
    }

    private func line(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.button).foregroundStyle(RCColor.text).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var footer: some View {
        switch model.phase {
        case .starting: EmptyView()
        case .gone: RCButton("All Positions", size: .large, fills: true, action: model.openPositions)
        case .failed: RCButton("Try Again", size: .large, fills: true, action: model.tryAgain)
        case .wait(let end):
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                RCButton("Try Again", size: .large, fills: true, action: model.tryAgain).disabled(end > services.clock.now)
            }
        case .paywall(let reason): RCButton(MemberText.button(reason), size: .large, fills: true) { model.openPaywall(reason) }
        }
    }
}
