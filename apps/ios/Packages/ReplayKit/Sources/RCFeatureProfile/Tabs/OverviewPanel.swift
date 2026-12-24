import RCBoard
import RCData
import RCDesign
import SwiftUI

struct OverviewPanel: View {
    let model: ProfileModel
    let profile: PlayerProfile
    let open: @MainActor (ProfileTab) -> Void

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            RatingCard(model: model, profile: profile)
            if model.showsWeakness {
                RCButton("See Weakness Profile", trailingIcon: .forward, size: .large, fills: true) { navigator.push(.weaknessProfile) }
            }
            if !model.isOwn, !model.isSelf, let relation = model.relation, relation.relation == .member { headToHead(relation.h2h) }
            recent
            if model.isOwn { strengths }
            if model.isOwn, profile.states.notLinked { bringHistory }
            milestones
        }
    }

    // MARK: - Games

    @ViewBuilder private var recent: some View {
        let rows = profile.overview?.recentGames ?? []
        if rows.isEmpty {
            RCEmptyState(
                "No Games Yet",
                message: model.isOwn ? "Your games appear here after you play or import them." : "Finished games appear here.",
                art: .emptyGames, style: .card,
                primary: model.isOwn ? .init("Play a Game") { navigator.switchTab(.play) } : nil,
                link: model.isOwn && profile.states.notLinked ? .init("Import from Chess.com") { navigator.push(.settings(.connected)) } : nil)
        } else {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                heading("Recent Games", more: profile.player.gamesTotal.map { "All \(ProfileText.number($0))" } ?? "All") { open(.games) }
                ForEach(rows) { row in
                    if row.id != rows.first?.id { RCRule(RCColor.borderSubtle) }
                    ProfileGameRow(row: row, isOwn: model.isOwn)
                }
            }
        }
    }

    private func headToHead(_ h: PlayerRelation.HeadToHead?) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            overline("You vs \(profile.player.displayName)")
            if let h, h.w + h.d + h.l > 0 {
                RCStatGrid(
                    [.init(h.w == 1 ? "Win" : "Wins", value: "\(h.w)", tone: .good), .init(h.d == 1 ? "Draw" : "Draws", value: "\(h.d)"),
                     .init(h.l == 1 ? "Loss" : "Losses", value: "\(h.l)", tone: .bad)], columns: 3)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("You against \(profile.player.displayName): \(ProfileText.headToHead(h))")
                if let last = h.last {
                    Text(verbatim: last.summary).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButton("Review Your Last Game Together", kind: .secondary, fills: true) {
                        if let href = last.href { navigator.open(path: href) } else { navigator.push(.review(ReviewLink(ref: last.gameRef))) }
                    }
                }
            } else {
                Text(verbatim: "You haven't played each other yet.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
        }
    }

    // MARK: - The coach's view

    @ViewBuilder private var strengths: some View {
        if let overview = profile.overview {
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    Text(verbatim: "Strengths and Weaknesses").rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                    if let facts = overview.strengths {
                        fact("Costs you most", facts.costsMost)
                        fact("Under 2 minutes", facts.clock)
                        fact("Strength", facts.strength)
                    } else {
                        let done = min(overview.strengthsProgress.analysed, overview.strengthsProgress.needed)
                        Text(verbatim: "After \(overview.strengthsProgress.needed) analysed games the coach tells you what costs you points.")
                            .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                        RCProgressBar(
                            Double(done) / Double(max(1, overview.strengthsProgress.needed)),
                            label: "\(done) of \(overview.strengthsProgress.needed) games analysed")
                        Text(verbatim: "\(done) / \(overview.strengthsProgress.needed) so far").rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                            .accessibilityHidden(true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func fact(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            overline(title)
            Text(verbatim: text.prefix(1).uppercased() + text.dropFirst()).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
        }
        .accessibilityElement(children: .combine)
    }

    private var bringHistory: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                Text(verbatim: "Bring Your History").rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                Text(verbatim: "Link Chess.com or Lichess and the coach reads every game you have played there.")
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                RCButton("Link an Account", kind: .secondary) { navigator.push(.settings(.connected)) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private var milestones: some View {
        let items = (profile.overview?.milestones ?? []).prefix(3)
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                heading("Milestones", more: "See All") { open(.milestones) }
                ForEach(items) { MilestoneRow(item: $0) }
            }
        }
    }

    private func heading(_ title: String, more: String, action: @escaping @MainActor () -> Void) -> some View {
        HStack {
            overline(title).accessibilityAddTraits(.isHeader)
            Spacer(minLength: RCSpacing.s8)
            Button(action: action) {
                Text(verbatim: more).rcTextStyle(RCType.ui).underline().foregroundStyle(RCColor.text)
                    .frame(minWidth: RCSize.touchTarget, minHeight: RCSize.touchTarget, alignment: .trailing).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(more) \(title)")
        }
    }

    private func overline(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
    }
}

struct RatingCard: View {
    @Bindable var model: ProfileModel
    let profile: PlayerProfile
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let pool = model.currentPool
        let rating = profile.player.rating(pool)
        let history = model.ratings[pool]?.value
        RCCard(padding: .compact) {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                let layout = textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s12))
                layout {
                    Text(verbatim: rating.map { ProfileText.rating($0.rating, isProvisional: $0.provisional) } ?? "—")
                        .rcTextStyle(RCType.statNumber).foregroundStyle(RCColor.text)
                    if let rating {
                        let change = history?.delta.map { " · 90 days \(ProfileText.signed($0))" } ?? ""
                        Text(verbatim: "Peak \(rating.peak)\(change)").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(rating.map { "\(pool.title) rating \($0.rating), peak \($0.peak)" } ?? "No \(pool.title) rating yet")
                RCSegmented(model.pools, selection: Binding { model.currentPool } set: { model.pool = $0 }, isCompact: true) { $0.title }
                chart(pool, history)
            }
        }
        .task(id: pool) { await model.loadRating(pool) }
    }

    @ViewBuilder private func chart(_ pool: TimeClass, _ history: RatingHistory?) -> some View {
        if let history {
            RCRatingChart(profile.states.newUser ? [] : history.chart, label: history.aria)
        } else if case .failed = model.ratings[pool] {
            PartError { await model.loadRating(pool) }.frame(minHeight: RCRatingChart.height)
        } else if profile.states.newUser || profile.player.rating(pool) == nil {
            RCRatingChart([], label: "")
        } else {
            RCSkeletonGroup { RCSkeleton(height: RCRatingChart.height) }
        }
    }
}

