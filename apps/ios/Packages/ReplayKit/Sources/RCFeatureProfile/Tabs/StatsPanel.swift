import RCData
import RCDesign
import SwiftUI

struct StatsPanel: View {
    @Bindable var model: ProfileModel
    let profile: PlayerProfile
    @Environment(\.navigator) private var navigator
    @Environment(\.services) private var services
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let pool = model.currentPool
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                overline("\(pool.title) · last 90 days")
                PoolPicker(model: model)
            }
            switch model.stats[pool] {
            case .loaded(let stats): content(stats)
            case .failed: PartError { await model.loadStats(pool) }
            case .loading, nil:
                RCSkeletonGroup { VStack(spacing: RCSpacing.s12) { RCSkeleton(height: 72); RCSkeleton(height: 120); RCSkeleton(height: 170) } }
            }
        }
        .task(id: pool) { await model.loadStats(pool) }
    }

    @ViewBuilder private func content(_ stats: PlayerStats) -> some View {
        if stats.enough {
            if let line = stats.statLine { Text(verbatim: line).rcTextStyle(RCType.bodyLarge).foregroundStyle(RCColor.text) }
            ResultTiles([
                ("Games", stats.games, RCColor.text), ("Won", stats.wins, RCColor.good), ("Drawn", stats.draws, RCColor.text),
                ("Lost", stats.losses, RCColor.bad),
            ])
            phases(stats)
            highlights(stats)
            colours(stats)
        } else {
            RCEmptyState(
                "Not Enough Games Yet",
                message: model.isOwn
                    ? "Play 5 rated \(stats.pool.title.lowercased()) games to see your stats."
                    : "Stats appear after 5 rated \(stats.pool.title.lowercased()) games.",
                art: .emptyGames, style: .card, primary: model.isOwn ? .init("Play a Game") { navigator.switchTab(.play) } : nil)
        }
    }

    // MARK: - Accuracy

    private func phases(_ stats: PlayerStats) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            overline("Accuracy by phase").accessibilityAddTraits(.isHeader)
            phase("Opening", stats.phases.opening)
            phase("Middlegame", stats.phases.middlegame)
            phase("Endgame", stats.phases.endgame)
            if let band = stats.band { Text(verbatim: "Ochre tick: average for \(band.label).").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            if stats.pendingAnalysis > 0 {
                Text(verbatim: "Analysing \(stats.pendingAnalysis) \(stats.pendingAnalysis == 1 ? "game" : "games")…").rcTextStyle(RCType.ui)
                    .foregroundStyle(RCColor.textSoft)
            }
        }
    }

    private func phase(_ name: String, _ phase: PlayerStats.Phase) -> some View {
        let value = phase.you.map { "\(Int($0.rounded()))%" } ?? "—"
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s4)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        return layout {
            Text(verbatim: name).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                .frame(width: textSize.isAccessibilitySize ? nil : 96, alignment: .leading)
            GeometryReader { box in
                Rectangle().fill(RCColor.fill)
                    .overlay(alignment: .leading) { Rectangle().fill(RCColor.text).frame(width: box.size.width * share(phase.you)) }
                    .overlay(alignment: .leading) {
                        if let band = phase.band {
                            Rectangle().fill(RCColor.warn).frame(width: 3, height: 16)
                                .background { Rectangle().fill(RCColor.bg).padding(.horizontal, -1) }
                                .offset(x: box.size.width * share(band) - 1.5)
                        }
                    }
            }
            .frame(height: 8)
            Text(verbatim: value).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text)
                .frame(width: textSize.isAccessibilitySize ? nil : 48, alignment: .trailing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name) accuracy")
        .accessibilityValue((phase.you == nil ? "not known yet" : value) + (phase.band.map { ", average \(Int($0.rounded()))%" } ?? ""))
    }

    private func share(_ percent: Double?) -> Double { min(max((percent ?? 0) / 100, 0), 1) }

    // MARK: - Highlights

    @ViewBuilder private func highlights(_ stats: PlayerStats) -> some View {
        let h = stats.highlights
        if h.highest != nil || h.bestWin != nil || h.bestStreak != nil || h.avgOpponent != nil {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                overline("Highlights").accessibilityAddTraits(.isHeader)
                RCStack {
                    if let highest = h.highest { row("Highest rating", "\(highest.rating)", ProfileText.day(highest.at)) }
                    if let win = h.bestWin {
                        Button {
                            if services.session.me == nil { navigator.present(.signIn) } else {
                                navigator.push(model.isOwn ? .review(ReviewLink(ref: win.gameRef)) : .game(ref: win.gameRef))
                            }
                        } label: { row("Best win", "\(win.rating)", win.opponent, isLink: true) }
                            .buttonStyle(.plain)
                    }
                    if let streak = h.bestStreak, streak.n > 1 { row("Best win streak", "\(streak.n)", ProfileText.day(streak.to)) }
                    if let average = h.avgOpponent { row("Average opponent", "\(average)", nil) }
                }
            }
        }
    }

    private func row(_ name: String, _ value: String, _ detail: String?, isLink: Bool = false) -> some View {
        HStack(spacing: RCSpacing.s8) {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: name).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                if let detail { Text(verbatim: detail).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: value).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text)
            if isLink { RCIcon.forward.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft).accessibilityHidden(true) }
        }
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.rowSettings)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func colours(_ stats: PlayerStats) -> some View {
        if stats.byColour.whiteScorePct != nil || stats.byColour.blackScorePct != nil {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                overline("By colour").accessibilityAddTraits(.isHeader)
                RCStatGrid(
                    [.init("White", value: stats.byColour.whiteScorePct.map { "\($0)%" } ?? "—"),
                     .init("Black", value: stats.byColour.blackScorePct.map { "\($0)%" } ?? "—")], columns: 2)
                Text(verbatim: model.isOwn ? "Your score with each colour: wins plus half the draws." : "Score with each colour: wins plus half the draws.")
                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
        }
    }

    private func overline(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
    }
}

/// Numbers in the colours of a win and a loss, side by side.
struct ResultTiles: View {
    private let items: [(name: String, count: Int, color: Color)]
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ items: [(name: String, count: Int, color: Color)]) { self.items = items }

    var body: some View {
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout {
            ForEach(items, id: \.name) { item in
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: item.name).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: ProfileText.number(item.count)).rcTextStyle(RCType.statNumber).foregroundStyle(item.color)
                        .fixedSize()
                }
                .padding(RCSpacing.s12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).padding(-RCStroke.hairline / 2) }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// Bullet, blitz, rapid: side by side, or a menu when the letters are too large for that.
struct PoolPicker: View {
    let model: ProfileModel
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let pool = Binding { model.currentPool } set: { model.pool = $0 }
        if textSize.isAccessibilitySize {
            RCSelect(model.pools, selection: pool) { $0.title }.accessibilityLabel("Time control")
        } else {
            RCSegmented(model.pools, selection: pool, isCompact: true) { $0.title }
        }
    }
}
