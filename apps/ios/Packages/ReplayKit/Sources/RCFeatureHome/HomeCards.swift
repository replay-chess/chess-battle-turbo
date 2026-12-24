import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The greeting and the pills.
struct HomeHeader: View {
    let home: Home
    let isOffline: Bool
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: HomeText.greeting(home)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("home-greeting")
            let pills = HomeText.pills(home)
            if textSize.isAccessibilitySize {
                // A pill is one line, and large text needs more.
                Text(verbatim: pills.joined(separator: " · ")).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                RCOfflineChip(isOffline: isOffline)
            } else if !pills.isEmpty || isOffline {
                RCFlow(spacing: RCSpacing.s8) {
                    ForEach(pills, id: \.self) { RCTag($0, size: .metric) }
                    RCOfflineChip(isOffline: isOffline)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// An import that runs now.
struct ImportCard: View {
    let row: Home.Importing

    var body: some View {
        RCCard(padding: .compact) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text(verbatim: HomeText.importTitle(row)).rcTextStyle(RCType.overline).foregroundStyle(RCColor.text)
                if let total = row.total, total > 0 {
                    RCProgressBar(Double(row.imported) / Double(total), label: "Import")
                }
                Text(verbatim: HomeText.importNote(row)).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The board of the two big cards: beside the words when there is room.
private struct BoardCard<Words: View>: View {
    let board: BoardModel
    let label: String
    let isWide: Bool
    let open: (@MainActor () -> Void)?
    @ViewBuilder let words: () -> Words
    @Environment(\.boardStyle) private var style

    var body: some View {
        RCCard(padding: .compact) {
            if isWide {
                HStack(alignment: .top, spacing: RCSpacing.s16) {
                    picture.frame(maxWidth: 220)
                    words().frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    picture.frame(maxWidth: max(140, RCScreen.height - 330)).frame(maxWidth: .infinity)
                    words()
                }
            }
        }
    }

    @ViewBuilder private var picture: some View {
        if let open {
            Button(action: open) { still }.buttonStyle(.rcCard)
        } else {
            still
        }
    }

    private var still: some View {
        var plain = style
        plain.coordinates = .off
        return RCBoardPicture(board, look: .live, label: label).boardStyle(plain)
    }
}

struct ContinueCard: View {
    let next: Home.Continue
    let isWide: Bool
    let showsNote: Bool
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        BoardCard(
            board: BoardModel(fen: next.fen, orientation: next.orient, lastMove: next.lastMove.flatMap { BoardMove(uci: $0.from + $0.to) }),
            label: HomeText.boardLabel(next), isWide: isWide, open: next.kind == .analysing ? nil : open
        ) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text(verbatim: "Continue · \(next.whenLabel)").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                Text(verbatim: HomeText.title(next)).rcTextStyle(RCType.uiStrong.withSize(20)).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: HomeText.sentence(next)).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                if next.kind == .analysing {
                    let moves = HomeText.moves(next.analysis)
                    RCProgressBar(moves.map { Double($0.done) / Double($0.total) } ?? 0, label: "Analysing your game")
                        .padding(.vertical, RCSpacing.s4)
                }
                RCButton(HomeText.button(next), trailingIcon: .forward, action: open)
                    .disabled(next.kind == .analysing)
                    .padding(.top, RCSpacing.s4)
                    .accessibilityIdentifier("home-continue")
                if showsNote {
                    Text("Every game you play is reviewed.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                }
            }
        }
    }

    private func open() {
        services.analytics.capture("home_continue_clicked", ["kind": .string(next.kind.rawValue)])
        navigator.push(.review(ReviewLink(ref: next.gameRef, from: .home)))
    }
}

struct StartHereCard: View {
    let start: Home.StartHere
    let offersImport: Bool
    let isWide: Bool
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        BoardCard(board: BoardModel(fen: start.fen, orientation: start.orient), label: start.ariaLabel, isWide: isWide, open: nil) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text("Start here").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                Text(verbatim: start.title).rcTextStyle(isWide ? RCType.cardSerif : RCType.onboardingTitle).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: start.blurb).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    RCButton("Play the Opera Game", icon: .playMoves) { navigator.open(path: start.href) }
                    if offersImport {
                        RCButton("Import My Chess.com Games", kind: .secondary) {
                            services.analytics.capture("home_import_clicked", ["surface": "start_here"])
                            navigator.push(.settings(.connected))
                        }
                    }
                }
                .padding(.top, RCSpacing.s4)
            }
        }
    }
}

/// The heading of a small card, with a number at the right.
private struct CardHead: View {
    let title: String
    var note: String?

    var body: some View {
        HStack(spacing: RCSpacing.s8) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if let note { Text(verbatim: note).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text) }
        }
    }
}

struct BankCard: View {
    let home: Home
    let start: (TrainSessionLink) -> Void
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        let button = HomeText.bankButton(home)
        RCCard(padding: .compact) {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                CardHead(title: "Mistake Bank", note: "\(home.bank.due) due")
                Text(verbatim: HomeText.bankLine(home)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                if home.bank.due > 0 { boards } else if button == .howItWorks { emptyBoards }
                RCButton(button.title, kind: .secondary, fills: true) {
                    services.analytics.capture("home_bank_cta_clicked", ["due": .int(Int64(home.bank.due))])
                    switch button {
                    case .howItWorks: navigator.push(.howWeGrade)
                    case .review: start(.due(source: .home))
                    case .open: navigator.push(.mistakeBank())
                    }
                }
                .accessibilityIdentifier("home-bank")
            }
        }
    }

    private var boards: some View {
        HStack(spacing: RCSpacing.s6) {
            ForEach(home.bank.thumbs.prefix(4)) { thumb in
                Button { start(.cards([thumb.cardRef], source: .home)) } label: {
                    RCMiniBoard(fen: thumb.fen, orientation: thumb.orient, label: thumb.label)
                }
                .buttonStyle(.rcCard)
            }
        }
    }

    private var emptyBoards: some View {
        HStack(spacing: RCSpacing.s6) {
            ForEach(0..<4, id: \.self) { _ in
                Rectangle().strokeBorder(RCColor.borderDashed, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4]))
                    .frame(width: RCBoardTokens.miniDefault, height: RCBoardTokens.miniDefault)
            }
        }
        .accessibilityHidden(true)
    }
}

