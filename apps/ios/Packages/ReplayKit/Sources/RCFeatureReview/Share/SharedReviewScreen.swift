import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// RV7: a review that somebody shared, behind `/r/{code}`. It needs no account.
@MainActor @Observable
final class SharedReviewModel {
    enum Phase: Equatable {
        case loading
        case ready
        /// Expired, or turned off by the person who shared it.
        case gone
        case missing
        case failed(APIError)
    }

    private(set) var phase = Phase.loading
    private(set) var shared: SharedReview?
    private(set) var line: GameLine?
    /// -1 is the start.
    private(set) var ply = -1

    private let code: String
    private let services: AppServices

    init(code: String, services: AppServices) {
        self.code = code
        self.services = services
    }

    func load() async {
        guard shared == nil else { return }
        do {
            let shared = try await services.api.value(.sharedReview(code))
            let review = shared.review
            guard let line = GameLine(startFEN: review.startFen, startPly: Self.startPly(review.startFen), moves: review.moves) else {
                return phase = .failed(APIError(code: .contractMismatch))
            }
            self.shared = shared
            self.line = line
            ply = review.moment.map { line.clamped($0.ply) } ?? line.moves.count - 1
            phase = .ready
        } catch {
            guard error.code != .cancelled else { return }
            phase =
                switch error.code {
                case .gone: .gone
                case .notFound, .validationFailed: .missing
                default: .failed(error)
                }
        }
    }

    /// Half-moves before a position, from its move number.
    static func startPly(_ fen: String) -> Int {
        let fields = fen.split(separator: " ")
        guard fields.count == 6, let number = Int(fields[5]) else { return 0 }
        return max(0, number - 1) * 2 + (fields[1] == "b" ? 1 : 0)
    }

    var grades: GameGrades? {
        shared.map { GameGrades(gradedPlies: $0.review.j.count, totalPlies: line?.moves.count ?? 0, evals: $0.review.evals, best: "", judgements: $0.review.j) }
    }

    /// The board stands on the side of the person who shared it.
    var orientation: Side { shared?.review.players.b.isYou == true ? .black : .white }

    var evaluation: Evaluation? {
        guard let evals = shared?.review.evals, evals.indices.contains(ply + 1) else { return nil }
        return Evaluation(rawValue: evals[ply + 1])
    }

    var isAtMoment: Bool { shared?.review.moment?.ply == ply }

    var board: BoardModel? {
        guard let line else { return nil }
        var board = line.model(after: ply, orientation: orientation, grades: grades)
        if isAtMoment, let arrow = shared?.review.moment?.arrow, let from = Square(arrow.from), let to = Square(arrow.to) {
            board.arrows = [BoardArrow(from: from, to: to, paint: .color(RCMoveGrade.best.color))]
        }
        return board
    }

    var boardLabel: String {
        guard let line else { return "Board" }
        guard ply >= 0 else { return "Starting position." }
        let grade = grades?.judgement(of: ply).map { ", marked \($0.label)" } ?? ""
        return "Position after \(line.text(of: ply))\(grade)." + (isAtMoment ? " The arrow shows the engine’s move." : "")
    }

    func show(_ next: Int) {
        guard let line else { return }
        let next = line.clamped(next)
        if next != ply { services.haptics.play(.select) }
        ply = next
    }

    // MARK: Words

    var title: String {
        guard let players = shared?.review.players else { return "" }
        return "\(players[orientation].name) vs \(players[orientation.opposite].name)"
    }

