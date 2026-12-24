import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign

/// RV6: a public link to a review. Nothing is public before the person makes the link.
@MainActor @Observable
final class ShareReviewModel {
    enum Phase: Equatable {
        case loading
        case ready
        case missing
        /// The analysis has no picture and no grades to show yet.
        case notDone
        case locked(PaywallReason)
        case failed(APIError)
    }

    struct Link: Equatable {
        var code: String
        var url: String
        /// 1200 x 630 PNG.
        var imageUrl: String?
        var expiresAt: Date
        var showsUsername: Bool

        init(_ link: ReviewShareLink) {
            (code, url, imageUrl, expiresAt, showsUsername) = (link.code, link.url, link.imageUrl, link.expiresAt, link.showUsername)
        }

        init(_ share: GameReview.Share) {
            (code, url, imageUrl, expiresAt, showsUsername) = (share.code, share.url, share.imageUrl, share.expiresAt, share.showUsername)
        }
    }

    enum LinkState: Equatable {
        case none
        case creating
        case live(Link)
        case failed(String)
        case revoked
    }

    private(set) var phase = Phase.loading
    private(set) var review: GameReview?
    private(set) var link = LinkState.none
    private(set) var showsUsername = true
    /// Under the buttons: what went wrong with the last change.
    private(set) var problem: String?
    private(set) var isChanging = false

    let ref: String
    private let api: any APIClientProtocol
    /// One key until a link is made or turned off: a second try after a lost answer gives the same link.
    private var key = String.idempotencyKey()

    init(ref: String, api: any APIClientProtocol) {
        self.ref = ref
        self.api = api
    }

    var preview: SharePreview? { review.map { SharePreview($0, showsUsername: showsUsername) } }

    var live: Link? { if case .live(let link) = link { link } else { nil } }

    func load() async {
        guard review == nil else { return }
        do {
            let review = try await api.value(.review(ref))
            guard review.status == .done, review.line != nil else { return phase = .notDone }
            self.review = review
            if let share = review.share {
                link = .live(Link(share))
                showsUsername = share.showUsername
            }
            phase = .ready
        } catch {
            guard error.code != .cancelled else { return }
            if let reason = error.paywallReason { return phase = .locked(reason) }
            phase = [.notFound, .forbidden].contains(error.code) ? .missing : .failed(error)
        }
    }

    /// Whether there is a link after it.
    @discardableResult
    func create(from source: ShareSource) async -> Bool {
        guard link != .creating else { return false }
        link = .creating
        problem = nil
        do {
            let made = try await api.value(
                .shareReview(ref, showUsername: showsUsername, moment: review.flatMap(SharePreview.moment)?.ply, from: source, key: key))
            key = .idempotencyKey()
            showsUsername = made.showUsername
            link = .live(Link(made))
            return true
        } catch {
            link = .failed(ShareReviewText.message(error))
            return false
        }
    }

    func setShowsUsername(_ next: Bool) async {
        guard !isChanging, next != showsUsername else { return }
        let before = showsUsername
        showsUsername = next
        problem = nil
        guard let live else { return }
        isChanging = true
        defer { isChanging = false }
        do {
            link = .live(Link(try await api.value(.updateReviewShare(live.code, showUsername: next))))
        } catch {
            showsUsername = before
            if error.code == .gone || error.code == .notFound { link = .revoked } else { problem = "Couldn’t update the link. Try again." }
        }
    }

    func stop() async {
        guard !isChanging, let live else { return }
        isChanging = true
        defer { isChanging = false }
        problem = nil
        link = .revoked
        key = .idempotencyKey()
        do {
            _ = try await api.value(.revokeReviewShare(live.code))
        } catch where error.code != .gone && error.code != .notFound {
            link = .live(live)
            problem = "Couldn’t turn the link off. Try again."
        } catch {}
    }

    /// The picture's address on the app's own server, never another host. The first picture of a link is drawn on request.
    static func imageRequest(_ address: String) -> APIRequest<Data>? {
        guard let parts = URLComponents(string: address), parts.path.hasPrefix("/r/") else { return nil }
        let query = (parts.queryItems ?? []).map { (name: $0.name, value: $0.value ?? "") }
        return APIRequest(.get, parts.path, query: query + [("download", "1")], access: .open, cache: .none, timeout: .seconds(30))
    }

