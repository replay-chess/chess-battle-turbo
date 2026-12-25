import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The first screen of the Play tab: what to play, against whom, how long (docs/native/analysis/10 §2).
struct PlayHubScreen: View {
    let link: PlayHubLink
    /// On an upright tablet the preview and the choices are one column.
    static let tallColumn: CGFloat = 760

    var body: some View {
        ScreenModel { PlayHubModel(link, services: $0, navigator: $1) } content: { PlayHubView(model: $0) }
    }
}

struct PlayHubView: View {
    let model: PlayHubModel
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.tabReselectCount) private var reselect
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { screen in
            let layout = Layout(screen.size)
            switch model.phase {
            case .loading: HubSkeleton()
            case .failed(let error):
                ScrollView {
                    RCErrorState(
                        error.isConnectivity ? "You’re Offline" : "The Play Hub Didn’t Load",
                        message: error.isConnectivity ? "Connect to the internet to start a game." : "Something went wrong on our side. Try again.",
                        art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() }
                }
            case .ready:
                if layout == .wide { wide(screen.size) } else { stack(layout) }
            }
        }
        // Again when the person comes back, and when the membership changes.
        .task(id: Visit(isActive: isActive, isMember: services.session.isMember, isKnown: services.session.me != nil)) {
            if isActive { await model.load() }
        }
        .task { await model.watchLiveGame() }
        .task(id: isActive) { if isActive { await model.lookForTournaments() } }
        .task(id: isActive && model.liveGame != nil) { if isActive { await model.recheckLiveGame() } }
    }

    private struct Visit: Equatable { var isActive, isMember, isKnown: Bool }

    enum Layout {
        case phone
        /// An upright tablet: a preview above the choices.
        case tall
        /// The board beside the choices.
        case wide

        init(_ size: CGSize) {
            self = size.width >= 700 && size.width > size.height ? .wide : size.width >= 600 && size.height >= 700 ? .tall : .phone
        }
    }

    // MARK: Phone and upright tablet

    private func stack(_ layout: Layout) -> some View {
        VStack(spacing: 0) {
            if model.hasTournaments { HubSections(open: model.openTournaments) }
            if layout == .tall {
                HubPreviewCard(model: model)
            } else if !textSize.isAccessibilitySize {
                HubOpponentStrip(opponent: model.opponent, art: model.selection.tab.art, clock: model.timeControl.rawValue)
            }
            choices(
                showsOpponent: layout == .phone && textSize.isAccessibilitySize, showsCard: layout == .phone,
                column: layout == .tall ? PlayHubScreen.tallColumn : Self.choicesMax)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if model.gate == nil { HubButtonBar(model: model, showsNote: layout == .tall) } }
        .rcToastInset(model.gate == nil ? RCSize.buttonLarge + RCSpacing.s16 : 0)
    }

    private func choices(showsOpponent: Bool, showsCard: Bool, column: CGFloat) -> some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: RCSpacing.s12) {
                    if showsOpponent { HubOpponentStrip(opponent: model.opponent, art: model.selection.tab.art, clock: model.timeControl.rawValue) }
                    HubChoicesView(model: model, showsCard: showsCard)
                        .padding(.horizontal, RCSpacing.screenMargin)
                }
                .padding(.vertical, RCSpacing.s12)
                .frame(maxWidth: column)
                .frame(maxWidth: .infinity)
                .id(Self.top)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: reselect) {
                withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { reader.scrollTo(Self.top, anchor: .top) }
            }
        }
    }

    private static let top = "top"
    private static let choicesMax: CGFloat = 640

    // MARK: The board beside the choices

    private func wide(_ size: CGSize) -> some View {
        let panel = min(max(size.width * 0.36, 320), 400)
        return HStack(alignment: .top, spacing: RCSpacing.s24) {
            HubBoardColumn(model: model)
            VStack(spacing: 0) {
                if model.hasTournaments { HubSections(open: model.openTournaments) }
                choices(showsOpponent: false, showsCard: false, column: Self.choicesMax)
                if model.gate == nil { HubButtonBar(model: model, showsNote: true, ground: RCColor.surface) }
            }
            .frame(width: panel)
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .padding(RCSpacing.s16)
    }
}

/// "Play · Tournaments" under the brand bar. Tournaments is a screen of its own above this one.
private struct HubSections: View {
    private enum Section: Hashable { case play, tournaments }
    let open: @MainActor () -> Void

    var body: some View {
        RCTabs([Section.play, .tournaments], selection: Binding(get: { .play }, set: { if $0 == .tournaments { open() } })) {
            $0 == .play ? "Play" : "Tournaments"
        }
    }
}

/// "vs Club bot 5+3" and what to expect of them.
private struct HubOpponentStrip: View {
    let opponent: HubCopy.Opponent
    let art: RCArt
    let clock: String
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        // Below each other when the name needs the whole line.
        let title = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s6))
        HStack(alignment: textSize.isAccessibilitySize ? .top : .center, spacing: RCSpacing.sheetGap) {
            art.image.resizable().scaledToFit().frame(width: Self.picture, height: Self.picture).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                title {
                    Text(verbatim: "vs \(opponent.name)").rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                    Text(verbatim: clock).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                }
                Text(verbatim: opponent.note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s4)
        .overlay(alignment: .bottom) { RCRule() }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("hub-opponent")
    }

    private static let picture: CGFloat = 52
}

