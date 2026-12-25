import RCBoard
import RCData
import RCDesign
import SwiftUI

/// Before the start: how long, where, who.
struct Lobby: View {
    let model: ArenaModel

    var body: some View {
        GeometryReader { place in
            let isWide = place.size.width >= 760
            ScrollView {
                if isWide {
                    HStack(alignment: .top, spacing: RCSpacing.s16) {
                        VStack(spacing: RCSpacing.s12) {
                            StartCard(model: model)
                            ArenaFactsCard(model: model)
                        }
                        .frame(maxWidth: .infinity)
                        PlayersCard(model: model).frame(maxWidth: .infinity)
                    }
                    .padding(RCSpacing.s16)
                    .frame(maxWidth: 1080)
                    .frame(maxWidth: .infinity)
                } else {
                    VStack(spacing: RCSpacing.s12) {
                        StartCard(model: model)
                        ArenaFactsCard(model: model)
                        PlayersCard(model: model)
                    }
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s12)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await model.load() }
        }
        .background(RCColor.bg)
        .safeAreaInset(edge: .bottom, spacing: 0) { LobbyBar(model: model) }
        .rcToastInset(RCSize.buttonLarge + RCSpacing.s16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("lobby")
    }
}

/// The large clock.
private struct StartCard: View {
    let model: ArenaModel
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Overline(model.untilStart > 0 ? "Starts in" : "Starting now")
                    Text(verbatim: ArenaCopy.countdown(model.untilStart)).rcTextStyle(RCType.statNumber)
                        .foregroundStyle(RCColor.text)
                        .minimumScaleFactor(0.6)
                        .lineLimit(1)
                    if let card = model.card {
                        Text(verbatim: ArenaCopy.start(card.startsAt, now: model.now)).rcTextStyle(RCType.ui).foregroundStyle(
                            RCColor.textSoft)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(model.untilStart > 0 ? "Starts in" : "Starting now")
                .accessibilityValue(model.untilStart > 0 ? ArenaCopy.spoken(model.untilStart) : "")
                RCProgressBar(model.lobbyShare, label: "Time until the start")
                if textSize.isAccessibilitySize, let me = model.me, me.participant {
                    Text(verbatim: ArenaCopy.seed(me.seed, of: me.of)).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                }
                if let delayed = model.room.delayedTo {
                    RCBanner("Not enough players yet. We moved the start to \(ArenaCopy.time(Date(serverTime: delayed))).", kind: .warn)
                } else if model.me?.isHost == true {
                    RCBanner("You are hosting. Start now to begin early, or let the clock run.", kind: .info)
                }
            }
        }
    }
}

private struct ArenaFactsCard: View {
    let model: ArenaModel
    @Environment(\.shareArena) private var share

    var body: some View {
        if let card = model.card, let first = model.room.snapshot?.tournament.positions.first ?? model.card?.source {
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    AdaptiveRow(alignment: .top, spacing: RCSpacing.s12) {
                        RCMiniBoard(fen: first.fen, orientation: .white, size: 96, label: ArenaCopy.boardLabel(first))
                        VStack(alignment: .leading, spacing: RCSpacing.s4) {
                            Overline(card.positionsCount > 1 ? "First of \(card.positionsCount) positions" : "The position")
                            Text(verbatim: first.label).rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                            Text(verbatim: [first.note, ArenaCopy.studyLine].compactMap(\.self).joined(separator: " "))
                                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    RCRule()
                    FactLine(facts: [
                        .init(name: "Format", value: ArenaCopy.format(card.durationMinutes)), .init(name: "Clock", value: card.clock.label),
                        .init(name: "Scoring", value: ArenaCopy.scoring(card.scoring)),
                    ])
                    if model.inviteURL != nil {
                        RCButton("Invite Players", icon: .share, kind: .secondary, fills: true) { share() }
                            .accessibilityIdentifier("lobby-share")
                    }
                }
            }
        }
    }
}