    func pgn() async throws(APIError) -> String { String(decoding: try await api.data(.reviewPGN(ref)).value, as: UTF8.self) }

    func image() async throws(APIError) -> Data {
        guard let address = live?.imageUrl, let request = Self.imageRequest(address) else { throw APIError(code: .notFound) }
        return try await api.data(request).value
    }
}

enum ShareReviewText {
    static let explainer = "People with the link see the board, the graded moves and the coach’s notes. They don’t need an account."
    static let idle = "Nothing is public yet. Create a link when you want to share this review."
    static let revoked = "Link turned off. Anyone opening it now sees an expired page."
    static let message = "My game, graded move by move on Replay Chess"

    static func message(_ error: APIError) -> String {
        if error.isConnectivity { return "You’re offline. Try again when you’re back." }
        guard error.code == .rateLimited else { return "Couldn’t create the link. Try again." }
        guard let wait = error.retryAfter else { return "You’ve made a lot of links today. Try again later." }
        return "You’ve made a lot of links today. Try again in \(waitLabel(Int(wait.components.seconds)))."
    }

    /// "3 h", "12 min", "40 s"
    static func waitLabel(_ seconds: Int) -> String {
        if seconds >= 3600 { return "\((seconds + 3599) / 3600) h" }
        return seconds >= 60 ? "\((seconds + 59) / 60) min" : "\(max(1, seconds)) s"
    }

    /// "Link works until Jan 23"
    static func expiry(_ link: ShareReviewModel.Link) -> String { "Link works until \(link.expiresAt.formatted(.dateTime.month(.abbreviated).day()))" }
}

/// What people with the link see first (`apps/web/features/share/preview.ts`).
struct SharePreview {
    var title: String
    var meta: String
    var accuracy: Int?
    var caption: String?
    var board: BoardModel
    var boardLabel: String

    static let anonymous = "A Replay Chess player"

    /// The moment that cost the most.
    static func moment(_ review: GameReview) -> ReviewMoment? {
        var worst: ReviewMoment?
        for moment in review.review?.moments ?? [] where worst.map({ moment.winBefore - moment.winAfter > $0.winBefore - $0.winAfter }) ?? true {
            worst = moment
        }
        return worst
    }

    static func opponent(_ player: GameReview.Player) -> String {
        guard player.kind == .member else { return player.name }
        return player.rating.map { "Opponent (\($0))" } ?? "Opponent"
    }

    init(_ review: GameReview, showsUsername: Bool) {
        title = "\(showsUsername ? review.players[review.you].name : Self.anonymous) vs \(Self.opponent(review.opponent))"
        meta = [review.game.tc.label, review.resultLabel].filter { !$0.isEmpty }.joined(separator: " · ")
        accuracy = review.analysis?.accuracy[review.you]
        let line = review.line
        func model(_ ply: Int) -> BoardModel {
            line?.model(after: ply, orientation: review.you, transition: .none) ?? BoardModel(fen: review.game.startFen, orientation: review.you)
        }
        if let moment = Self.moment(review) {
            let label = "\(moment.moveLabel)\(moment.playedSan)"
            caption = ["Key moment: \(label).", moment.why.first?.t ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
            board = model(moment.ply)
            if let best = UCIMove(moment.bestUci) { board.arrows = [BoardArrow(best, paint: .color(RCMoveGrade.best.color))] }
            if let to = UCIMove(moment.playedUci)?.to { board.badges = [to: .grade(moment.judgement.grade)] }
            boardLabel = "Key moment: \(label), marked \(moment.judgement.rawValue). The arrow shows \(moment.bestSan)."
        } else if let content = review.review, content.isClean, let ply = content.bestPly, let line, line.moves.indices.contains(ply) {
            caption = content.bestDecision
            board = model(ply)
            board.badges = [line.moves[ply].to: .grade(review.analysis?.grades.judgement(of: ply)?.grade ?? .best)]
            boardLabel = "Best decision. \(content.bestDecision ?? "")"
        } else {
            caption = nil
            board = model((line?.moves.count ?? 0) - 1)
            boardLabel = "Final position"
        }
    }
}
