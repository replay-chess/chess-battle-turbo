import RCData
import RCDesign
import SwiftUI

struct TournamentResultsScreen: View {
    let slug: String

    var body: some View {
        ScreenModel { TournamentResultsModel(slug, services: $0, navigator: $1) } content: { TournamentResultsView(model: $0) }
    }
}

struct TournamentResultsView: View {
    let model: TournamentResultsModel
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
            .topBarTitle("Results")
            .task(id: Visit(isActive: isActive && scenePhase == .active, isSignedIn: services.session.me != nil)) {
                if isActive, scenePhase == .active { await model.load() }
            }
            .task(id: isActive && (model.mine?.pendingAnalyses ?? 0) > 0) { if isActive { await model.followReviews() } }
    }

    private struct Visit: Hashable { var isActive, isSignedIn: Bool }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: ResultsSkeleton()
        case .failed(let error): LoadFailed(error: error, what: "The Results") { await model.load() }
        case .missing: ArenaMissing(isInvite: false)
        case .ready: if let results = model.results { ResultsPage(model: model, results: results) }
        }
    }
}

private struct ResultsPage: View {
    @Bindable var model: TournamentResultsModel
    let results: TournamentResults

    var body: some View {
        GeometryReader { place in
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    header
                    if place.size.width >= 760 {
                        HStack(alignment: .top, spacing: RCSpacing.s16) {
                            VStack(spacing: RCSpacing.s12) {
                                PodiumCard(model: model)
                                OwnResultCard(model: model, pool: results.tournament.clock.pool)
                                if model.hasGames { games }
                            }
                            .frame(maxWidth: .infinity)
                            standings.frame(maxWidth: .infinity)
                        }
                    } else {
                        PodiumCard(model: model)
                        OwnResultCard(model: model, pool: results.tournament.clock.pool)
                        if model.hasGames {
                            RCSegmented([TournamentResultsModel.Part.games, .standings], selection: $model.part) {
                                $0 == .games ? "Your Games" : "Standings"
                            }
                            if model.part == .games { games } else { standings }
                        } else {
                            standings
                        }
                    }
                }
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: 1080)
                .frame(maxWidth: .infinity)
            }
            .refreshable { await model.load() }
        }
        .background(RCColor.bg)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("results")
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            Overline("Finished · \(ArenaCopy.day(results.tournament.finishedAt)) · \(results.tournament.clock.label)")
            Text(verbatim: results.tournament.name).rcTextStyle(RCType.result).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var games: some View {
        VStack(spacing: 0) {
            ForEach(model.mine?.rows ?? []) { row in
                GameRow(row: row) { model.openGame(row.gameRef) }
                if row.id != model.mine?.rows.last?.id { RCRule(RCColor.borderSubtle) }
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    private var standings: some View {
        VStack(spacing: 0) {
            HStack {
                Overline(ArenaCopy.standingsHeading(results.tournament.players, isFinal: true)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .frame(minHeight: RCSize.button)
            RCRule()
            StandingsHead()
            if results.standings.isEmpty {
                Text("Nobody played a game in this arena.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                    .padding(RCSpacing.cardPadding)
            }
            LazyVStack(spacing: 0) {
                ForEach(results.standings, id: \.self.id) { row in
                    StandingRowView(
                        row, isMe: row.player.ref != nil && row.player.ref == model.myRef,
                        open: { model.openPlayer(row.player) })
                    RCRule(RCColor.borderSubtle)
                }
            }
            Text(verbatim: ArenaCopy.tieBreak).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                .padding(RCSpacing.cardPaddingCompact)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }
}

/// Second, first, third, on steps of three heights.
private struct PodiumCard: View {
    let model: TournamentResultsModel
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        if !model.podium.isEmpty {
            RCCard {
                if textSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        ForEach(model.podium.sorted { $0.rank < $1.rank }, id: \.self.id) { row in
                            Text(verbatim: "\(ArenaCopy.ordinal(row.rank)) · \(row.player.displayName) · \(row.score) pts")
                                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                        }
                    }
                } else {
                    HStack(alignment: .bottom, spacing: RCSpacing.s8) {
                        ForEach(model.podium, id: \.self.id) { place($0) }
                    }
                }
            }
        }
    }

    private func place(_ row: StandingRow) -> some View {
        let isFirst = row.rank == 1
        return VStack(spacing: RCSpacing.s4) {
            if isFirst { RCIcon.leader.scaled(size: RCSize.iconControl, weight: .regular).foregroundStyle(RCColor.warn) }
            PersonAvatar(person: row.player, size: RCSize.avatarM)
            Text(verbatim: row.player.displayName).rcTextStyle(isFirst ? RCType.button : RCType.buttonSecondary).foregroundStyle(RCColor.text)
                .lineLimit(1)
                .minimumScaleFactor(0.9)
            Overline("\(row.score) pts")
            Text(verbatim: "\(row.rank)").rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                .frame(maxWidth: .infinity)
                .frame(height: Self.step * CGFloat(max(4 - row.rank, 1)))
                .background(RCColor.fill, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(ArenaCopy.ordinal(row.rank)), \(row.player.displayName), \(row.score) \(row.score == 1 ? "point" : "points")")
        .accessibilitySortPriority(Double(-row.rank))
    }

    private static let step: CGFloat = 24
}

private struct OwnResultCard: View {
    let model: TournamentResultsModel
    let pool: TimeClass

    var body: some View {
        if let mine = model.mine {
            RCCard("Your Result") {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    if mine.played {
                        VStack(alignment: .leading, spacing: RCSpacing.s6) {
                            Text(verbatim: ResultsCopy.headline(mine)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                            Text(verbatim: ResultsCopy.stats(mine, pool: pool)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                            Text(verbatim: ResultsCopy.story(mine)).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        RCButtonRow {
                            RCButton("Review My Games", fills: true) { model.reviewGames() }.accessibilityIdentifier("results-review")
                            RCButton("Next Tournament", kind: .secondary, fills: true) { model.openNext() }
                        }
                    } else {
                        Text("You joined but didn’t play a game, so there is nothing to review.")
                            .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                            .fixedSize(horizontal: false, vertical: true)
                        RCButton("Find the Next Tournament", fills: true) { model.openNext() }
                    }
                }
            }
        } else {
            RCButton("Next Tournament", kind: .secondary, fills: true) { model.openNext() }
        }
    }
}

private struct GameRow: View {
    let row: MyTournamentResults.Row
    let open: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button(action: open) {
            HStack(spacing: RCSpacing.s12) {
                RCTag(word, tone: tone).frame(minWidth: textSize.isAccessibilitySize ? nil : 52, alignment: .leading)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: "vs \(row.opponent.displayName)").rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    if let note = row.note {
                        Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                            .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if row.fire { RCTag("2×", tone: .warn) }
                Text(verbatim: ResultsCopy.points(row.points)).rcTextStyle(RCType.move).foregroundStyle(RCColor.text)
                RCRowArrow()
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .padding(.vertical, RCSpacing.s8)
            .frame(minHeight: RCSize.rowSwitch)
            .contentShape(.rect)
        }
        .buttonStyle(.rcCard)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            "\(word) against \(row.opponent.displayName), \(row.points) \(row.points == 1 ? "point" : "points")\(row.note.map { ". \($0)" } ?? "")")
        .accessibilityHint("Opens the review")
    }

    private var word: String {
        switch row.result {
        case .win: "Win"
        case .loss: "Loss"
        case .draw: "Draw"
        default: "Aborted"
        }
    }

    private var tone: RCTone {
        switch row.result {
        case .win: .good
        case .loss: .bad
        default: .neutral
        }
    }
}

private struct ResultsSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                RCSkeleton(width: 160, height: RCSpacing.s12)
                RCSkeleton(width: 240, height: RCSpacing.s32)
                RCSkeleton(height: 180)
                RCSkeleton(height: 140)
                ForEach(0..<4, id: \.self) { _ in RCSkeletonRow() }
                Spacer(minLength: 0)
            }
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
    }
}
