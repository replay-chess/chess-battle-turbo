import RCData
import RCDesign
import SwiftUI

/// Search, filter and what the list shows (docs/native/analysis/09 §5.1).
@MainActor @Observable
final class LegendsModel {
    let list = Loader<[LegendCard]>()
    var query = ""
    var era: LegendCard.Era?

    var legends: [LegendCard] { list.value ?? [] }

    /// The eras that have a legend, in the order of time.
    var eras: [LegendCard.Era] {
        let present = Set(legends.compactMap(\.eraKey))
        return LearnText.eras.filter(present.contains)
    }

    var shown: [LegendCard] { filtered(era: era) }

    /// How many legends the filter sheet's button promises.
    func count(for era: LegendCard.Era?) -> Int { filtered(era: era).count }

    var isFiltered: Bool { era != nil || !query.trimmed.isEmpty }

    var noMatchTitle: String {
        query.trimmed.isEmpty ? "No legend in this era yet" : "No legend matches “\(query.trimmed)”"
    }

    func clear() {
        query = ""
        era = nil
    }

    private func filtered(era: LegendCard.Era?) -> [LegendCard] {
        legends.filter { (era == nil || $0.eraKey == era) && LearnText.matches($0.name, query) }
    }
}

/// LN1: all legends.
struct LegendsSection: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var model = LegendsModel()
    @State private var isFiltering = false
    /// To the positions: another tab on the root, a new screen anywhere else.
    var openPositions: @MainActor () -> Void

    var body: some View {
        LearnPage(searching: model.query.trimmed.isEmpty ? nil : AnyHashable(model.shown.map(\.slug)), refresh: { await load(reload: true) }) {
            if model.list.isOffline, model.list.value != nil { OfflineNote { await load(reload: true) } }
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                LearnHeader("Play through the games that shaped chess", overline: "Learn · Chess legends")
                content
            }
            .padding(RCSpacing.screenMargin)
        }
        .catalogTask(services.session.me?.catalogVersion) { await load() }
        .onAppear { services.analytics.capture("legend_catalogue_viewed") }
        .rcSheet(isPresented: $isFiltering, title: "Filter legends") { filter }
    }

    @ViewBuilder private var content: some View {
        if let legends = model.list.value {
            if legends.isEmpty {
                RCEmptyState(
                    "No Legends Yet", message: "The legends are being prepared. The legend positions are ready to play.",
                    art: .legend, primary: .init("Legend Positions", run: openPositions))
            } else {
                tools.searchAnchor()
                Text(verbatim: LearnText.count(model.shown.count, "legend")).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                    .accessibilityAddTraits(.updatesFrequently)
                if model.shown.isEmpty {
                    RCEmptyState(
                        model.noMatchTitle, message: "Try another name or clear the filter.", icon: .search, style: .card,
                        primary: .init("Clear Search") { model.clear() })
                } else {
                    LearnGrid {
                        ForEach(model.shown) { legend in
                            LegendRow(legend: legend) { navigator.push(.legend(slug: legend.slug)) }
                        }
                    }
                }
            }
        } else if let error = model.list.error {
            LoadFailure(title: "Failed to fetch the legends", message: "The catalogue server didn’t answer. Your connection looks fine.")
                .view(error) { await load(reload: true) }
            RCButton("Legend Positions", kind: .text, action: openPositions).frame(maxWidth: .infinity)
        } else {
            RCSkeletonGroup {
                RCSkeleton(height: RCSize.buttonLarge)
                RCSkeleton(width: 80, height: 12)
                LearnGrid { ForEach(0..<8, id: \.self) { _ in RCSkeleton(height: 92) } }
            }
        }
    }

    private var tools: some View {
        let layout =
            textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        return layout {
            RCSearchField("Search legends", text: $model.query)
                .onSubmit { services.analytics.capture("legends_searched", ["results": .int(Int64(model.shown.count))]) }
            RCButton(
                model.era.flatMap(LearnText.era) ?? "Filter", icon: .filter, kind: .secondary, fills: textSize.isAccessibilitySize,
                isOn: model.era != nil
            ) { isFiltering = true }
            .accessibilityLabel(model.era.flatMap(LearnText.era).map { "Filter: \($0)" } ?? "Filter")
        }
    }

    private var filter: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s20) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                LearnOverline("Era")
                RCFlow {
                    RCChip("All", isOn: model.era == nil) { pick(nil) }
                    ForEach(model.eras, id: \.self) { era in
                        RCChip(LearnText.era(era) ?? "", isOn: model.era == era) { pick(era) }
                    }
                }
            }
            RCButton("Show \(LearnText.count(model.shown.count, "legend"))", size: .large, fills: true) { isFiltering = false }
        }
        .padding(.bottom, RCSpacing.s8)
    }

    private func pick(_ era: LegendCard.Era?) {
        model.era = era
        services.analytics.capture("legends_filtered", ["era": era.map { .string($0.rawValue) } ?? .null])
    }

    private func load(reload: Bool = false) async {
        await model.list.load(.legends(version: services.session.me?.catalogVersion), from: services.api, reload: reload)
    }
}

/// One legend in the catalogue.
struct LegendRow: View {
    let legend: LegendCard
    let open: @MainActor () -> Void

    var body: some View {
        LearnCardButton(action: open) {
            HStack(spacing: RCSpacing.s12) {
                LegendPortrait(name: legend.name, url: legend.portrait?.url96, size: 44)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: legend.name).rcTextStyle(RCType.wordmark, capped: false).foregroundStyle(RCColor.text)
                    Text(verbatim: LearnText.legendMeta(legend).wrapped).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: LearnText.legendCounts(legend).wrapped).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(RCSpacing.cardPaddingCompact)
            .frame(minHeight: 72)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(legend.name). \(LearnText.legendMeta(legend)). \(LearnText.legendCounts(legend))")
        .accessibilityIdentifier("legend-\(legend.slug)")
    }
}