/// One part of the page did not load. The rest stays.
struct PartError: View {
    var text = "Couldn't load this tab."
    let retry: @MainActor () async -> Void
    @State private var isBusy = false

    var body: some View {
        VStack(spacing: RCSpacing.s8) {
            Text(verbatim: text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            RCButton("Try Again", kind: .secondary, size: .small, isLoading: isBusy, loadingTitle: "Loading…") {
                Task {
                    isBusy = true
                    await retry()
                    isBusy = false
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, RCSpacing.s16)
    }
}

/// The last position, who it was against, and how it ended.
struct ProfileGameRow: View {
    let row: GameRow
    let isOwn: Bool
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let outcome = ProfileText.result(row.result)
        Button(action: open) {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: row.finalFen, orientation: row.color, size: 44).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                        Text(verbatim: row.opponent.name).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                        Text(verbatim: ProfileText.opponent(row)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).fixedSize()
                    }
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                    Text(verbatim: ProfileText.about(row)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                    if textSize.isAccessibilitySize { end(outcome) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !textSize.isAccessibilitySize { end(outcome) }
            }
            .padding(.vertical, RCSpacing.s8)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ProfileText.spoken(row))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("profile-game")
    }

    private func end(_ outcome: (word: String, tone: RCTone)) -> some View {
        VStack(alignment: .trailing, spacing: RCSpacing.s4) {
            RCTag(outcome.word, tone: outcome.tone)
            Text(verbatim: row.ratingDelta.map(ProfileText.signed) ?? row.playedAtLabel).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
        }
        .fixedSize()
    }

    /// The person's own game opens in the review, somebody else's as it was played. Both need an account.
    private func open() {
        if services.session.me == nil {
            navigator.present(.signIn)
        } else {
            navigator.push(isOwn ? .review(ReviewLink(ref: row.ref)) : .game(ref: row.ref))
        }
    }
}
