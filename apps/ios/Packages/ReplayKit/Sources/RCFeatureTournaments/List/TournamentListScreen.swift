import RCBoard
import RCData
import RCDesign
import SwiftUI

struct TournamentListScreen: View {
    var tab: TournamentListTab?
    var selected: String?

    var body: some View {
        ScreenModel {
            TournamentListModel(tab: tab, selected: selected, services: $0, navigator: $1)
        } content: {
            TournamentListView(model: $0)
        }
    }
}

struct TournamentListView: View {
    @Bindable var model: TournamentListModel
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isHeaderVisible = true

    var body: some View {
        GeometryReader { screen in
            let isWide = screen.size.width >= Self.wideFrom
            HStack(spacing: 0) {
                list(isWide: isWide)
                if isWide, model.phase == .ready, let row = model.open {
                    ScrollView {
                        ArenaCard(row: row, model: model, isWide: true).padding(RCSpacing.s16)
                    }
                    .frame(width: min(max(screen.size.width * 0.42, 340), 460))
                    .overlay(alignment: .leading) { RCRule(axis: .vertical) }
                }
            }
        }
        .background(RCColor.bg)
        // The bar takes over the name when the big one has scrolled away.
        .topBarTitle(isHeaderVisible ? "" : "Tournaments")
        .topBarTrailing {
            RCIconButton(.copyLink, label: "Join With an Invite Link", kind: .ghost) { model.isAskingForInvite = true }
                .accessibilityIdentifier("tournaments-invite")
        }
        .rcSheet(isPresented: $model.isAskingForInvite, title: "Join With an Invite Link") { InviteForm(model: model) }
        .task(id: Visit(isActive: isActive && scenePhase == .active, isSignedIn: services.session.isSignedIn)) {
            guard isActive, scenePhase == .active else { return }
            await model.load()
        }
        .task(id: PhaseClock(isActive: isActive, now: model.now, count: model.rows.count)) { if isActive { await model.followPhases() } }
    }

    private static let wideFrom: CGFloat = 760

    private struct Visit: Hashable { var isActive, isSignedIn: Bool }
    private struct PhaseClock: Hashable {
        var isActive: Bool
        var now: Date
        var count: Int
    }

    private func list(isWide: Bool) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                RCPageHeader("Tournaments") {
                    // An empty list brings its own picture; very large words need the line for themselves.
                    if !model.rows.isEmpty, !textSize.isAccessibilitySize {
                        RCArt.entryTournament.image.resizable().scaledToFit().frame(width: 56, height: 56).accessibilityHidden(true)
                    }
                }
                    .onGeometryChange(for: Bool.self) { place in
                        place.bounds(of: .scrollView).map { $0.minY < place.size.height / 2 } ?? true
                    } action: { isHeaderVisible = $0 }
                    .onDisappear { isHeaderVisible = false }
                Section {
                    content(isWide: isWide).padding(.horizontal, RCSpacing.screenMargin).padding(.vertical, RCSpacing.s12)
                } header: {
                    tabs
                }
            }
        }
        .refreshable { await model.reload() }
    }

    private var tabs: some View {
        RCTabs(
            TournamentListTab.allCases,
            selection: Binding(get: { model.tab ?? .live }, set: { tab in Task { await model.choose(tab) } }), count: model.count
        ) { $0.title }
        .background(RCColor.bg, ignoresSafeAreaEdges: [])
    }

    @ViewBuilder private func content(isWide: Bool) -> some View {
        switch model.phase {
        case .loading: ListSkeleton()
        case .failed(let error):
            RCErrorState(
                error.isConnectivity ? "You’re Offline" : "Tournaments Didn’t Load",
                message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side. Try again.",
                style: .card, art: error.isConnectivity ? .offline : .error500
            ) { await model.reload() }
        case .ready:
            VStack(spacing: RCSpacing.s12) {
                if model.isStale {
                    RCBanner("This list may be out of date.", kind: .warn, action: ("Try Again", { Task { await model.reload() } }))
                }
                if model.rows.isEmpty {
                    RCEmptyState(
                        (model.tab ?? .live).emptyTitle, message: "New arenas open most evenings.", icon: .tournaments, art: .emptyTournaments,
                        style: .card,
                        primary: model.tab == .finished
                            ? nil : .init("See Past Results") { Task { await model.choose(.finished) } })
                } else {
                    rows(isWide: isWide)
                }
                if model.hasMore {
                    RCButton(
                        model.moreFailed ? "Try Again" : "Show More", kind: .secondary, fills: true, isLoading: model.isLoadingMore,
                        loadingTitle: "Loading…"
                    ) { Task { await model.loadMore() } }
                }
            }
        }
    }

    private func rows(isWide: Bool) -> some View {
        VStack(spacing: RCSpacing.s8) {
            ForEach(model.rows) { row in
                if !isWide, row.id == model.open?.id {
                    ArenaCard(row: row, model: model, isWide: false).transition(.opacity)
                } else {
                    ArenaRowView(row: row, now: model.now, isSelected: isWide && row.id == model.open?.id) {
                        if isWide, row.id == model.open?.id { return model.open(row) }
                        withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { model.selected = row.id }
                    }
                    .transition(.opacity)
                }
            }
        }
    }
}

extension TournamentListTab {
    var title: String {
        switch self {
        case .live: "Live"
        case .upcoming: "Upcoming"
        case .finished: "Finished"
        }
    }

