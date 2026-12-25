import RCBoard
import RCData
import RCDesign
import SwiftUI

/// Every position from the member's own games that they got wrong, on a schedule (07 §5).
struct BankScreen: View {
    @State private var model: BankModel
    @State private var width: CGFloat = 0
    @State private var showsFilter = false
    @State private var menuRow: BankRow?
    @State private var afterMenu: (@MainActor () -> Void)?
    @State private var chosen: String?
    @State private var solving: String?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.scenePhase) private var phase
    @Environment(\.screenActive) private var isActive
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ services: AppServices, _ link: BankLink) { _model = State(initialValue: BankModel(services, link)) }

    var body: some View {
        VStack(spacing: 0) {
            RCRouteProgress(isActive: model.isLoadingFilter)
            content
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .topBarTitle("Mistake Bank")
        .follows(model.whole)
        .task { await model.listen() }
        .task(id: "\(model.whole.value?.nextBatch?.at.timeIntervalSince1970 ?? 0) \(isActive)") { if isActive { await model.watchTheClock() } }
        .onChange(of: model.whole.response?.storedAt, initial: true) { _, at in if at != nil { Task { await model.loaded() } } }
        .onChange(of: phase) { _, phase in if phase == .background { finishRemovals() } }
        .onChange(of: isActive) { _, isActive in if !isActive { finishRemovals() } }
        .onDisappear { finishRemovals() }
        .onAppear {
            model.say = { say($0) }
            services.analytics.capture("bank_viewed")
        }
        .rcSheet(isPresented: $showsFilter, title: "Filter Positions") { FilterSheet(model: model) { showsFilter = false } }
        .rcSheet(item: $menuRow, title: "Position", onClosed: { afterMenu?() }) { row in rowMenu(row) }
    }

    private var isWide: Bool { width >= 700 }

    @ViewBuilder private var content: some View {
        if let reason = model.whole.error?.paywallReason {
            GatePage(place: .bank, reason: reason)
        } else if let page = model.page {
            if page.state == .empty {
                BankEmpty(page: page)
            } else if model.isCaughtUp {
                BankCaughtUp(page: page) { model.choose(tab: .all) }
            } else if isWide {
                HStack(alignment: .top, spacing: 0) {
                    detail.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    VStack(spacing: 0) {
                        list(page)
                        button
                    }
                    .frame(width: min(480, width * 0.46))
                    .overlay(alignment: .leading) { Rectangle().fill(RCColor.border).frame(width: RCStroke.hairline) }
                }
            } else {
                list(page)
                button
            }
        } else if let failure = LoadFailure(model.whole, "your Mistake Bank") {
            ScrollView {
                RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) {
                    await model.whole.load(fresh: true)
                }
                .padding(.horizontal, RCSpacing.screenMargin)
            }
        } else {
            BankSkeleton()
        }
    }

    // MARK: The list

    private func list(_ page: BankPage) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCFlow(spacing: RCSpacing.s6) {
                        ForEach(BankText.tags(page), id: \.text) { tag in RCTag(tag.text, tone: tag.isInk ? .ink : .neutral, size: .medium) }
                        RCOfflineChip(isOffline: model.whole.isOffline)
                    }
                    head
                    if let pause = model.starter.pause { PauseLine(text: pause.text, end: pause.end) }
                }
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s8)
                ForEach(model.sections) { section in
                    Section {
                        ForEach(section.rows) { row in
                            rowView(row)
                            RCRule(RCColor.borderSubtle)
                        }
                    } header: {
                        if let title = section.title { band(title) }
                    }
                }
                .opacity(model.isLoadingFilter ? 0.6 : 1)
                if model.sections.isEmpty, !model.isLoadingFilter { nothing }
                if !model.later.isEmpty { laterBlock(page) }
                more
            }
            .padding(.bottom, RCSpacing.s16)
        }
        .refreshable { await model.refresh() }
        .accessibilityIdentifier("bank-list")
    }

    private var head: some View {
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        return layout {
            RCSegmented(
                [BankLink.View.all, .due], selection: Binding { model.tab } set: { model.choose(tab: $0) }, hugs: true, detail: { model.count($0) }
            ) { $0 == .due ? "Due" : "All" }
            // The tabs count too, so on a narrow screen this goes first.
            ViewThatFits(in: .horizontal) {
                Text(verbatim: model.total).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).fixedSize()
                Color.clear.frame(width: 0, height: 0)
            }
            if !textSize.isAccessibilitySize { Spacer(minLength: 0) }
            Button { showsFilter = true } label: {
                HStack(spacing: RCSpacing.s6) {
                    RCIcon.filter.scaled(size: RCSize.iconControl)
                    if width >= 380 { Text("Filter").rcTextStyle(RCType.buttonSecondary).fixedSize() }
                    RCCountBadge(model.filter.count)
                }
                .foregroundStyle(RCColor.text)
                .padding(.horizontal, RCSpacing.s12)
                .frame(minHeight: RCSize.button)
                .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
            }
            .buttonStyle(.rcCard)
            .accessibilityLabel(model.filter.count > 0 ? "Filter, \(model.filter.count) on" : "Filter")
            .accessibilityIdentifier("bank-filter")
        }
    }

    private func band(_ title: String) -> some View {
        // It stays on top while its rows scroll by, so very large text must not fill the page with it.
        Text(verbatim: title).rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.textSoft)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s8)
            .background(RCColor.fill, ignoresSafeAreaEdges: [])
            .accessibilityAddTraits(.isHeader)
    }

    private func rowView(_ row: BankRow) -> some View {
        var more: (@MainActor () -> Void)?
        if services.session.flag("bank-remove") { more = { openMenu(row) } }
        return BankRowView(
            row: row, isSelected: isWide && detailRow?.cardRef == row.cardRef, isBusy: solving == row.cardRef,
            open: { if isWide { chosen = row.cardRef } else { solve(row) } }, more: more)
    }

    private func openMenu(_ row: BankRow) {
        afterMenu = nil
        menuRow = row
    }

    @ViewBuilder private var nothing: some View {
        if model.filter.isEmpty {
            RCEmptyState("Nothing is due right now", message: "Your positions come back on their schedule.", style: .card, link: .init("Show All Positions") { model.choose(tab: .all) })
                .padding(RCSpacing.screenMargin)
        } else {
            RCEmptyState("Nothing matches these filters", message: "Clear a filter to see positions again.", style: .card, link: .init("Clear Filters") { model.choose(BankFilter()) })
                .padding(RCSpacing.screenMargin)
        }
    }

    @ViewBuilder private func laterBlock(_ page: BankPage) -> some View {
        band("Scheduled later · \(max(model.later.count, page.counts.all - page.counts.dueRaw))")
        ForEach(model.later.prefix(5)) { row in
            rowView(row)
            RCRule(RCColor.borderSubtle)
        }
        RCButton("Browse All \(page.counts.all) Positions", kind: .secondary, fills: true) { model.choose(tab: .all) }
            .padding(RCSpacing.screenMargin)
    }

    @ViewBuilder private var more: some View {
        if model.isLoadingMore {
            HStack(spacing: RCSpacing.s8) {
                RCSpinner(size: 16)
                Text("Loading more positions…").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
            .frame(maxWidth: .infinity).padding(RCSpacing.s16)
        }
        Color.clear.frame(height: 1).onAppear { Task { await model.loadMore() } }.id(model.pool.count)
    }

    @ViewBuilder private var button: some View {
        if let button = model.button {
            BottomBar {
                RCButton(
                    model.whole.isOffline ? "Needs a Connection" : button.title, size: .large, fills: true, isLoading: model.starter.isBusy && solving == nil
                ) {
                    Task { if let ref = await model.start(button) { navigator.push(.trainSession(.resume(ref))) } }
                }
                .disabled(model.whole.isOffline || model.starter.isBusy)
                .accessibilityIdentifier("bank-start")
            }
        }
    }

    // MARK: The big board of a wide screen

    private var detailRow: BankRow? { model.pool.first { $0.cardRef == chosen } ?? model.sections.first?.rows.first }

    @ViewBuilder private var detail: some View {
        if let row = detailRow {
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    RCBoardPicture(BoardModel(fen: row.fen, orientation: row.orient, lastMove: row.lastMove.flatMap { BoardMove(uci: $0.from + $0.to) }), look: .live, label: BankText.board(row))
                        .frame(maxWidth: 560)
                    SectionLabel(row.theme.label)
                    HStack(spacing: RCSpacing.s8) {
                        RCGradeBadge(TrainText.grade(row.judgement))
                        Text(verbatim: BankText.played(row)).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                    }
                    Text(verbatim: BankText.game(row)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButtonRow {
                        RCButton("Solve This One", icon: .playMoves, fills: true, isLoading: solving == row.cardRef) { solve(row) }
                        RCButton("See It in Your Game", kind: .secondary, fills: true) { seeInGame(row) }
                    }
                }
                .padding(RCSpacing.s20)
            }
        }
    }

    // MARK: Actions

    private func solve(_ row: BankRow) {
        guard !model.whole.isOffline else {
            toasts?.show("Needs a connection", kind: .warning)
            return
        }
        guard solving == nil else { return }
        solving = row.cardRef
        Task {
            if let ref = await model.solve(row) { navigator.push(.trainSession(.resume(ref))) }
            solving = nil
        }
    }

    private func seeInGame(_ row: BankRow) {
        services.analytics.capture("bank_see_in_game_clicked")
        navigator.push(.review(ReviewLink(ref: row.gameRef, ply: row.gamePly)))
    }

    private func rowMenu(_ row: BankRow) -> some View {
        VStack(spacing: 0) {
            menuItem("Solve This One", .playMoves) { solve(row) }
            menuItem("See It in Your Game", .tabReview) { seeInGame(row) }
            menuItem("Remove From Bank", .remove, isDanger: true) { model.remove(row) }
        }
    }

    private func menuItem(_ title: String, _ icon: RCIcon, isDanger: Bool = false, _ run: @escaping @MainActor () -> Void) -> some View {
        RCMenuRow(title, icon: icon, isDanger: isDanger) {
            afterMenu = run
            menuRow = nil
        }
    }

    private static let toastID = "bank-removed"

    /// The toast's button has nothing to undo once the server knows.
    private func finishRemovals() {
        model.confirmAll()
        toasts?.dismiss(id: Self.toastID)
    }

    private func say(_ news: BankNews) {
        switch news {
        case .removed(let row):
            toasts?.show(
                RCToast(
                    "Removed from your Mistake Bank", kind: .undo, action: RCToast.Action("Undo") { [model] in model.undo(row) }, id: Self.toastID, seconds: 6))
        case .notRemoved: toasts?.show("Couldn’t remove that position.", kind: .error)
        case .failed(let text): toasts?.show(text, kind: .error)
        }
    }
}

