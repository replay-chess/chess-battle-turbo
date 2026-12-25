import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Where a person is in an opening line (docs/native/analysis/09 §5.10).
struct OpeningStepper: Hashable {
    static let pause = Duration.milliseconds(900)

    private(set) var opening: OpeningPage
    private(set) var ply = 0
    private(set) var isPlaying = false

    init(_ opening: OpeningPage) { self.opening = opening }

    /// Moves that have all their parts.
    var count: Int { min(opening.plies.san.count, opening.plies.fens.count) }
    var canGoBack: Bool { ply > 0 }
    var canGoForward: Bool { ply < count }
    var label: String { "Move \(ply) of \(count)" }

    /// The family at the start, then what the last move is for.
    var idea: String {
        guard ply > 0 else { return (EcoFamily(opening.family) ?? EcoFamily(eco: opening.eco))?.intro ?? "" }
        return opening.ideas.indices.contains(ply - 1) ? opening.ideas[ply - 1]?.trimmed ?? "" : ""
    }

    var san: String? { ply > 0 ? opening.plies.san[ply - 1] : nil }

    func board(orientation: Side) -> BoardModel {
        let fen = ply == 0 ? FEN.initial : opening.plies.fens[ply - 1]
        let uci = ply > 0 && opening.plies.uci.indices.contains(ply - 1) ? opening.plies.uci[ply - 1] : nil
        let chess = try? Chess(fen: fen)
        return BoardModel(
            fen: fen, orientation: orientation, lastMove: uci.flatMap(BoardMove.init(uci:)),
            check: chess.flatMap { $0.isCheck ? $0.king($0.turn) : nil }, transition: .review)
    }

    /// Steps by hand; that stops the line.
    mutating func go(to ply: Int) {
        self.ply = min(max(ply, 0), count)
        isPlaying = false
    }

    /// Plays from here, from the start when the line is over.
    mutating func togglePlay() {
        if isPlaying { return isPlaying = false }
        guard count > 0 else { return }
        if ply >= count { ply = 0 }
        isPlaying = true
    }

    /// The next move of a running line.
    mutating func tick() {
        guard isPlaying else { return }
        ply = min(ply + 1, count)
        if ply >= count { isPlaying = false }
    }

    mutating func pause() { isPlaying = false }

    /// A newer text of the same line leaves the person where they are.
    mutating func update(_ opening: OpeningPage) {
        if opening.plies == self.opening.plies { self.opening = opening } else { self = OpeningStepper(opening) }
    }
}

/// LN9: one opening.
struct OpeningScreen: View {
    let slug: String
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var page = Loader<OpeningPage>()
    @State private var stepper: OpeningStepper?
    @State private var orientation = Side.white
    @State private var size = CGSize.zero

    private var isWide: Bool { size.width >= 700 && !textSize.isAccessibilitySize }

