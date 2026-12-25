import RCData
import RCDesign
import SwiftUI

/// RV1, My Games: the first screen of the Review tab.
struct ArchiveScreen: View {
    private let services: AppServices
    @State private var model: ArchiveModel
    @State private var isFiltering = false
    @State private var next: ArchiveText.Empty.Action?
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.tabReselectCount) private var reselects
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    init(filter: GamesFilter, services: AppServices) {
        self.services = services
        _model = State(initialValue: ArchiveModel(filter: filter, api: services.api))
    }

    private static let top = "top"
    /// On a tablet the list stays as wide as a hand can follow.
    private static let maxWidth: CGFloat = 760

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    RCPageHeader("My games", overline: "Review").id(Self.top)
                    content.padding(.horizontal, RCSpacing.screenMargin).padding(.bottom, RCSpacing.s24)
                }
                .frame(maxWidth: Self.maxWidth)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.immediately)
            .refreshable { await model.refresh() }
            .onChange(of: reselects) {
                withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { scroll.scrollTo(Self.top, anchor: .top) }
            }
        }
        .overlay(alignment: .top) { RCRouteProgress(isActive: model.isChanging) }
        .rcSheet(isPresented: $isFiltering, title: "Filters") {
            ArchiveFilterSheet(filter: model.filter, total: model.total) { filter in
                isFiltering = false
                model.apply(filter)
            }
        }
        .task { await model.appeared() }
        .task(id: isActive) {
            guard isActive else { return }
            if services.session.flag("import-v3") { Task { await model.loadImports() } }
            for await event in services.realtime.events(ArchiveModel.events) { model.take(event) }
        }
        .onChange(of: isActive) { if isActive { Task { await model.refresh() } } }
    }

    // MARK: Parts

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .locked(let reason): MembersOnly(reason: reason)
        case .loading:
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                search
                ArchiveSkeleton()
            }
        case .failed(let error):
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                search
                chips
                RCErrorState(
                    "Couldn’t load your games.",
                    message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.", style: .card,
                    art: error.isConnectivity ? .offline : .error500
                ) { await model.retry() }
                    .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            }
        case .ready:
            LazyVStack(alignment: .leading, spacing: RCSpacing.s12) {
                search
                chips
                tabs
                if let run = model.importing { ImportBanner(run: run) }
                if model.isStale {
                    RCBanner(
                        "These are the games of your last visit.", title: "Couldn’t refresh", kind: .warn,
                        action: ("Try Again", { Task { await model.refresh() } }))
                }
                list
            }
        }
    }

    private var search: some View {
        // At the largest sizes the button goes under the field.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        let count = model.filter.chips.count
        return layout {
            RCSearchField("Opponent or opening", text: $model.searchText)
            RCButton(count == 0 ? "Filter" : "Filter · \(count)", icon: .filter, kind: .secondary) { isFiltering = true }
                .accessibilityLabel(count == 0 ? "Filter" : "Filter, \(count) active")
        }
    }

    @ViewBuilder private var chips: some View {
        let chips = model.filter.chips
        if !chips.isEmpty {
            RCFlow {
                ForEach(chips, id: \.self) { chip in
                    RCChip(chip.title, isOn: true, isRemovable: true) { model.remove(chip) }
                }
                RCButton("Clear All", kind: .text) { model.clearFilters() }
            }
        }
    }

    @ViewBuilder private var tabs: some View {
        if services.session.flag("import-v3"), let tabs = model.tabs {
            RCTabs(tabs, selection: Binding(get: { model.filter.source }, set: { model.select($0) })) { source in
                "\(ArchiveText.source(source)) \(model.count(source))"
            }
            // The words stand on the margin and the row scrolls to the edge of the screen.
            .padding(.horizontal, -RCSpacing.screenMargin)
        }
    }

    @ViewBuilder private var list: some View {
        if model.rows.isEmpty {
            empty.opacity(model.isChanging ? Self.changing : 1)
        } else {
            LazyVStack(spacing: 0) {
                ForEach(model.rows) { row in
                    Button { navigator.push(.review(ReviewLink(ref: row.ref, from: .archive))) } label: { ArchiveRow(row: row) }
                        .buttonStyle(ArchiveRowStyle())
                        .accessibilityLabel(ArchiveText.spoken(row))
                        .accessibilityIdentifier("game-row")
                        .onAppear { model.reached(row) }
                    if row.ref != model.rows.last?.ref { RCRule(RCColor.borderSubtle) }
                }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
            .opacity(model.isChanging ? Self.changing : 1)
            .rcAnimation(RCMotion.fade, value: model.isChanging)
            footer
        }
    }

    private static let changing = 0.6

    @ViewBuilder private var footer: some View {
        switch model.more {
        case .none: EmptyView()
        case .idle, .loading:
            HStack(spacing: RCSpacing.s8) {
                RCSpinner()
                Text("Loading more games…").rcTextStyle(RCType.ui)
            }
            .foregroundStyle(RCColor.textSoft)
            .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget)
        case .failed:
            VStack(spacing: RCSpacing.s4) {
                Text("Couldn’t load more").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                RCButton("Try Again", kind: .text) { Task { await model.loadMore() } }
            }
            .frame(maxWidth: .infinity)
        }
    }

    private var empty: some View {
        let source = model.filter.source
        let text = ArchiveText.empty(
            model.filter, isLinked: source.map { model.linked.contains($0 == .lichess ? .lichess : .chesscom) } ?? false,
            canImport: services.session.flag("import-v3"))
        return RCEmptyState(
            text.title, message: text.message, art: text.title == nil ? nil : .emptyGames, style: .card, primary: text.primary.map(button), link: text.link.map(button)
        )
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    private func button(_ action: ArchiveText.Empty.Action) -> RCEmptyState.Action {
        switch action {
        case .play: RCEmptyState.Action("Play a Game", icon: .tabPlay) { navigator.switchTab(.play) }
        case .importGames: RCEmptyState.Action("Import from Chess.com") { navigator.push(.settings(.connected)) }
        case .linkAccount: RCEmptyState.Action("Link Account") { navigator.push(.settings(.connected)) }
        case .clearSearch: RCEmptyState.Action("Clear Search") { model.clearSearch() }
        case .clearFilters: RCEmptyState.Action("Clear Filters") { model.clearFilters() }
        }
    }
}

