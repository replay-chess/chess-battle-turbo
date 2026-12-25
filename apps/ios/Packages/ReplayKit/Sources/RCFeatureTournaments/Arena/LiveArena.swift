import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The running arena: who leads, the best game, and the next opponent, always at hand at the bottom.
struct LiveArena: View {
    @Bindable var model: ArenaModel

    var body: some View {
        GeometryReader { place in
            if place.size.width >= 760 { wide(place.size) } else { phone }
        }
        .background(RCColor.bg)
        .rcKeepsScreenOn(model.room.entry.state == .searching)
        .accessibilityIdentifier("arena-live")
    }

    private var phone: some View {
        VStack(spacing: RCSpacing.s12) {
            RCSegmented([TournamentView.standings, .board], selection: $model.view) { $0 == .standings ? "Standings" : "Top Board" }
            ConnectionLine(model: model)
            if model.view == .standings { StandingsPanel(model: model) } else { TopBoardPlace(model: model) }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.top, RCSpacing.s12)
        .frame(maxHeight: .infinity, alignment: .top)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            PairingCard(model: model)
                .padding(RCSpacing.cardPaddingCompact)
                .frame(maxWidth: .infinity)
                .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
                .overlay(alignment: .top) { RCRule() }
        }
    }

    private func wide(_ size: CGSize) -> some View {
        HStack(alignment: .top, spacing: RCSpacing.s16) {
            VStack(spacing: RCSpacing.s12) {
                ConnectionLine(model: model)
                StandingsPanel(model: model)
            }
            .frame(maxWidth: .infinity)
            VStack(spacing: RCSpacing.s12) {
                TopBoardPlace(model: model)
                PairingCard(model: model)
                    .padding(RCSpacing.cardPadding)
                    .background(RCColor.surface, ignoresSafeAreaEdges: [])
                    .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            }
            .frame(width: min(max(size.width * 0.42, 340), 520))
        }
        .padding(RCSpacing.s16)
        .frame(maxWidth: 1240)
        .frame(maxWidth: .infinity)
    }
}

/// "Reconnecting to the arena", only while it does.
private struct ConnectionLine: View {
    let model: ArenaModel
    @Environment(\.services) private var services

    var body: some View {
        if !services.session.isSignedIn {
            EmptyView()
        } else if model.isReconnecting {
            HStack(spacing: RCSpacing.s8) {
                RCSpinner()
                Text("Reconnecting to the arena").rcTextStyle(RCType.ui).foregroundStyle(RCColor.warn)
                Spacer(minLength: 0)
                RCButton("Try Again", kind: .text) { services.realtime.reconnect() }
            }
            .accessibilityElement(children: .contain)
        } else if model.standingsFailed {
            HStack(spacing: RCSpacing.s8) {
                Text("Couldn’t refresh the standings").rcTextStyle(RCType.ui).foregroundStyle(RCColor.warn)
                Spacer(minLength: 0)
                RCButton("Try Again", kind: .text) { Task { await model.loadStandings(minVersion: nil) } }
            }
        }
    }
}

// MARK: Standings

private struct StandingsPanel: View {
    let model: ArenaModel
    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var isMineVisible = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Overline(ArenaCopy.standingsHeading(model.card?.players ?? 0, isFinal: false)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: RCSpacing.s8)
                LiveMark(isLive: !model.isReconnecting)
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .frame(minHeight: RCSize.buttonSmall)
            RCRule()
            if let standings = model.room.standings {
                StandingsHead()
                RCRule()
                rows(standings)
                if let mine = pinned(standings) {
                    RCRule(RCColor.borderStrong)
                    StandingRowView(mine, isMe: true, open: { model.openPlayer(mine.player) }).accessibilityIdentifier("standings-mine")
                }
            } else if model.standingsFailed {
                RCErrorState("The Standings Didn’t Load", message: "Check your connection and try again.", style: .card, art: nil) {
                    await model.loadStandings(minVersion: nil)
                }
            } else {
                RCSkeletonGroup { VStack(spacing: 0) { ForEach(0..<6, id: \.self) { _ in RCSkeletonRow() } } }
                    .padding(.horizontal, RCSpacing.cardPaddingCompact)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .padding(.bottom, RCSpacing.s12)
    }

