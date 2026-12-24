import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The legend practice set: what shows, what is chosen (docs/native/analysis/09 §5.3).
@MainActor @Observable
final class PositionsModel {
    struct Theme: Hashable, Identifiable {
        let key: String
        let count: Int
        var id: String { key }
    }

    let list = Loader<[PositionCard]>()
    private(set) var themes: Set<String> = []
    private var chosen: String?
    /// Grows with each choice of the person, so that the page can show the board.
    private(set) var choices = 0

    /// "Tal positions arrive in January"
    var hint: String? { (try? list.meta?.decode(PositionsMeta.self))?.hint?.trimmed }

    /// Everything that can be played at this time.
    func available(at now: Date) -> [PositionCard] { (list.value ?? []).filter { $0.availableFrom.map { $0 <= now } ?? true } }

    func shown(at now: Date) -> [PositionCard] {
        available(at: now).filter { themes.isEmpty || !themes.isDisjoint(with: $0.themes) }
    }

    /// The themes of the set, the most common first.
    func chips(at now: Date) -> [Theme] {
        var counts: [String: Int] = [:]
        for position in available(at: now) { for theme in Set(position.themes) { counts[theme, default: 0] += 1 } }
        return counts.map(Theme.init).sorted { ($1.count, $0.key) < ($0.count, $1.key) }
    }

    /// The person's choice while it is in the list, else the first.
    func selected(at now: Date) -> PositionCard? {
        let shown = shown(at: now)
        return shown.first { $0.slug == chosen } ?? shown.first
    }

    func choose(_ slug: String) {
        chosen = slug
        choices += 1
    }

    func toggle(_ theme: String) { if themes.remove(theme) == nil { themes.insert(theme) } }
    func clearThemes() { themes = [] }
}

/// The positions as a screen of its own.
struct PositionsRoute: View {
    @Environment(\.navigator) private var navigator
    var body: some View { PositionsSection { navigator.push(.legends) } }
}

/// LN3: the positions to play against the engine.
struct PositionsSection: View {
    let openLegends: @MainActor () -> Void
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var model = PositionsModel()
    @State private var isFiltering = false
    @State private var width: CGFloat = 0

    init(openLegends: @escaping @MainActor () -> Void) { self.openLegends = openLegends }

    private var now: Date { services.clock.now }
    private var access: LearnAccess { LearnAccess(session: services.session) }
    /// The board beside the list.
    private var isWide: Bool { width >= 760 && !textSize.isAccessibilitySize }