    var body: some View {
        LearnPage(refresh: { await load(reload: true) }) {
            if page.isOffline, page.value != nil { OfflineNote { await load(reload: true) } }
            content
        } bottom: {
            if let stepper, !isWide { transport(stepper) }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .topBarTrailing {
            if stepper != nil {
                RCIconButton(.flipBoard, label: "Flip Board", kind: .ghost) { orientation = orientation.opposite }
                    .keyboardShortcut("f", modifiers: [])
            }
        }
        .catalogTask(slug, services.session.me?.catalogVersion) { await load() }
        .onChange(of: page.value, initial: true) {
            guard let opening = page.value else { return }
            if stepper == nil { stepper = OpeningStepper(opening) } else { stepper?.update(opening) }
        }
        .task(id: stepper?.isPlaying) { await run() }
        .onChange(of: isActive && phase == .active) { if !(isActive && phase == .active) { stepper?.pause() } }
        .onChange(of: isActive, initial: true) { if isActive { DrillOrigin.opening = nil } }
        .onAppear { services.analytics.capture("opening_viewed", ["opening": .string(slug)]) }
    }

    @ViewBuilder private var content: some View {
        if let stepper {
            if isWide {
                let board = min(RCSize.maxBoardReview, size.width * 0.52, max(RCSize.minBoard, size.height - 180))
                HStack(alignment: .top, spacing: RCSpacing.s32) {
                    VStack(spacing: 0) {
                        stage(stepper)
                        transport(stepper, showsGround: false).padding(.horizontal, -RCSpacing.screenMargin)
                    }
                    .frame(width: board)
                    words(stepper).padding(.top, RCSpacing.s32)
                }
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: 1120)
                .frame(maxWidth: .infinity)
            } else {
                stage(stepper)
                words(stepper).padding(.vertical, RCSpacing.screenMargin)
            }
        } else if let error = page.error {
            if error.code == .notFound {
                RCEmptyState(
                    "We Couldn’t Find That Opening", message: "It may have moved. Search the catalogue by name, ECO code or moves.",
                    art: .error404, primary: .init("Browse Openings") { navigator.replace(.openings) })
            } else {
                LoadFailure(title: "The Opening Didn’t Load", message: "Something went wrong on our side. Try again in a moment.")
                    .view(error) { await load(reload: true) }
            }
        } else {
            RCSkeletonGroup {
                RCSkeleton(height: isWide ? 420 : size.width).padding(.top, RCSpacing.s32)
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCSkeleton(width: 240, height: 30)
                    RCSkeleton(width: 200, height: 12)
                    RCSkeleton(height: RCSize.touchTarget)
                    RCSkeleton(height: 60)
                }
                .padding(.horizontal, RCSpacing.screenMargin)
            }
        }
    }

    private func stage(_ stepper: OpeningStepper) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: stepper.label).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                .padding(.horizontal, isWide ? 0 : RCSpacing.screenMargin)
                .frame(minHeight: RCSpacing.s32)
                .accessibilityIdentifier("opening-progress")
            RCBoardView(
                stepper.board(orientation: orientation),
                label: "Board. \(stepper.ply == 0 ? "Start position" : "After \(GameText.numbered(stepper.san ?? "", ply: stepper.ply))").")
        }
    }

    private func words(_ stepper: OpeningStepper) -> some View {
        let opening = stepper.opening
        let margin = isWide ? 0 : RCSpacing.screenMargin
        return VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                Text(verbatim: opening.name.curly).rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: LearnText.openingFacts(opening)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
            .padding(.horizontal, margin)
            RCMoveStrip(RCMoveItem.list(Array(opening.plies.san.prefix(stepper.count))), current: stepper.ply, style: .review) { go(to: $0) }
            Text(verbatim: stepper.idea.curly).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                .frame(maxWidth: .infinity, minHeight: 68, alignment: .topLeading)
                .padding(.horizontal, margin)
                .accessibilityAddTraits(.updatesFrequently)
                .accessibilityIdentifier("opening-idea")
            LearnButtons {
                RCButton("Play This Opening", icon: .tabPlay, size: .large, fills: true) { play() }
                    .accessibilityIdentifier("opening-play")
                if stepper.count >= OpeningLine.minimumPlies {
                    RCButton("Drill the Line", kind: .secondary, size: .large, fills: true) {
                        DrillOrigin.opening = slug
                        navigator.push(.openingDrill(slug: slug))
                    }
                        .accessibilityIdentifier("opening-drill")
                }
            }
            .padding(.horizontal, margin)
            if !opening.legends.isEmpty { legends(opening).padding(.horizontal, margin) }
            if !opening.prose.isEmpty { prose(opening).padding(.horizontal, margin) }
        }
        .frame(maxWidth: isWide ? .infinity : nil, alignment: .leading)
    }

    private func legends(_ opening: OpeningPage) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            LearnOverline("Legends who played it").accessibilityAddTraits(.isHeader)
            RCFlow {
                ForEach(opening.legends.prefix(3), id: \.self) { legend in
                    Button { navigator.push(.legend(slug: legend.slug)) } label: {
                        HStack(spacing: RCSpacing.s8) {
                            RCAvatarView(legend.initials, size: RCSize.avatarXS, look: .ink).accessibilityHidden(true)
                            Text(verbatim: legend.label).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(.leading, RCSpacing.s8)
                        .padding(.trailing, RCSpacing.s12)
                        .frame(minHeight: RCSize.touchTarget)
                        .background(RCColor.surface, ignoresSafeAreaEdges: [])
                        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                    }
                    .buttonStyle(.rcCard)
                }
            }
        }
    }

    private func prose(_ opening: OpeningPage) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "About the \(opening.name.curly)").rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(opening.prose.enumerated()), id: \.offset) { _, paragraph in
                Text(verbatim: paragraph.curly).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            }
        }
        .frame(maxWidth: 640, alignment: .leading)
        .padding(.top, RCSpacing.s8)
    }

    // MARK: Stepping

    private func transport(_ stepper: OpeningStepper, showsGround: Bool = true) -> some View {
        LearnTransport(showsGround: showsGround) {
            RCIconButton(.stepFirst, label: "Start Position") { go(to: 0) }.disabled(!stepper.canGoBack)
                .keyboardShortcut(.upArrow, modifiers: [])
            RCIconButton(.stepBack, label: "Previous Move") { go(to: stepper.ply - 1) }.disabled(!stepper.canGoBack)
                .keyboardShortcut(.leftArrow, modifiers: [])
                .accessibilityIdentifier("opening-back")
        } main: {
            RCButton(stepper.isPlaying ? "Pause" : "Play the Line", kind: .secondary, size: .large, fills: true) {
                if !stepper.isPlaying { services.analytics.capture("opening_line_played", ["opening": .string(slug)]) }
                self.stepper?.togglePlay()
            }
            .disabled(stepper.count == 0)
            .accessibilityIdentifier("opening-play-line")
        } trailing: {
            RCIconButton(.stepForward, label: "Next Move") { go(to: stepper.ply + 1) }.disabled(!stepper.canGoForward)
                .keyboardShortcut(.rightArrow, modifiers: [])
                .accessibilityIdentifier("opening-next")
            RCIconButton(.stepLast, label: "Last Move") { go(to: stepper.count) }.disabled(!stepper.canGoForward)
                .keyboardShortcut(.downArrow, modifiers: [])
        }
    }

    private func go(to ply: Int) {
        guard let old = stepper?.ply else { return }
        stepper?.go(to: ply)
        if ply == old + 1 { sound() }
    }

    private func sound() {
        guard let san = stepper?.san else { return }
        services.sounds.play(.of(san: san))
        services.haptics.play(.of(san: san))
    }

    private func run() async {
        guard stepper?.isPlaying == true else { return }
        services.sounds.prepare()
        while stepper?.isPlaying == true {
            try? await Task.sleep(for: OpeningStepper.pause)
            guard !Task.isCancelled else { return }
            stepper?.tick()
            sound()
        }
    }

    private func play() {
        services.analytics.capture("legend_cta_clicked", ["opening": .string(slug), "target": .string("play")])
        navigator.push(.play(PlayHubLink(tab: .bot, opening: slug)))
    }

    private func load(reload: Bool = false) async {
        await page.load(.opening(slug, version: services.session.me?.catalogVersion), from: services.api, reload: reload)
    }
}