    private func rows(_ standings: ArenaStandings) -> some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(standings.rows, id: \.self.id) { row in
                    let isMe = row.player.ref != nil && row.player.ref == model.myRef
                    VStack(spacing: 0) {
                        StandingRowView(row, isMe: isMe, open: { model.openPlayer(row.player) })
                        RCRule(RCColor.borderSubtle)
                    }
                    .onGeometryChange(for: Bool.self) { place in
                        // The visible part of the list, seen from the row.
                        guard isMe, let list = place.bounds(of: .scrollView) else { return false }
                        return (list.minY...max(list.minY, list.maxY)).contains(place.size.height / 2)
                    } action: { if isMe { isMineVisible = $0 } }
                    .onDisappear { if isMe { isMineVisible = false } }
                }
                if model.hasMore {
                    RCButton("Show More", kind: .text, isLoading: model.isLoadingMore, loadingTitle: "Loading…") {
                        Task { await model.loadMore() }
                    }
                    .padding(RCSpacing.s8)
                }
            }
            .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: standings.version)
        }
        .refreshable { await model.loadStandings(minVersion: nil) }
    }

    /// The person's own row, while the list does not show it.
    private func pinned(_ standings: ArenaStandings) -> StandingRow? {
        guard !isMineVisible, let mine = standings.row(of: model.myRef) ?? model.me?.row else { return nil }
        return mine
    }
}

extension StandingRow {
    /// Stays the same while the row moves up and down.
    var id: String { player.ref ?? "\(player.displayName)-\(rank)" }
}

// MARK: Top board

/// Gives the board the size that fits with its two bars and its button, so that both clocks can be seen without scrolling.
private struct TopBoardPlace: View {
    let model: ArenaModel
    @State private var under: CGFloat = RCSize.button

    var body: some View {
        GeometryReader { place in
            let bars = 2 * (RCSize.playerBar + RCSpacing.s8)
            let side = min(place.size.width, place.size.height - bars - under - 2 * RCSpacing.s12, TopBoardPanel.boardMax)
            ScrollView { TopBoardPanel(model: model, side: max(side, TopBoardPanel.boardMin), under: $under) }
                .scrollBounceBehavior(.basedOnSize)
        }
    }
}

private struct TopBoardPanel: View {
    let model: ArenaModel
    let side: CGFloat
    @Binding var under: CGFloat