struct BankRowView: View {
    let row: BankRow
    let isSelected: Bool
    let isBusy: Bool
    let open: @MainActor () -> Void
    let more: (@MainActor () -> Void)?
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(alignment: .center, spacing: 0) {
            // The button only draws the press. It would also open when a finger swipes sideways over the row, which people do to
            // remove one; a tap ends as soon as the finger moves away.
            Button {} label: { content }
                .buttonStyle(.rcCard)
                .simultaneousGesture(TapGesture().onEnded { open() })
                .accessibilityElement(children: .ignore)
                .accessibilityAction { open() }
                .accessibilityLabel(BankText.spoken(row))
                .accessibilityHint("Solves this position")
                .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
                .accessibilityIdentifier("bank-row")
            if let more {
                RCIconButton(.more, label: "More for \(row.theme.label), move \(row.moveNo)", kind: .ghost, action: more)
                    .padding(.trailing, RCSpacing.s4)
            }
        }
        .background(isSelected ? RCColor.accentSelection : .clear, ignoresSafeAreaEdges: [])
    }

    private var content: some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(alignment: .center, spacing: RCSpacing.s12))
        return layout {
            RCMiniBoard(fen: row.fen, orientation: row.orient, lastMove: row.lastMove.flatMap { BoardMove(uci: $0.from + $0.to) }, label: "")
                .overlay { if isBusy { RCColor.bg.opacity(0.6).overlay { RCSpinner(size: 20) } } }
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                RCFlow(spacing: RCSpacing.s8, rowSpacing: RCSpacing.s4) {
                    Text(verbatim: row.theme.label).rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.textSoft)
                    if row.isDue { RCTag("Due", tone: .warn) } else if let next = row.nextLabel {
                        Text(verbatim: next).rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.textMuted)
                    }
                }
                HStack(spacing: RCSpacing.s6) {
                    RCGradeBadge(TrainText.grade(row.judgement))
                    Text(verbatim: BankText.played(row)).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                }
                Text(verbatim: BankText.game(row)).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                HStack(spacing: 3) {
                    ForEach(0..<5, id: \.self) { i in
                        Circle().fill(i < row.mastery ? RCColor.accent : .clear)
                            .overlay { Circle().strokeBorder(i < row.mastery ? RCColor.accent : RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                            .frame(width: 7, height: 7)
                    }
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, RCSpacing.screenMargin)
        .padding(.trailing, more == nil ? RCSpacing.screenMargin : RCSpacing.s4)
        .padding(.vertical, RCSpacing.s8)
        .contentShape(.rect)
    }
}