    var body: some View {
        LearnPage(scrollsToTop: isWide ? 0 : model.choices, refresh: { await load(reload: true) }) {
            if model.list.isOffline, model.list.value != nil { OfflineNote { await load(reload: true) } }
            content
        } bottom: {
            if let position = model.selected(at: now) { actions(position) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .catalogTask(access.catalogVersion) { await load() }
        .rcSheet(isPresented: $isFiltering, title: "Filter positions") { filter }
    }

    @ViewBuilder private var content: some View {
        if model.list.value != nil {
            if model.available(at: now).isEmpty {
                RCEmptyState(
                    "No positions yet", message: "The legend positions are being prepared. Meet the legends in the meantime.",
                    art: .entryLegend, primary: .init("Browse Legends", run: openLegends))
            } else if isWide {
                HStack(alignment: .top, spacing: RCSpacing.s24) {
                    preview.frame(width: min(RCSize.maxBoardReview, width * 0.52))
                    list
                }
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: 1180)
                .frame(maxWidth: .infinity)
            } else {
                preview
                list.padding(RCSpacing.screenMargin)
            }
        } else if let error = model.list.error {
            LoadFailure(
                title: "Failed to fetch chess positions", message: "The position server didn’t answer. Your connection looks fine."
            ).view(error) { await load(reload: true) }
        } else {
            RCSkeletonGroup {
                RCSkeleton(height: isWide ? 420 : max(0, width))
                RCSkeleton(width: 220, height: 26).padding(.horizontal, RCSpacing.screenMargin)
                ForEach(0..<4, id: \.self) { _ in RCSkeletonRow().padding(.horizontal, RCSpacing.screenMargin) }
            }
        }
    }

    // MARK: The chosen position

    @ViewBuilder private var preview: some View {
        if let position = model.selected(at: now) {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                RCBoardPicture(BoardModel(fen: position.fen, orientation: position.heroSide), look: .live, label: position.label)
                    .id(position.slug)
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(verbatim: LearnText.event(position.event, position.year)).rcTextStyle(RCType.rating)
                        Spacer(minLength: RCSpacing.s12)
                        Text(verbatim: LearnText.toMove(position.sideToMove)).rcTextStyle(RCType.rating)
                    }
                    .foregroundStyle(RCColor.textSoft)
                    VStack(alignment: .leading, spacing: RCSpacing.s6) {
                        Text(verbatim: position.title).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                            .accessibilityAddTraits(.isHeader)
                        if let blurb = position.blurb?.trimmed, !blurb.isEmpty {
                            Text(verbatim: blurb).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                        }
                    }
                }
                .padding(.horizontal, isWide ? 0 : RCSpacing.screenMargin)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("selected-position")
        }
    }

    private func actions(_ position: PositionCard) -> some View {
        LearnActions {
            if access.showsPractice {
                RCButton(
                    model.list.isOffline ? "Connect to Start a Game" : access.visitor.label("Play vs Bot", to: "Play"), icon: .tabPlay,
                    size: .large, fills: true
                ) { play(position) }
                .disabled(model.list.isOffline)
                .accessibilityIdentifier("positions-play")
            }
            RCButton("See Details", kind: .secondary, size: .large, fills: !access.showsPractice || textSize.isAccessibilitySize) {
                navigator.push(.legendPosition(slug: position.slug))
            }
            .accessibilityIdentifier("positions-details")
        }
    }

    // MARK: The list

    private var list: some View {
        let shown = model.shown(at: now)
        return VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(spacing: RCSpacing.s8) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    LearnOverline("Featured positions").accessibilityAddTraits(.isHeader)
                    Text(verbatim: LearnText.count(shown.count, "position")).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                }
                Spacer(minLength: 0)
                if !model.chips(at: now).isEmpty {
                    RCButton(
                        model.themes.isEmpty ? "Filter" : "Filter · \(model.themes.count)", icon: .filter, kind: .secondary,
                        isOn: !model.themes.isEmpty
                    ) { isFiltering = true }
                }
            }
            RCCard(padding: .none) {
                if shown.isEmpty {
                    RCEmptyState(
                        nil, message: "No positions match these themes", icon: .filter, style: .card,
                        primary: .init("Clear Filters") { model.clearThemes() })
                } else {
                    RCStack {
                        ForEach(shown) { position in
                            row(position, isSelected: position.slug == model.selected(at: now)?.slug)
                        }
                    }
                }
            }
            if let hint = model.hint, !hint.isEmpty {
                Text(verbatim: hint).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ position: PositionCard, isSelected: Bool) -> some View {
        Button {
            services.haptics.play(.valueStep)
            services.analytics.capture("legend_position_selected", ["position": .string(position.slug)])
            model.choose(position.slug)
        } label: {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: position.fen, orientation: position.heroSide)
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: position.title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    Text(verbatim: LearnText.positionRow(position)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    if let theme = position.themes.first { RCTag(LearnText.theme(theme)) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .padding(.vertical, RCSpacing.sheetGap)
        }
        .buttonStyle(LearnRowStyle(isSelected: isSelected))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityHint("Shows the position on the board")
        .accessibilityIdentifier("position-\(position.slug)")
    }

    // MARK: Filter

    private var filter: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s20) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                LearnOverline("Theme")
                RCFlow {
                    ForEach(model.chips(at: now)) { theme in
                        RCChip(LearnText.theme(theme.key), isOn: model.themes.contains(theme.key)) { model.toggle(theme.key) }
                    }
                }
            }
            LearnButtons {
                if !model.themes.isEmpty { RCButton("Clear", kind: .secondary, size: .large) { model.clearThemes() } }
                RCButton("Show \(LearnText.count(model.shown(at: now).count, "position"))", size: .large, fills: true) {
                    isFiltering = false
                }
            }
        }
        .padding(.bottom, RCSpacing.s8)
    }

    private func play(_ position: PositionCard) {
        services.analytics.capture("legend_cta_clicked", ["position": .string(position.slug), "target": .string("play")])
        navigator.openForMember(.legendStart(slug: position.slug, entry: .catalogue), services, surface: "positions")
    }

    private func load(reload: Bool = false) async {
        await model.list.load(
            .positions(.legendPractice, limit: 50, version: access.catalogVersion), from: services.api, reload: reload)
    }
}