    var emptyTitle: String {
        switch self {
        case .live: "No Tournaments Right Now"
        case .upcoming: "Nothing Scheduled Yet"
        case .finished: "No Finished Tournaments"
        }
    }
}

/// One arena in the list: its position, its name, when.
private struct ArenaRowView: View {
    let row: ArenaRow
    let now: Date
    let isSelected: Bool
    let action: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: row.card.source.fen, orientation: .white, size: Self.board, label: "").accessibilityHidden(true)
                if textSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: RCSpacing.s4) {
                        words
                        tags(alignment: .leading)
                    }
                    Spacer(minLength: 0)
                } else {
                    words.frame(maxWidth: .infinity, alignment: .leading)
                    tags(alignment: .trailing)
                }
            }
            .padding(RCSpacing.sheetGap)
            .background(isSelected ? RCColor.fill : RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(isSelected ? RCColor.borderStrong : RCColor.border, lineWidth: RCStroke.hairline) }
            .contentShape(.rect)
        }
        .buttonStyle(.rcCard)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityHint(isSelected ? "Opens the tournament" : "Shows its position and rules")
        .accessibilityIdentifier("arena-\(row.id)")
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: row.card.name).rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
            Text(verbatim: "\(row.card.clock.label) · \(ArenaCopy.when(row.card, now: now))")
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
        }
        .multilineTextAlignment(.leading)
    }

    private func tags(alignment: HorizontalAlignment) -> some View {
        VStack(alignment: alignment, spacing: RCSpacing.s4) {
            PhaseTag(phase: row.card.phase(at: now))
            if row.isMine { MineTag(visibility: row.card.visibility) }
        }
    }

    private static let board: CGFloat = 48
}

/// The chosen arena: its position, its words, how full it is and the way in.
private struct ArenaCard: View {
    let row: ArenaRow
    let model: TournamentListModel
    let isWide: Bool
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let card = row.card
        let phase = card.phase(at: model.now)
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                head(card, phase)
                Text(verbatim: card.description).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                fill(card, phase)
                VStack(spacing: RCSpacing.s8) {
                    if let action = model.action(for: row) {
                        RCButton(action.title, trailingIcon: .forward, size: .large, fills: true) { model.open(row) }
                            .accessibilityIdentifier("arena-open")
                    }
                    if phase == .live || phase == .finishing {
                        RCButton("Watch the Top Board", kind: .secondary, fills: true) { model.watchTopBoard(row) }
                    }
                }
            }
        }
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("arena-card")
    }

    private func head(_ card: TournamentCard, _ phase: TournamentPhase) -> some View {
        AdaptiveRow(alignment: .top, spacing: RCSpacing.s12) {
            RCMiniBoard(
                fen: card.source.fen, orientation: .white, size: isWide ? Self.largeBoard : Self.board, label: ArenaCopy.boardLabel(card.source))
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                HStack(spacing: RCSpacing.s8) {
                    PhaseTag(phase: phase)
                    if row.isMine { MineTag(visibility: card.visibility) }
                }
                Text(verbatim: card.name).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: "\(card.clock.label) · \(ArenaCopy.when(card, now: model.now))")
                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                Text(verbatim: card.positionsCount > 1 ? "\(card.source.label), and \(card.positionsCount - 1) more" : card.source.label)
                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func fill(_ card: TournamentCard, _ phase: TournamentPhase) -> some View {
        VStack(spacing: RCSpacing.s6) {
            HStack(alignment: .firstTextBaseline) {
                Overline("Players")
                Spacer(minLength: RCSpacing.s8)
                Text(verbatim: card.cap.map { "\(card.players) / \($0)" } ?? "\(card.players)").rcTextStyle(RCType.rating)
                    .foregroundStyle(RCColor.text)
            }
            if let cap = card.cap, phase != .finished {
                RCProgressBar(Double(card.players) / Double(max(cap, 1)), label: "Places taken")
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ArenaCopy.places(card.players, cap: phase == .finished ? nil : card.cap))
    }

    private static let board: CGFloat = 96
    private static let largeBoard: CGFloat = 120
}

private struct InviteForm: View {
    @Bindable var model: TournamentListModel
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            RCField("Link or Code", hint: "The full link, or its 8-character code.", error: model.inviteProblem) {
                RCTextField("Paste the link or code", text: $model.inviteText, icon: .copyLink, showsClear: true)
                    .focused($isTyping)
                    .submitLabel(.go)
                    .onSubmit(model.openInvite)
                    .accessibilityIdentifier("invite-field")
            }
            #if os(iOS)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            #endif
            RCButton("Open Invite", size: .large, fills: true, action: model.openInvite)
                .disabled(model.inviteText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("invite-open")
        }
        .onAppear { isTyping = true }
    }
}

private struct ListSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                RCCard {
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        HStack(alignment: .top, spacing: RCSpacing.s12) {
                            RCSkeleton(width: 96, height: 96)
                            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                                RCSkeleton(width: 56, height: RCSpacing.s16)
                                RCSkeleton(width: 160, height: RCSpacing.s24)
                                RCSkeleton(width: 120, height: RCSpacing.s12)
                            }
                        }
                        RCSkeleton(height: RCSpacing.s12)
                        RCSkeleton(height: RCSize.buttonLarge)
                    }
                }
                ForEach(0..<3, id: \.self) { _ in RCSkeletonRow() }
            }
        }
    }
}