/// Chips of theme, phase and whose mistake it was. Each tap applies at once (07 §5.2).
private struct FilterSheet: View {
    let model: BankModel
    let close: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s20) {
            if let facets = model.page?.facets {
                if !model.filter.isEmpty { active(facets) }
                group("Theme", facets.theme, isOn: { model.filter.theme == $0 }) { $1.theme = $0 }
                group("Phase", facets.phase, isOn: { model.filter.phase?.rawValue == $0 }) { $1.phase = $0.flatMap { GamePhase(rawValue: $0) } }
                group("Source", facets.source, isOn: { model.filter.source?.rawValue == $0 }) { $1.source = $0.flatMap { BankSource(rawValue: $0) } }
            }
            RCButtonRow {
                RCButton("Clear All", kind: .secondary, size: .large, fills: true) { model.choose(BankFilter()) }
                    .disabled(model.filter.isEmpty)
                RCButton(BankText.show(model.matching), size: .large, fills: true, action: close)
                    .accessibilityIdentifier("filter-show")
            }
        }
    }

    @ViewBuilder private func active(_ facets: BankPage.Facets) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            SectionLabel("Active")
            RCFlow(spacing: RCSpacing.s8) {
                if let key = model.filter.theme { chip(key, facets.theme) { $0.theme = nil } }
                if let key = model.filter.phase?.rawValue { chip(key, facets.phase) { $0.phase = nil } }
                if let key = model.filter.source?.rawValue { chip(key, facets.source) { $0.source = nil } }
            }
        }
    }

    private func chip(_ key: String, _ facets: [Facet], _ remove: @escaping (inout BankFilter) -> Void) -> some View {
        let label = facets.first { $0.key == key }?.label ?? key
        return RCChip(label, isOn: true, isRemovable: true) {
            var filter = model.filter
            remove(&filter)
            model.choose(filter)
        }
        .accessibilityLabel("Remove filter \(label)")
    }

    @ViewBuilder private func group(
        _ title: String, _ facets: [Facet], isOn: @escaping (String) -> Bool, _ set: @escaping (String?, inout BankFilter) -> Void
    ) -> some View {
        if !facets.isEmpty {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                SectionLabel(title)
                RCFlow(spacing: RCSpacing.s8) {
                    ForEach(facets, id: \.key) { facet in
                        RCChip("\(facet.label) · \(facet.n)", isOn: isOn(facet.key)) {
                            var filter = model.filter
                            set(isOn(facet.key) ? nil : facet.key, &filter)
                            model.choose(filter)
                        }
                        .accessibilityIdentifier("filter-\(facet.key)")
                    }
                }
            }
        }
    }
}