    var body: some View {
        if let top = model.room.topBoard {
            VStack(spacing: RCSpacing.s12) {
                VStack(spacing: 0) {
                    bar(top, .black, edge: .bottom)
                    RCBoardPicture(
                        BoardModel(fen: top.fen, lastMove: top.lastMove.flatMap { BoardMove("\($0.from)\($0.to)") }), look: .live,
                        label: "Top board, \(top.white.displayName) against \(top.black.displayName), move \(top.moveNo)"
                    )
                    .frame(width: side, height: side)
                    bar(top, .white, edge: .top)
                }
                .frame(maxWidth: max(side, Self.barMin))
                AdaptiveRow {
                    Overline("Top board · move \(top.moveNo)").frame(maxWidth: .infinity, alignment: .leading)
                    RCButton("Watch This Game", icon: .spectate, kind: .secondary) { model.watch(top.gameRef) }
                        .accessibilityIdentifier("top-board-watch")
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { under = $0 }
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, RCSpacing.s12)
        } else {
            RCEmptyState(
                nil, message: "No games in play right now. The top board shows the game of the highest-ranked player.", icon: .spectate,
                style: .card)
        }
    }

    private func bar(_ top: TournamentSnapshot.TopBoard, _ side: Side, edge: VerticalEdge) -> some View {
        let player = side == .white ? top.white : top.black
        let place = player.rank.map { "\(ArenaCopy.ordinal($0)) · \(player.score) pts" } ?? "\(player.score) pts"
        let clock: RCClockFace? = top.clocks.map { clocks in
            clocks.run == side ? .running(clocks, side, now: model.room.now) : .waiting(clocks[side])
        }
        return RCPlayerBar(
            RCPlayer(
                player.displayName, rating: player.rating.map(String.init), avatar: player.avatarUrl.flatMap(URL.init(string:)),
                seed: player.ref),
            note: RCPlayerNote(player.fire ? "\(place) · 2× next" : place), isToMove: top.clocks?.run == side, clock: clock, boardEdge: edge,
            isCompact: true)
    }

    static let boardMax: CGFloat = 520
    static let boardMin: CGFloat = 200
    /// Room for a name, a place and a clock when the board is smaller.
    private static let barMin: CGFloat = 340
}

// MARK: Pairing

/// Find Match, the search, the opponent, the way back to the game.
struct PairingCard: View {
    let model: ArenaModel
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            AdaptiveRow(alignment: .firstTextBaseline) {
                Overline(title).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                Text(verbatim: detail).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    .layoutPriority(1)
                    .accessibilityIdentifier("pairing-me")
            }
            if let notice = model.notice {
                RCBanner(
                    notice.text, kind: notice.kind == .warn ? .warn : .info, dismiss: notice.isDismissable ? model.dismissNotice : nil)
            }
            content
        }
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: model.pairing)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pairing-\(identifier)")
    }

    private var title: String {
        switch model.pairing {
        case .idle, .searching, .matched, .closed: "Your next pairing"
        case .inGame: "Your game"
        case .watching: "Spectating"
        }
    }

    private var detail: String {
        if case .watching = model.pairing { return model.card.map(ArenaCopy.spectating) ?? "" }
        return ArenaCopy.mine(model.me?.row)
    }

    private var identifier: String {
        switch model.pairing {
        case .idle: "idle"
        case .searching: "searching"
        case .matched: "matched"
        case .inGame: "game"
        case .closed: "closed"
        case .watching: "watching"
        }
    }

    @ViewBuilder private var content: some View {
        switch model.pairing {
        case .idle:
            RCButton("Find Match", icon: .tabPlay, size: .large, fills: true) { model.find() }
                .disabled(!model.canFind)
                .accessibilityIdentifier("find-match")
            soft(!model.isConnected ? "Needs a connection." : ArenaCopy.streak(model.me?.row))
        case .searching:
            HStack(spacing: RCSpacing.s12) {
                RCSpinner(size: RCSize.iconTab)
                Text(verbatim: model.isReconnecting ? ArenaCopy.resuming : ArenaCopy.searching(model.rating, model.searched))
                    .rcTextStyle(RCType.button).monospacedDigit().foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            if model.isSearchSlow { soft(ArenaCopy.searchingSlow) }
            RCButton("Cancel", kind: .secondary, size: .large, fills: true) { model.cancelSearch() }
                .accessibilityIdentifier("cancel-search")
        case .matched:
            opponent(
                "vs \(name)",
                "You play \(model.room.entry.side == .black ? "Black" : "White") · study starts in \(ClockText.countdown(model.opensIn))")
            RCButton("Go to Game", trailingIcon: .forward, size: .large, fills: true) { model.room.openGame() }
                .accessibilityIdentifier("go-to-game")
        case .inGame:
            opponent(
                model.room.entry.opponent == nil ? "You have a game in progress" : "You’re playing \(name)", "Your clock keeps running.")
            RCButton("Return to Game", trailingIcon: .forward, size: .large, fills: true) { model.room.openGame() }
                .accessibilityIdentifier("return-to-game")
        case .closed: soft(ArenaCopy.closed)
        case .watching(let canJoin):
            if canJoin {
                let until = model.card?.lateEntryEnds.map { " until \(ArenaCopy.time($0))" } ?? ""
                soft("You’re watching. Late entries are open\(until).")
                RCButton(
                    model.joining.gate?.title ?? "Join the Arena", size: .large, fills: true, isLoading: model.joining.isJoining,
                    loadingTitle: "Joining…"
                ) { Task { await model.join() } }
                .accessibilityIdentifier("arena-join")
            } else {
                soft(model.isClosed ? ArenaCopy.closed : "You’re watching. Registration is closed.")
            }
        }
    }

    private var name: String { model.room.entry.opponent?.displayName ?? "your opponent" }

    private func soft(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).fixedSize(horizontal: false, vertical: true)
    }

    private func opponent(_ title: String, _ note: String) -> some View {
        HStack(spacing: RCSpacing.s12) {
            if let person = model.room.entry.opponent { PersonAvatar(person: person, size: RCSize.touchTarget) }
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                    Text(verbatim: title).rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                    if let rating = model.room.entry.opponent?.rating {
                        Text(verbatim: "\(rating)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    }
                }
                Text(verbatim: note).rcTextStyle(RCType.ui).monospacedDigit().foregroundStyle(RCColor.textSoft)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
