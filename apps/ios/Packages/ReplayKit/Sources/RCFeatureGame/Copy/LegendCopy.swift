import RCChess
import RCData
import RCRealtime

/// Who the two sides stand for in a legend's game: the member with the hero's side plays as the hero, the engine as the
/// other one. After a rematch it is the other way round.
struct PlaysAs: Hashable, Sendable {
    var me: String
    var opponent: String

    init(_ legend: LegendGame, side: Side) {
        let asHero = side == legend.heroSide
        me = asHero ? legend.heroName : legend.opponentName
        opponent = asHero ? legend.opponentName : legend.heroName
    }
}

/// The words of a legend practice game (docs/native/analysis/10 §B).
enum LegendCopy {
    static let restartTitle = "Restart from the position?"
    static let restartMessage = "This game is discarded."
    static let label = "Legend practice"
    static let saved = "Saved to your games. The coach reviews it when you finish."
    static let paused = "Paused while the app was in the background"
    static let assistsNote = "Legend games start without them, as the legend had none."

    /// "Kasparov vs Topalov · 5+3 · game 2", or shorter with the position's own name when it has one that fits.
    static func title(_ legend: LegendGame, position: String?) -> String {
        if let position, position.count <= 20 { return position }
        return "\(legend.heroName) vs \(legend.opponentName)"
    }

    static func subtitle(_ legend: LegendGame, clock: String?) -> String { "\(clock ?? "Untimed") · practice · game \(legend.seriesNo)" }

    static func study(_ playsAs: PlaysAs, toMove: Side) -> String {
        "You play \(playsAs.me) · \(toMove.name) to move. Moves are locked: plan your first move."
    }

    static func opening(_ legend: LegendGame, memberMovesFirst: Bool, isHero: Bool, isTimed: Bool) -> String {
        if isHero, memberMovesFirst {
            return "You play \(legend.heroName) from here. " + (isTimed ? "Clocks start once both sides have moved; Rematch swaps colours." : "Rematch swaps colours.")
        }
        if isHero { return "You play \(legend.heroName) from here. The engine moves first." }
        return "You play against \(legend.heroName) this time: the engine plays \(legend.heroName)’s side"
            + (memberMovesFirst ? "." : " and moves first.") + " Rematch swaps colours."
    }

    // MARK: After the game

    static let savedOffline = "Saved offline · the coach will review it when you’re back online"
    static let tooShort = "Too short to review. Play a few more moves and the coach grades every one of them."

    /// What the legend played here, and what the review will show. The head is nil while the answer is on its way.
    static func teaser(_ reveal: LegendReveal?, hero: String, myMoves: Int, plies: Int, isOffline: Bool) -> (head: String?, body: String) {
        let isShort = plies < GameOverModel.minimumPlies
        let graded = myMoves == 1 ? "your move" : myMoves == 0 ? "the game" : "all \(myMoves) of your moves"
        let body = isShort ? tooShort : "The full review grades \(graded), marks the key moments and shows what to play instead."
        guard let reveal else { return (isOffline ? savedOffline : nil, body) }
        if myMoves == 0 {
            let move = reveal.teaserKey == .otherSide ? nil : reveal.legendMoveSan
            return (move.map { "You didn’t play a move. \(hero) played \($0) here." } ?? "You didn’t play a move this time.", body)
        }
        switch reveal.teaserKey {
        case .found: return ("You found \(reveal.legendMoveSan ?? "the move"), the move \(hero) played.", body)
        case .different:
            let played = "\(hero) played \(reveal.legendMoveSan ?? "a different move") here."
            return (reveal.legendMoveSan == nil ? played : reveal.userFirstSan.map { "You played \($0). \(played)" } ?? played, body)
        case .otherSide: return ("You played the other side this time.", body)
        case .graded, .unknown:
            return (isShort ? "The game ended before the coach had anything to grade." : "The coach grades every move of this game.", body)
        }
    }

    /// "You matched Morphy for 2 of 3 moves, then left Morphy’s path with 12.Ba4 (Morphy played 12.O-O-O)."
    static func comparison(_ c: LegendSummary) -> String {
        let name = c.legendName
        guard let d = c.divergence else { return "You followed \(name) to the end." }
        let mine = "\(d.moveLabel)\(d.userSan)"
        let theirs = "\(d.moveLabel)\(d.legendSan)"
        if d.by == .opponent {
            return c.compared == 0
                ? "The game left \(name)’s path on \(mine) before your first move (the original game went \(theirs))."
                : "You matched \(name) for \(c.matched) of \(c.compared) moves before the game left \(name)’s path on \(mine) "
                    + "(the original game went \(theirs))."
        }
        return "You matched \(name) for \(c.matched) of \(c.compared) moves, then left \(name)’s path with \(mine) (\(name) played \(theirs))."
    }

    static func replay(_ c: LegendSummary) -> String? {
        c.divergence.map { "Replay from Move \(max(1, Int($0.moveLabel.prefix { $0.isNumber }) ?? 1))" }
    }
}
