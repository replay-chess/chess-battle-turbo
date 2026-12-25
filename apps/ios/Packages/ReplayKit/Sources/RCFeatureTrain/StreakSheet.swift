import RCBoard
import RCData
import RCDesign
import SwiftUI

/// Monday to Sunday.
struct WeekDots: View {
    let days: [Bool]
    let label: String
    private static let letters = ["M", "T", "W", "T", "F", "S", "S"]

    var body: some View {
        HStack(spacing: RCSpacing.s16) {
            ForEach(Array(zip(Self.letters, days).enumerated()), id: \.offset) { _, day in
                VStack(spacing: RCSpacing.s6) {
                    Text(verbatim: day.0).rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft)
                    Circle().fill(day.1 ? RCColor.accent : .clear)
                        .overlay { Circle().strokeBorder(day.1 ? RCColor.accent : RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                        .frame(width: 10, height: 10)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}

/// The day streak and the milestones (07 §12): what is reached last, and what comes next.
struct StreakSheet: View {
    let streak: TrainToday.Streak
    let seeAll: @MainActor () -> Void
    @State private var milestones: ScreenLoad<Milestones>?
    @Environment(\.services) private var services

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            HStack(alignment: .center, spacing: RCSpacing.s16) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: "\(streak.current)").rcTextStyle(RCType.statNumber).foregroundStyle(RCColor.text)
                    Text(verbatim: "\(TrainText.plural(streak.current, "day")) in a row · best \(streak.best)")
                        .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
            }
            .accessibilityElement(children: .combine)
            WeekDots(days: streak.week, label: streak.aria)
            Text("Train once a day to keep it. It survives one missed day and starts again after two.")
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            if let value = milestones?.value {
                if let last = value.achieved.first { group("Latest milestone") { MilestoneRow(item: last, isReached: true) } }
                if !value.next.isEmpty {
                    group("Next") { ForEach(Array(value.next.prefix(3))) { MilestoneRow(item: $0, isReached: false) } }
                }
                RCButton("See All Milestones", kind: .secondary, fills: true, action: seeAll)
            } else if milestones?.error == nil {
                RCSkeletonGroup { VStack(spacing: 0) { ForEach(0..<2, id: \.self) { _ in RCSkeletonRow() } } }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task {
            let load = milestones ?? ScreenLoad(services.api) { .myMilestones() }
            milestones = load
            await load.load()
        }
    }

    private func group(_ title: String, @ViewBuilder _ rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            SectionLabel(title)
            RCCard(padding: .none) { RCStack { rows() } }
        }
    }
}

struct MilestoneRow: View {
    let item: MilestoneItem
    let isReached: Bool

    var body: some View {
        HStack(spacing: RCSpacing.s12) {
            picture
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: item.title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                if isReached {
                    if let detail = item.detail { Text(verbatim: detail).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft) }
                } else {
                    HStack(spacing: RCSpacing.s8) {
                        RCProgressBar(item.target > 0 ? Double(item.progress) / Double(item.target) : 0, label: item.title)
                        Text(verbatim: "\(item.progress) / \(item.target)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, RCSpacing.cardPaddingCompact)
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: 68)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var picture: some View {
        if let art = Self.art(item.kind, isReached: isReached), art.isAvailable {
            art.image.resizable().scaledToFit().frame(width: RCBoardTokens.miniDefault, height: RCBoardTokens.miniDefault).accessibilityHidden(true)
        } else if let fen = item.fen {
            RCMiniBoard(fen: fen, orientation: .white, label: "").opacity(isReached ? 1 : RCOpacity.milestoneLocked)
        } else {
            RCIcon.star.view(size: RCSize.iconEmpty).foregroundStyle(RCColor.accent)
                .frame(width: RCBoardTokens.miniDefault, height: RCBoardTokens.miniDefault)
                .background(RCColor.fill, ignoresSafeAreaEdges: [])
                .opacity(isReached ? 1 : RCOpacity.milestoneLocked)
        }
    }

    /// The object of a milestone, in flat graphite until it is reached.
    static func art(_ kind: String, isReached: Bool = true) -> RCArt? {
        switch kind {
        case "FIRST_REVIEW": isReached ? .msFirstReview : .msFirstReviewLocked
        // One object for every step: 10, 50 and 100 reviews.
        case let kind where kind.hasPrefix("REVIEWS_"): isReached ? .msReviews100 : .msReviews100Locked
        case "RATING_PEAK": isReached ? .msRatingPeak : .msRatingPeakLocked
        case let kind where kind.hasPrefix("STREAK_"): isReached ? .msStreak7 : .msStreak7Locked
        case let kind where kind.hasPrefix("BANK_FIXED_"): isReached ? .msBank50 : .msBank50Locked
        case "MATE_LIKE_LEGEND": isReached ? .msMateLegend : .msMateLegendLocked
        case "LEGEND_SET": isReached ? .msLegendSet : .msLegendSetLocked
        case "TOURNAMENT_PODIUM": isReached ? .msPodium : .msPodiumLocked
        default: isReached ? nil : .milestoneLocked
        }
    }
}