// MARK: - Without a list

private struct BankEmpty: View {
    let page: BankPage
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    if RCArt.emptyBank.isAvailable {
                        RCArt.emptyBank.image.resizable().scaledToFit().frame(width: 96, height: 96)
                            .frame(maxWidth: .infinity).accessibilityHidden(true)
                    }
                    HStack(spacing: RCSpacing.s12) {
                        RCMiniBoard(fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19", size: 72, label: "").opacity(0.55)
                        VStack(alignment: .leading, spacing: RCSpacing.s4) {
                            SectionLabel("Example")
                            Text("Loose piece").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                            Text("vs your opponent · move 19").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(RCSpacing.s12)
                    .overlay { Rectangle().strokeBorder(RCColor.borderDashed, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4])) }
                    .accessibilityElement(children: .combine)
                    Text("Your mistakes will land here after you review a game").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text("Every review adds the moments where a better move was there. Each one comes back on a schedule until you find it every time.")
                        .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                    if let links = page.emptyCtas, links.lastGame != nil || !links.hasLinkedAccount {
                        RCCard(padding: .none) {
                            RCStack {
                                if let game = links.lastGame {
                                    RCRow("Review Your Last Game", subtitle: "vs \(game.opponent) · \(game.reviewed ? "reviewed" : "not reviewed yet")", icon: .tabReview) {
                                        navigator.push(.review(ReviewLink(ref: game.gameRef)))
                                    }
                                }
                                if !links.hasLinkedAccount {
                                    RCRow("Import Games From Chess.com or Lichess", subtitle: "We find mistakes in your last 100 games", icon: .download) {
                                        navigator.push(.settings(.connected))
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(RCSpacing.screenMargin)
                .trainColumn()
            }
            BottomBar { RCButton("Play a Game to Fill Your Bank", icon: .playMoves, size: .large, fills: true) { navigator.push(.play()) } }
        }
    }
}

struct BankCaughtUp: View {
    let page: BankPage
    let browse: @MainActor () -> Void
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    RCFlow(spacing: RCSpacing.s6) { ForEach(BankText.tags(page), id: \.text) { RCTag($0.text, size: .medium) } }
                    RCEmptyState("All caught up", message: BankText.caughtUp(page), icon: .statusGood, art: .caughtUp)
                    RCCard(padding: .none) {
                        RCStack {
                            if let lesson = page.lesson {
                                RCRow("Legend lesson on your top theme", subtitle: "\(lesson.title) · \(lesson.minutes) min", icon: .tabLearn) {
                                    navigator.open(path: lesson.href)
                                }
                            }
                            RCRow("Browse All \(page.counts.all) Positions", icon: .mistakeBank, action: browse)
                        }
                    }
                }
                .padding(RCSpacing.screenMargin)
                .trainColumn()
            }
            BottomBar {
                RCButton("Train \(page.focusTheme.label) While You Wait", icon: .puzzles, size: .large, fills: true) {
                    navigator.push(.trainSession(.puzzles(theme: page.focusTheme.key, source: .bank)))
                }
            }
        }
    }
}

private struct BankSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                RCSkeleton(width: 220, height: 20)
                RCSkeleton(height: RCSize.button)
                ForEach(0..<7, id: \.self) { _ in
                    HStack(spacing: RCSpacing.s12) {
                        RCSkeleton(width: RCBoardTokens.miniDefault, height: RCBoardTokens.miniDefault)
                        VStack(alignment: .leading, spacing: RCSpacing.s8) {
                            RCSkeleton(width: 180, height: 12)
                            RCSkeleton(width: 120, height: 12)
                        }
                    }
                }
            }
            .padding(RCSpacing.screenMargin)
            .trainColumn()
        }
    }
}