private struct PlayersCard: View {
    @Bindable var model: ArenaModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Overline(ArenaCopy.playersHeading(model.card?.players ?? 0, cap: model.card?.cap)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(RCSpacing.cardPaddingCompact)
            if (model.card?.players ?? 0) >= Self.searchFrom {
                RCSearchField("Find a player", text: $model.search)
                    .padding(.horizontal, RCSpacing.cardPaddingCompact)
                    .padding(.bottom, RCSpacing.s12)
                    .task(id: model.search) { await model.searchPlayers() }
            }
            RCRule()
            list
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    private static let searchFrom = 16

    @ViewBuilder private var list: some View {
        if model.room.participants == nil {
            if model.playersFailed {
                RCErrorState("The Players Didn’t Load", message: "Check your connection and try again.", style: .card, art: nil) {
                    await model.loadPlayers()
                }
            } else {
                RCSkeletonGroup { VStack(spacing: 0) { ForEach(0..<5, id: \.self) { _ in RCSkeletonRow() } } }
                    .padding(.horizontal, RCSpacing.cardPaddingCompact)
            }
        } else if model.players.isEmpty {
            Text(verbatim: model.found == nil ? "Nobody has joined yet. Invite a friend to be the first." : "No player with this name.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                .padding(RCSpacing.cardPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            LazyVStack(spacing: 0) {
                ForEach(model.players, id: \.rowId) { player in
                    PlayerRow(model: model, player: player)
                    RCRule(RCColor.borderSubtle)
                }
                if model.hasMore {
                    RCButton("Show More", kind: .text, isLoading: model.isLoadingMore, loadingTitle: "Loading…") {
                        Task { await model.loadMore() }
                    }
                    .padding(RCSpacing.s8)
                }
            }
        }
    }
}

private struct PlayerRow: View {
    let model: ArenaModel
    let player: TournamentParticipant

    var body: some View {
        let isMe = player.player.ref != nil && player.player.ref == model.myRef
        Button {
            model.openPlayer(player.player)
        } label: {
            HStack(spacing: RCSpacing.s12) {
                PersonAvatar(person: player.player)
                AdaptiveRow(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                    Text(verbatim: isMe ? "\(player.player.displayName) (you)" : player.player.displayName)
                        .rcTextStyle(isMe ? RCType.button : RCType.buttonSecondary).foregroundStyle(RCColor.text)
                        .lineLimit(1)
                    if let rating = player.player.rating {
                        Text(verbatim: "\(rating)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    }
                }
                Spacer(minLength: RCSpacing.s8)
                if model.justJoined(player.player) {
                    Text("Just joined").rcTextStyle(RCType.tag).foregroundStyle(RCColor.good)
                } else if player.tags.contains(.host) {
                    Text("Host").rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
                }
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .frame(minHeight: RCSize.rowSettings)
            .background(isMe ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
            .contentShape(.rect)
        }
        .buttonStyle(.rcCard)
        .disabled(player.player.username == nil)
        .accessibilityElement(children: .combine)
        .accessibilityHint(player.player.username == nil ? "" : "Opens the profile")
    }
}

/// Join, or your place and the way out; for the host the start.
private struct LobbyBar: View {
    let model: ArenaModel
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.leaveArena) private var leave

    var body: some View {
        ActionBar {
            if let me = model.me, me.participant || me.isHost {
                if me.isHost {
                    RCButton("Start Now", icon: .tabPlay, size: .large, fills: true, isLoading: model.isStarting, loadingTitle: "Starting…")
                    {
                        model.start()
                    }
                    .accessibilityIdentifier("lobby-start")
                }
                if me.participant {
                    HStack(spacing: RCSpacing.s8) {
                        // With very large text the card at the top says it.
                        if !textSize.isAccessibilitySize {
                            Text(verbatim: ArenaCopy.seed(me.seed, of: me.of)).rcTextStyle(RCType.buttonSecondary).foregroundStyle(
                                RCColor.textSoft
                            )
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("lobby-seed")
                        }
                        if me.canLeave {
                            RCButton(
                                "Leave", kind: .dangerOutline, fills: textSize.isAccessibilitySize, isLoading: model.isLeaving,
                                loadingTitle: "Leaving…"
                            ) { leave() }
                            .accessibilityIdentifier("lobby-leave")
                        }
                    }
                } else {
                    joinButton
                }
            } else {
                joinButton
            }
        }
    }

    @ViewBuilder private var joinButton: some View {
        if model.card?.joinState(at: model.now) == .full {
            Text(verbatim: "Tournament full. \(ArenaCopy.full(model.card?.cap))").rcTextStyle(RCType.buttonSecondary)
                .foregroundStyle(RCColor.textSoft)
                .frame(maxWidth: .infinity, minHeight: RCSize.button)
        } else {
            RCButton(
                model.joining.gate?.title ?? "Join Tournament", size: .large, fills: true, isLoading: model.joining.isJoining,
                loadingTitle: "Joining…"
            ) { Task { await model.join() } }
            .accessibilityIdentifier("lobby-join")
            if case .notMember(let reason) = model.joining.gate {
                Text(verbatim: MemberText.toJoin(reason)).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

extension TournamentParticipant {
    /// Seeds move while people join, so a row belongs to the person. A deleted account has no reference.
    fileprivate var rowId: String { player.ref ?? "seed-\(seed)" }
}
