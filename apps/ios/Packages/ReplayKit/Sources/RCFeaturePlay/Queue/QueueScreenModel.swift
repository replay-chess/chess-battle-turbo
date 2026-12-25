import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

/// The queue screen: the search itself is `QueueController`'s; here are the board, the way out and the bot game.
@MainActor @Observable
final class QueueScreenModel {
    let link: QueueLink
    let search: QueueController
    private(set) var ratings: PlayHub.Ratings?
    private var daily: PlayHub.DailyPosition?
    /// When the countdown of the match ends, on this device's clock.
    private(set) var matchStart: Date?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var keys = IntentKey()

    init(_ link: QueueLink, services: AppServices, navigator: any Navigator) {
        self.link = link
        self.services = services
        self.navigator = navigator
        search = QueueController(
            QueueRequest(tc: link.timeControl, position: link.position, color: link.color), realtime: services.realtime, api: services.api)
        search.onOutcome = { [weak self] in self?.leave($0) }
    }

    var model: QueueModel { search.model }

    func start() async {
        search.start()
        // What the hub showed a moment ago: my rating, and the position before the server names it.
        if let hub = await services.api.cached(.playHub())?.value {
            ratings = hub.ratings
            daily = hub.pod
        }
    }

    private func leave(_ outcome: QueueController.Outcome) {
        switch outcome {
        case .open(let ref): navigator.replace(.game(ref: ref))
        case .paywall:
            navigator.pop()
            navigator.showPaywall(services.session.me?.entitlement.paywallReason ?? .expired)
        default: navigator.pop()
        }
    }

    func stateChanged() {
        if model.state == .matched {
            matchStart = Date.now.addingTimeInterval(Double(search.remaining) / 1000)
            services.sounds.play(.notify)
            services.haptics.play(.offerReceived)
        }
        announce(QueueCopy.announcement(model, tc: link.timeControl))
    }

    // MARK: The board

    var side: Side { model.match?.match.you ?? link.color.previewSide }

    var board: BoardModel {
        let fen = model.joined.map { $0.ticket.preview?.fen ?? FEN.initial }
            ?? (link.position == .legend ? daily?.fen : nil) ?? FEN.initial
        return BoardModel(fen: fen, orientation: side)
    }

    var boardLabel: String { QueueCopy.board(model.joined?.ticket.preview, isWaiting: model.match == nil) }
    var me: RCPlayer { ownPlayer(services, pool: link.timeControl.pool, ratings: ratings) }

    var opponent: RCPlayer {
        guard let found = model.match?.match.opponent else { return RCPlayer(QueueCopy.opponent, look: .ink, initials: "?") }
        return RCPlayer(
            found.displayName, rating: RatingText.text(found.rating, isProvisional: found.provisional),
            avatar: found.avatarUrl.flatMap(URL.init(string:)), seed: found.ref)
    }

    var timeControl: TimeControl { model.match?.match.preset ?? link.timeControl }

    // MARK: Buttons

    func returnToGame() {
        if case .inGame(let ref?) = model.failure?.kind { navigator.replace(.game(ref: ref)) }
    }

    /// "Play Against Bot": the same position, colour and clock, with a bot near my rating.
    func playBot() {
        guard model.state == .timeout || model.failure.map({ if case .botFailed = $0.kind { true } else { false } }) == true else { return }
        let game = Self.botGame(link, ticket: model.joined?.ticket, random: { Bool.random() ? .white : .black })
        search.playBot()
        Task {
            do throws(APIError) {
                let created: CreatedGame<GameState> = try await services.api.value(.createGame(game, key: keys.key(for: link)))
                keys.finish()
                navigator.replace(.game(ref: created.game.state.ref))
            } catch {
                if let reason = error.paywallReason {
                    navigator.pop()
                    navigator.showPaywall(reason)
                } else {
                    search.botFailed(retryAfter: error.status == 429 ? error.retryAfter : nil)
                }
            }
        }
    }

    static func botGame(_ link: QueueLink, ticket: QueueTicket?, random: () -> Side) -> NewGame {
        NewGame(
            start: ticket?.preview?.slug.map { .position(ref: $0) } ?? .initial,
            color: (link.color.side ?? random()) == .white ? .white : .black,
            botElo: BotStrength.nearest(ticket?.rating.value ?? BotStrength.s1200.rawValue).rawValue, tc: ClockSeconds(link.timeControl))
    }
}