extension PlayTab {
    fileprivate var art: RCArt {
        switch self {
        case .legend: .entryLegend
        case .bot: .entryBot
        case .friend: .entryFriend
        case .online: .entryOnline
        }
    }
}

/// An upright tablet: the board, the position and three facts, always of one height.
private struct HubPreviewCard: View {
    let model: PlayHubModel

    var body: some View {
        let preview = model.preview
        let opponent = model.opponent
        HStack(spacing: RCSpacing.s24) {
            HubBoard(model: model).frame(width: Self.board, height: Self.board)
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                Overline("Preview · \(model.timeControl.rawValue)")
                Text(verbatim: preview.name).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                Text(verbatim: preview.note).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                VStack(spacing: 0) {
                    fact("Opponent", "vs \(opponent.name)", opponent.note)
                    fact("Time Control", model.timeControl.poolLabel)
                    fact("Colour", model.selection.color.sentence)
                }
                .padding(.top, RCSpacing.s8)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s16)
        .frame(maxWidth: PlayHubScreen.tallColumn)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) { RCRule() }
    }

    private func fact(_ name: String, _ value: String, _ note: String? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
            Text(verbatim: name).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 0) {
                Text(verbatim: value).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            }
            .multilineTextAlignment(.trailing)
        }
        .padding(.vertical, RCSpacing.s8)
        .overlay(alignment: .top) { RCRule() }
        .accessibilityElement(children: .combine)
    }

    private static let board: CGFloat = 300
}

private struct HubBoard: View {
    let model: PlayHubModel
    var body: some View {
        let preview = model.preview
        RCBoardPicture(BoardModel(fen: preview.fen, orientation: model.selection.color.previewSide), look: .live, label: preview.label)
    }
}

/// The board with both players, beside the choices on a tablet on its side.
private struct HubBoardColumn: View {
    let model: PlayHubModel

    var body: some View {
        GeometryReader { place in
            let side = min(place.size.width, place.size.height - 2 * RCSize.playerBar, RCSize.maxBoardPlay)
            let opponent = model.opponent
            VStack(spacing: 0) {
                RCPlayerBar(
                    RCPlayer(opponent.name, look: .ink, initials: "?"), note: RCPlayerNote(opponent.note), clock: model.timeControl.startFace,
                    clockLabel: "Time control", boardEdge: .bottom)
                HubBoard(model: model).frame(width: side, height: side)
                if let me = model.me {
                    RCPlayerBar(
                        me, note: RCPlayerNote(model.selection.color.sentence), clock: model.timeControl.startFace,
                        clockLabel: "Time control", boardEdge: .top)
                }
            }
            .frame(width: max(side, 0))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The main button, and under it why it does not work or what to know.
private struct HubButtonBar: View {
    let model: PlayHubModel
    let showsNote: Bool
    var ground = RCColor.bg

    var body: some View {
        ActionBar(ground: ground) {
            RCButton(
                HubCopy.button(model.selection.tab), icon: .tabPlay, size: .large, fills: true, isLoading: model.isCreating,
                loadingTitle: model.selection.tab == .friend ? HubCopy.creatingLink : HubCopy.creating
            ) { model.play() }
            .disabled(!model.canPlay)
            .accessibilityIdentifier("hub-play")
            if case .wait(let end) = model.failure {
                WaitLine(end: end) { HubCopy.rateLimited($0) }
            } else if let note = model.blockedNote ?? model.notice ?? (showsNote ? model.note : nil) {
                Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("hub-note")
            }
        }
    }
}

/// A sentence with the seconds that are left, on the server's clock.
struct WaitLine: View {
    let end: Date
    let text: (Int) -> String
    @Environment(\.services) private var services

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            Text(verbatim: text(max(0, Int(end.timeIntervalSince(services.clock.now).rounded(.up)))))
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.warn)
                .multilineTextAlignment(.center)
        }
    }
}

private struct HubSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                HStack(spacing: RCSpacing.sheetGap) {
                    RCSkeleton(width: RCSize.avatarM, height: RCSize.avatarM, isCircle: true)
                    VStack(alignment: .leading, spacing: RCSpacing.s6) {
                        RCSkeleton(width: 140, height: RCSpacing.s12)
                        RCSkeleton(width: 96, height: RCSpacing.s8)
                    }
                }
                RCSkeleton(height: RCSize.touchTarget)
                RCSkeleton(width: 96, height: RCSpacing.s12)
                RCSkeleton(height: 3 * RCSize.chip + 2 * RCSpacing.s6)
                RCSkeleton(width: 72, height: RCSpacing.s12)
                RCSkeleton(height: RCSize.touchTarget)
                RCSkeleton(height: 112)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSize.subNav + RCSpacing.s8)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
    }
}
