import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Everything between the opponent and the button: the four kinds of games and their options.
struct HubChoicesView: View {
    let model: PlayHubModel
    /// The card with the starting position; a large board shows it otherwise.
    let showsCard: Bool
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let selection = model.selection
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if let game = model.liveGame {
                HubNote(HubCopy.liveGame(game.opponent), action: ("Return to Game", model.openLiveGame))
                    .accessibilityIdentifier("hub-live-game")
            } else if model.deviceGame != nil, selection.tab == .bot {
                HubNote(HubCopy.deviceGameOpen, action: (HubCopy.continueGame, model.openDeviceGame))
            }
            LabelledChoice("New Game") {
                ChoiceBar(PlayTab.allCases, selection: binding(selection.tab) { model.choose(tab: $0) }, title: HubCopy.tab)
            }
            failure
            if let gate = model.gate {
                MemberCard(reason: gate, purpose: HubCopy.membership(selection.tab), action: model.openPaywall)
            } else {
                options(selection)
                timeControl
                LabelledChoice("Colour") {
                    ChoiceBar(ColorChoice.allCases, selection: binding(selection.color) { model.choose(color: $0) }) { $0.title }
                }
                if selection.tab == .friend, let opponent = selection.opponent { Hint(HubCopy.opponentHint(opponent)) }
                if showsCard { StartCard(model: model) }
            }
        }
        .disabled(model.isCreating)
    }

    private func binding<Value>(_ value: Value, _ set: @escaping @MainActor (Value) -> Void) -> Binding<Value> {
        Binding(get: { value }, set: { set($0) })
    }

    @ViewBuilder private var failure: some View {
        switch model.failure {
        case .error(let text): RCBanner(text, kind: .bad, action: ("Retry", { model.play() })).accessibilityIdentifier("hub-error")
        case .gone: RCBanner(HubCopy.gone, kind: .bad)
        case .dailyCap where model.selection.tab == .friend: RCBanner(HubCopy.dailyCap, kind: .warn)
        case .dailyCap, .wait, nil: EmptyView()
        }
    }

    @ViewBuilder private func options(_ selection: HubSelection) -> some View {
        switch selection.tab {
        case .legend: LegendPicker(model: model, selected: selection.position?.slug)
        case .bot:
            if let opening = model.opening { OpeningChip(name: opening.name) { model.forgetOpening() } }
            BotSlider(strength: selection.strength, rating: model.blitzRating) { model.choose(strength: $0) }
        case .friend: friend(selection)
        case .online: online(selection)
        }
    }

    private var timeControl: some View {
        let tc = model.timeControl
        return LabelledChoice("Time Control · \(tc.pool.name)") {
            // Three columns of "15+10" do not fit in very large text.
            RCChipGroup(TimeControl.allCases, selection: binding(tc) { model.choose(tc: $0) }, columns: textSize.isAccessibilitySize ? 2 : 3) {
                $0.rawValue
            }
            .disabled(model.isTimeControlLocked)
            if model.isTimeControlLocked { Hint("This position is played at its own clock.") }
        }
    }

    // MARK: Friend

    @ViewBuilder private func friend(_ selection: HubSelection) -> some View {
        LabelledChoice("Start From") {
            ChoiceBar(
                model.hub?.positions.isEmpty == false ? FriendStart.allCases : [.start],
                selection: binding(selection.friendStart) { model.choose(friendStart: $0) }
            ) { $0 == .start ? "Start Position" : "A Legend Position" }
            if selection.friendStart == .legend, let position = selection.position {
                LegendChoice(name: position.name, note: position.sub) { model.choose(tab: .legend) }
            }
        }
        RCSwitchRow(
            "Rated", note: model.canBeRated ? nil : HubCopy.friendCasual,
            isOn: binding(selection.friendRated && model.canBeRated) { model.choose(rated: $0) }
        )
        .disabled(!model.canBeRated)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        Hint(HubCopy.friendHint)
    }

    // MARK: Online

    @ViewBuilder private func online(_ selection: HubSelection) -> some View {
        if model.hub?.pod == nil {
            Hint(HubCopy.onlineStartOnly)
        } else {
            LabelledChoice("Position") {
                ChoiceBar(OnlinePosition.allCases, selection: binding(selection.onlinePosition) { model.choose(onlinePosition: $0) }) {
                    $0 == .legend ? "Legend Position" : "Standard Start"
                }
            }
            if selection.onlinePosition == .legend { Hint(HubCopy.onlineLegendHint) }
        }
    }
}

/// A sentence that explains the choice above it.
private struct Hint: View {
    private let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// "You have a game in progress vs martin_k." with a real button: this is what the person most likely came for.
private struct HubNote: View {
    let text: String
    let action: (title: String, run: @MainActor () -> Void)

    init(_ text: String, action: (title: String, run: @MainActor () -> Void)) {
        self.text = text
        self.action = action
    }

    var body: some View {
        RCCard(padding: .compact) {
            RCActionLine(spacing: RCSpacing.s12) {
                Text(verbatim: text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
            } actions: {
                RCButton(action.title, action: action.run)
            }
        }
    }
}

// MARK: - Legend

private struct LegendPicker: View {
    let model: PlayHubModel
    let selected: String?
    @State private var shared: PositionToShare?
    /// The membership ended meanwhile: the paywall opens when the sheet has left the screen.
    @State private var missing: PaywallReason?
    @Environment(\.navigator) private var navigator

