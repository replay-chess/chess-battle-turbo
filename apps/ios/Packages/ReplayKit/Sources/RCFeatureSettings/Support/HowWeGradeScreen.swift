import RCData
import RCDesign
import SwiftUI

/// `.howWeGrade`: what each badge means, how accuracy is worked out, and how the weakness profile and the coach are made.
struct HowWeGradeScreen: View {
    private enum Tab: String, CaseIterable, Hashable {
        case labels = "Move Labels"
        case accuracy = "Accuracy"
        case weakness = "Weakness Profile"
        case coach = "Verified Coach"
    }

    @State private var tab = Tab.labels
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        SettingsPage(spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text(verbatim: "How We Grade").rcTextStyle(RCType.title(screenHeight: RCScreen.height)).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: "The formulas behind every badge, accuracy score and coach sentence, published so you can check them.")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            RCTabs(Tab.allCases, selection: $tab) { $0.rawValue }.padding(.horizontal, -RCSpacing.screenMargin)
            switch tab {
            case .labels: labels
            case .accuracy: accuracy
            case .weakness: weakness
            case .coach: paragraphs(GradingText.coach)
            }
            Text(verbatim: GradingText.engine).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
        .topBarTitle("How We Grade")
    }

    @ViewBuilder private var labels: some View {
        paragraphs([GradingText.labelsIntro])
        VStack(spacing: 0) {
            ForEach(GradingText.labels, id: \.name) { label in
                if label.name != GradingText.labels.first?.name { RCRule(RCColor.borderSubtle) }
                HStack(alignment: .top, spacing: RCSpacing.s12) {
                    RCGradeBadge(label.grade, size: 28).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Text(verbatim: label.name).rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                        Text(verbatim: label.text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(RCSpacing.s12)
                .accessibilityElement(children: .combine)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        Text(verbatim: "Opening evaluations from the Lichess open database, CC0.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
    }

    @ViewBuilder private var accuracy: some View {
        formula("Winning chances", GradingText.winFormula, GradingText.winNote)
        formula("Accuracy of a move", GradingText.moveFormula, GradingText.moveNote)
        section("Accuracy of a game", [GradingText.gameAccuracy])
        section("Why analysis sometimes stops", GradingText.failures)
    }

    @ViewBuilder private var weakness: some View {
        paragraphs([GradingText.weaknessIntro])
        ForEach(GradingText.weakness, id: \.title) { section($0.title, $0.paragraphs) }
    }

    private func formula(_ title: String, _ formula: String, _ note: String) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            heading(title)
            Text(verbatim: formula).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
                .padding(RCSpacing.s12).frame(maxWidth: .infinity, alignment: .leading)
                .background(RCColor.fill, ignoresSafeAreaEdges: [])
                // The note says it in words.
                .accessibilityHidden(true)
            paragraphs([note])
        }
    }

    private func section(_ title: String, _ texts: [String]) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            heading(title)
            paragraphs(texts)
        }
    }

    private func heading(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
    }

    private func paragraphs(_ texts: [String]) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            ForEach(texts, id: \.self) { Text(verbatim: $0).rcTextStyle(RCType.body).foregroundStyle(RCColor.text) }
        }
    }
}

/// The words of the web's page (`apps/web/app/(marketing)/how-we-grade/content.ts`, `HowWeGradeWeakness.tsx`). Their numbers
/// are the constants of the grader (`packages/chess-analysis`, `packages/chess-training`); a change there changes this.
enum GradingText {
    struct Label {
        let grade: RCMoveGrade
        let name: String
        let text: String
    }

    static let labelsIntro =
        "Each move is graded by how much it changes your chance of winning (win%), from your side, before and after the move. Colour is never the only signal: every badge carries a symbol."

    static let labels: [Label] = [
        Label(
            grade: .brilliant, name: "Brilliant",
            text: "A sound sacrifice that loses at most 2 win% points. Never given when you are already more than 3 pawns up, unless it forces mate."),
        Label(
            grade: .great, name: "Great",
            text: "The only move that keeps the result: the win, the draw or the hold. The next best move is at least 10 win% points worse."),
        Label(grade: .best, name: "Best", text: "The engine’s top choice."),
        Label(grade: .excellent, name: "Excellent", text: "Almost as good as best: loses at most 2 win% points."),
        Label(grade: .good, name: "Good", text: "A solid move with a small loss, more than 2 and under 5 win% points."),
        Label(grade: .book, name: "Book", text: "Known opening theory, from the ECO table, in the first 15 moves. Never generated."),
        Label(grade: .forced, name: "Forced", text: "The only legal move."),
        Label(grade: .inaccuracy, name: "Inaccuracy", text: "Loses 5 to 10 win% points."),
        Label(grade: .mistake, name: "Mistake", text: "Loses 10 to 15 win% points."),
        Label(grade: .miss, name: "Miss", text: "Missed a win, or a tactic the opponent’s last move allowed."),
        Label(grade: .blunder, name: "Blunder", text: "Loses 15 or more win% points, or the game."),
    ]