struct WeekCard: View {
    let home: Home
    let showsNote: Bool
    @Environment(\.navigator) private var navigator
    private static let letters = ["M", "T", "W", "T", "F", "S", "S"]

    var body: some View {
        RCCard(padding: .compact) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                CardHead(title: "This week")
                Text(verbatim: HomeText.weekLine(home.week)).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                if showsNote, let note = HomeText.weekNote(home) {
                    Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                HStack(spacing: RCSpacing.s16) {
                    ForEach(Array(zip(Self.letters, home.week.days).enumerated()), id: \.offset) { _, day in
                        VStack(spacing: RCSpacing.s6) {
                            Text(verbatim: day.0).rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft)
                            Circle().fill(day.1 ? RCColor.accent : .clear)
                                .overlay { Circle().strokeBorder(day.1 ? RCColor.accent : RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                                .frame(width: 10, height: 10)
                        }
                    }
                }
                .padding(.top, RCSpacing.s4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(home.week.aria)
                RCButton("See Profile", kind: .text) { navigator.push(.profile()) }
                    .padding(.leading, -RCSpacing.s4)
            }
        }
    }
}

struct PlayCard: View {
    @Environment(\.navigator) private var navigator

    var body: some View {
        RCCard(padding: .compact) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                CardHead(title: "Play").padding(.bottom, RCSpacing.s4)
                RCButton("Quick Match · 5+3", icon: .playMoves, kind: .secondary, fills: true) {
                    navigator.push(.play(PlayHubLink(tab: .online, timeControl: .m5i3)))
                }
                RCButton("Challenge a Friend", kind: .secondary, fills: true) { navigator.push(.play(PlayHubLink(tab: .friend))) }
                RCButton("Play a Bot", kind: .secondary, fills: true) { navigator.push(.play(PlayHubLink(tab: .bot))) }
            }
        }
    }
}

struct RecentCard: View {
    let games: [Home.RecentGame]
    @Environment(\.navigator) private var navigator

    var body: some View {
        if games.isEmpty {
            RCCard("Recent games", padding: .none) { empty }
        } else {
            RCCard("Recent games", padding: .none, action: ("All Games", { navigator.push(.games()) })) {
                RCStack {
                    ForEach(games) { game in
                        Button { navigator.push(.review(ReviewLink(ref: game.gameRef, from: .home))) } label: { row(game) }
                            .buttonStyle(.rcCard)
                    }
                }
            }
        }
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            ForEach([RCOpacity.ghostRow1, RCOpacity.ghostRow2], id: \.self) { opacity in
                Rectangle().strokeBorder(RCColor.borderDashed, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4]))
                    .frame(height: RCSpacing.s24).opacity(opacity).accessibilityHidden(true)
            }
            Text("Your games appear here after you play or import them.").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                .padding(.top, RCSpacing.s4)
            RCButton("Import From Chess.com or Lichess", kind: .text) { navigator.push(.settings(.connected)) }
                .padding(.leading, -RCSpacing.s4)
        }
        .padding(RCSpacing.cardPaddingCompact)
    }

    private func row(_ game: Home.RecentGame) -> some View {
        HStack(spacing: RCSpacing.s12) {
            ZStack {
                // As wide as the widest one.
                RCTag("Loss").hidden()
                RCTag("Draw").hidden()
                RCTag(HomeText.result(game.result), tone: game.result == .win ? .good : game.result == .loss ? .bad : .neutral)
            }
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                RCFlow(spacing: RCSpacing.s6) {
                    Text(verbatim: game.opponent).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    if let rating = game.opponentRating {
                        Text(verbatim: "(\(rating))").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    }
                }
                Text(verbatim: HomeText.recentLine(game)).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, RCSpacing.cardPaddingCompact)
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.rowSwitch)
        .accessibilityElement(children: .combine)
    }
}

struct HomeSkeleton: View {
    let isWide: Bool

    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.cardGap) {
                RCSkeleton(width: 260, height: 28)
                RCSkeleton(width: 120, height: 28)
                HStack(alignment: .top, spacing: RCSpacing.s16) {
                    VStack(spacing: RCSpacing.cardGap) {
                        RCCard(padding: .compact) {
                            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                                RCColor.fill.aspectRatio(1, contentMode: .fit)
                                RCSkeleton(width: 96, height: 10)
                                RCSkeleton(width: 190, height: 18)
                                RCSkeleton(height: 12)
                                RCSkeleton(width: 150, height: RCSize.button)
                            }
                        }
                        if !isWide { list }
                    }
                    if isWide { list }
                }
            }
        }
    }

    private var list: some View {
        VStack(spacing: RCSpacing.cardGap) {
            RCCard(padding: .compact) {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCSkeleton(width: 140, height: 10)
                    HStack(spacing: RCSpacing.s6) {
                        ForEach(0..<4, id: \.self) { _ in RCSkeleton(width: RCBoardTokens.miniDefault, height: RCBoardTokens.miniDefault) }
                    }
                    RCSkeleton(height: RCSize.button)
                }
            }
            RCCard(padding: .compact) { VStack(spacing: 0) { ForEach(0..<4, id: \.self) { _ in RCSkeletonRow() } } }
        }
    }
}