    var body: some View {
        if model.hub?.positions.isEmpty != false {
            RCEmptyState(
                HubCopy.noPositionsTitle, message: HubCopy.noPositions, icon: .tabLearn, style: .card,
                primary: .init("Browse Legends") { model.openLegends() }
            )
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        } else {
            LabelledChoice("Legendary Positions") {
                RCSearchField(HubCopy.searchPrompt, text: Bindable(model).query)
                list(model.found)
                if let position = model.selection.position {
                    RCButton("Share Position", icon: .share, kind: .text) { shared = PositionToShare(position) }
                        .accessibilityHint(position.name)
                        .accessibilityIdentifier("hub-share-position")
                }
            }
            .rcSheet(item: $shared, title: "Share This Position", onClosed: openPaywall) { position in
                SharePositionSheet(position: position) {
                    missing = $0
                    shared = nil
                }
            }
        }
    }

    private func openPaywall() {
        guard let reason = missing else { return }
        missing = nil
        navigator.showPaywall(reason)
    }

    @ViewBuilder private func list(_ found: [PlayHub.Position]) -> some View {
        Group {
            if found.isEmpty {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    Text(verbatim: HubCopy.searchEmpty(model.query)).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    Hint(HubCopy.searchHint)
                    RCButton(HubCopy.clearSearch, kind: .text) { model.query = "" }
                }
                .padding(RCSpacing.cardPaddingCompact)
            } else {
                RCStack {
                    ForEach(found) { position in
                        LegendRow(position: position, isSelected: position.slug == selected) { model.choose(position: position.slug) }
                            .contextMenu { Button("Share Position") { shared = PositionToShare(position) } }
                            .accessibilityAction(named: "Share Position") { shared = PositionToShare(position) }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }
}

extension PositionToShare {
    init(_ p: PlayHub.Position) {
        self.init(source: .position(slug: p.slug), fen: p.fen, side: p.heroSide, title: p.name, note: "\(p.sub) · \(p.sideToMove.toMove)")
    }
}

private struct LegendRow: View {
    let position: PlayHub.Position
    let isSelected: Bool
    let action: @MainActor () -> Void
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Button {
            guard !isSelected else { return }
            haptic(.valueStep)
            action()
        } label: {
            HStack(spacing: RCSpacing.sheetGap) {
                RCMiniBoard(fen: position.fen, orientation: position.heroSide, size: RCSize.touchTarget)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: position.name).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    Text(verbatim: position.sub).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    if textSize.isAccessibilitySize { theme }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !textSize.isAccessibilitySize { theme }
            }
            .padding(.horizontal, RCSpacing.sheetGap)
            .padding(.vertical, RCSpacing.s6)
            .contentShape(.rect)
        }
        .buttonStyle(LegendRowStyle(isSelected: isSelected))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(position.name)
        .accessibilityValue([position.sub, position.theme].compactMap(\.self).joined(separator: ", "))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("hub-legend-\(position.slug)")
    }

    @ViewBuilder private var theme: some View {
        if let theme = position.theme { RCTag(theme) }
    }
}

private struct LegendRowStyle: ButtonStyle {
    let isSelected: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(isSelected || configuration.isPressed ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
            .overlay(alignment: .leading) { if isSelected { RCColor.accent.frame(width: RCStroke.rule) } }
    }
}

/// The legend position of a friend game, chosen in the Legend tab.
private struct LegendChoice: View {
    let name: String
    let note: String
    let change: @MainActor () -> Void

    var body: some View {
        HStack(spacing: RCSpacing.s8) {
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: name).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            RCButton("Change", kind: .text, action: change)
        }
        .padding(.leading, RCSpacing.s12)
        .padding(.trailing, RCSpacing.s8)
        .padding(.vertical, RCSpacing.s4)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }
}

// MARK: - Bot

private struct BotSlider: View {
    let strength: BotStrength
    let rating: Int?
    let choose: @MainActor (BotStrength) -> Void

    private var steps: [BotStrength] { BotStrength.allCases }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Overline("Strength")
                Spacer(minLength: RCSpacing.s8)
                Text(verbatim: "\(strength.rawValue)").rcTextStyle(RCType.move).bold().foregroundStyle(RCColor.text)
            }
            .accessibilityHidden(true)
            RCSlider(
                "Strength",
                value: Binding(
                    get: { Double(steps.firstIndex(of: strength) ?? 0) },
                    set: { choose(steps[min(max(Int($0.rounded()), 0), steps.count - 1)]) }),
                in: 0...Double(steps.count - 1), ticks: steps.map { $0 == .s2000 ? "2000+" : "\($0.rawValue)" }
            ) {
                let step = steps[min(max(Int($0.rounded()), 0), steps.count - 1)]
                return "\(step.rawValue), \(HubCopy.strengthCaption(step, rating: rating))"
            }
            .accessibilityIdentifier("hub-strength")
            Hint(HubCopy.strengthCaption(strength, rating: rating)).padding(.top, RCSpacing.s6).accessibilityHidden(true)
        }
    }
}

/// "Play This Opening": the bot game starts after its moves.
private struct OpeningChip: View {
    let name: String
    let remove: @MainActor () -> Void

    var body: some View {
        LabelledChoice("Opening") { RCChip(name, isOn: true, isRemovable: true, action: remove) }
    }
}

// MARK: - The position

/// A phone has no large board here: this card shows what the game starts from.
private struct StartCard: View {
    let model: PlayHubModel
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let preview = model.preview
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        layout {
            RCMiniBoard(fen: preview.fen, orientation: model.selection.color.previewSide, size: Self.board)
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Overline("Starting Position")
                Text(verbatim: preview.name).rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                Text(verbatim: preview.note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                Text(verbatim: "\(model.timeControl.poolLabel) · \(model.selection.color.sentence)").rcTextStyle(RCType.rating)
                    .foregroundStyle(RCColor.text)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(RCSpacing.s8)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("hub-start-card")
    }

    private static let board: CGFloat = 96
}