private struct ImportBanner: View {
    let run: ImportRun

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            HStack(spacing: RCSpacing.s8) {
                RCSpinner()
                Text(verbatim: ArchiveText.importing(run)).rcTextStyle(RCType.overline)
            }
            .foregroundStyle(RCColor.textSoft)
            RCProgressBar(run.total.map { $0 > 0 ? Double(run.imported) / Double($0) : 0 } ?? 0, label: "Import")
        }
        .padding(RCSpacing.s12)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
    }
}

private struct ArchiveSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(spacing: 0) {
                ForEach(0..<9, id: \.self) { index in
                    HStack(spacing: RCSpacing.sheetGap) {
                        RCSkeleton(width: ArchiveRow.tagWidth, height: 20)
                        VStack(alignment: .leading, spacing: RCSpacing.s8) {
                            RCSkeleton(width: index.isMultiple(of: 2) ? 132 : 108, height: 12)
                            RCSkeleton(width: index.isMultiple(of: 3) ? 172 : 148, height: 10)
                        }
                        Spacer(minLength: 0)
                        RCSkeleton(width: 44, height: 10)
                    }
                    .padding(.horizontal, RCSpacing.s12)
                    .frame(height: ArchiveRow.minHeight)
                    if index < 8 { RCRule(RCColor.borderSubtle) }
                }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .accessibilityLabel("Loading your games…")
    }
}