    /// "Rapid 10+0 · 0–1 resigned · Dec 24, 2026"
    var meta: String {
        guard let review = shared?.review else { return "" }
        let day = (try? Date(review.playedOn, strategy: .iso8601.year().month().day())).map {
            $0.formatted(Date.FormatStyle(timeZone: .gmt).year().month(.abbreviated).day())
        }
        return [review.tcLabel, ReviewCopy.unbroken(review.endLabel), day ?? review.playedOn].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct SharedReviewScreen: View {
    private let services: AppServices
    @State private var model: SharedReviewModel
    @State private var isExpanded = false
    @Environment(\.navigator) private var navigator

    init(code: String, services: AppServices) {
        self.services = services
        _model = State(initialValue: SharedReviewModel(code: code, services: services))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { navigator.pop() }, title: "Shared Review") {}
            switch model.phase {
            case .loading: RCSpinner().foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityLabel("Loading the review…")
            case .ready: if let line = model.line, let shared = model.shared { stage(line, shared.review) }
            case .gone:
                page(
                    RCEmptyState(
                        "This Link No Longer Works",
                        message: "Shared reviews stay up for 30 days, and the player who shared one can turn it off at any time.", icon: .shareReview,
                        primary: leave))
            case .missing:
                page(
                    RCEmptyState(
                        "This Review Link Doesn’t Exist", message: "Check the link you were sent. A character may be missing.", art: .error404, primary: leave))
            case .failed(let error):
                page(
                    RCErrorState(
                        "Couldn’t Load the Review", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                        art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() })
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.load() }
    }

    private var leave: RCEmptyState.Action { .init("Go Back") { navigator.pop() } }

    private func page(_ content: some View) -> some View {
        ScrollView { content.frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private func stage(_ line: GameLine, _ review: SharedReview.Review) -> some View {
        GeometryReader { proxy in
            let isWide = StageMetrics(size: proxy.size, bars: 0).isWide
            let isCompact = proxy.size.height <= RCSize.compactStageHeight
            let bar = isCompact ? RCSize.playerBarCompact : RCSize.playerBar
            let metrics = StageMetrics(
                size: proxy.size, bars: isWide ? bar * 2 + RCSpacing.s24 : bar + RCSize.buttonLarge + RCSize.reviewBar, isExpanded: isExpanded)
            let board = VStack(spacing: 0) {
                playerBar(review, model.orientation.opposite, .bottom, isCompact) {
                    RCEvalBar(
                        whiteShare: model.evaluation?.whiteShare ?? 50, orientation: model.orientation,
                        score: model.evaluation.map { scoreText($0, for: model.orientation) })
                }
                .stageColumn()
                if let board = model.board {
                    RCBoardView(board, look: .lesson, label: model.boardLabel)
                        .frame(width: metrics.board, height: metrics.board)
                        .frame(maxWidth: .infinity)
                }
                if isWide { playerBar(review, model.orientation, .top, isCompact) { EmptyView() } }
            }
            if isWide {
                HStack(alignment: .top, spacing: 0) {
                    board.frame(width: metrics.board).frame(maxWidth: .infinity).padding(.vertical, RCSpacing.s12)
                    RCRule(axis: .vertical)
                    VStack(spacing: 0) { side(line, review, metrics) }.frame(width: StageMetrics.panelMaxWidth)
                }
            } else {
                VStack(spacing: 0) {
                    board
                    side(line, review, metrics)
                }
            }
        }
    }

    private func playerBar(
        _ review: SharedReview.Review, _ side: Side, _ edge: VerticalEdge, _ isCompact: Bool, @ViewBuilder accessory: () -> some View
    ) -> some View {
        let player = review.players[side]
        return RCPlayerBar(
            RCPlayer(player.name, rating: player.rating.map { "\($0)\(player.provisional == true ? "?" : "")" }, look: .person), boardEdge: edge,
            isCompact: isCompact, accessory: accessory)
    }

    @ViewBuilder private func side(_ line: GameLine, _ review: SharedReview.Review, _ metrics: StageMetrics) -> some View {
        RCMoveStrip(
            line.items(model.grades), current: model.ply < 0 ? nil : line.startPly + model.ply + 1, style: .review,
            onSelect: { model.show($0 - line.startPly - 1) })
        StagePanel(isExpanded: $isExpanded, canExpand: metrics.canExpand) {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: model.meta).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                Text(verbatim: model.title).rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                if let accuracy = ReviewCopy.accuracy(you: whole(review.accuracy.you), opponent: whole(review.accuracy.opp)) {
                    Text(verbatim: accuracy).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
                }
            }
            if let moment = review.moment {
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    RCMoveProse(moment.caption).foregroundStyle(RCColor.text)
                    if !model.isAtMoment { RCButton("Show the Key Moment", kind: .control) { model.show(moment.ply) } }
                }
            }
            if !review.summary.isEmpty { CoachBlock(review.summary.joined(separator: " ")) }
        }
        RCReviewBar(
            leading: [RCControl("Previous Move", icon: .movePrevious, isDisabled: model.ply < 0) { model.show(model.ply - 1) }], primary: primary,
            trailing: [RCControl("Next Move", icon: .moveNext, isDisabled: model.ply >= line.moves.count - 1) { model.show(model.ply + 1) }]
        )
        .stageFooter()
    }

    private func whole(_ value: Double?) -> Int? { value.map { Int($0.rounded()) } }

    /// "Get your own games reviewed, move by move" as a button.
    private var primary: RCReviewBar.Primary {
        guard services.session.isSignedIn else { return .init("Create an Account") { navigator.push(.signUp) } }
        if let reason = services.lockedReason { return .init("Review Your Own Games") { navigator.showPaywall(reason) } }
        return .init("My Games") {
            navigator.pop()
            navigator.switchTab(.review)
        }
    }
}