    static let winFormula = "win% = 50 + 50 × (2 / (1 + e^(−0.00368208 × centipawns)) − 1)"
    static let winNote =
        "The engine’s score in centipawns, from your side, capped at ±1,000. A forced mate counts as 1,000. An equal position is 50%."
    static let moveFormula = "move accuracy = 103.1668 × e^(−0.04354 × win% loss) − 3.1669 + 1"
    static let moveNote =
        "In words: take e to the power of minus 0.04354 times the win% points the move lost, multiply by 103.1668, subtract 3.1669 and add 1. A move that loses nothing scores 100; the score is kept between 0 and 100."
    static let gameAccuracy =
        "Game accuracy averages two means of your move scores. One is weighted by how sharp each moment was: the spread of win% over a window of 2 to 8 moves, about a tenth of the game. The other is a harmonic mean, so a single big error pulls the score down more than many small ones."
    static let failures = [
        "Every finished game is analysed on our server, one position at a time, and the progress is saved as it goes. Moves that are already graded stay on the review whatever happens next.",
        "Sometimes the engine stops: the server restarts, or a search takes too long. The review then says how far it got and offers Retry Analysis. On its own, it tries again shortly afterwards.",
        "A retry continues from the last saved point, not from the first move.",
    ]
    static let engine =
        "Reviews are graded by Stockfish 18 on our server, 120,000 positions per move and 1,000,000 for key moments. Grading version 1, last changed 11 November 2026."

    static let weaknessIntro =
        "Your weakness profile names the mistake patterns that cost you the most points, measured against players at your rating, so you train what actually loses you games."
    static let weakness: [(title: String, paragraphs: [String])] = [
        (
            "Which games count",
            [
                "Your rapid and blitz games from the last 6 months, up to the 300 newest, played against people (bot games are left out). You can choose other speeds in Settings, Training.",
                "A profile needs 20 analysed games. From 5 games we show what we can see so far, marked Preliminary: under 20 games a pattern can be chance.",
            ]
        ),
        (
            "Rate per 100 moves",
            [
                "Every mistake, miss and blunder in those games is tagged with the patterns it shows (a missed fork, a loose piece, a back-rank mate). The same tagger reads your games and the games we compare them with.",
                "For each pattern we count how often it happened per 100 of your moves, next to the same rate for players rated within 100 points of you.",
                "The comparison comes from rated games of the Lichess open database, CC0, graded by the same engine and the same pattern tagger as your games, in 100-point rating steps.",
            ]
        ),
        (
            "What makes the list",
            [
                "A pattern is a weakness when it happened at least 5 times in at least 3 different games, over at least 200 of your moves, at least 1.25 times as often as in your rating band, and by a margin that is not chance.",
                "Patterns rank by the win% they cost you per 100 moves beyond what players at your rating lose to them. When nothing stands out against your band, we list the patterns you meet most often instead and say so.",
            ]
        ),
        (
            "Trend and updates",
            [
                "The trend compares your last 30 days with the 60 days before them, once each period holds at least 300 of your moves.",
                "The profile is rebuilt a few minutes after new games are analysed. You can ask for a rebuild yourself once every 10 minutes.",
            ]
        ),
        (
            "Drills",
            [
                "A drill has 10 or 20 positions: 60% from your own games, the rest matched Lichess puzzles of the same pattern near your puzzle rating."
            ]
        ),
    ]

    static let coach = [
        "Every sentence the coach writes is checked against the engine before you see it. A sentence that fails twice is dropped. You see the engine’s line instead, with no Verified tag.",
        "If the coach is offline you’ll see the engine’s best line, marked as not verified.",
        "Moves in a verified answer are checked for legality in order, and every evaluation is within 0.3 pawns of the engine’s.",
    ]
}
