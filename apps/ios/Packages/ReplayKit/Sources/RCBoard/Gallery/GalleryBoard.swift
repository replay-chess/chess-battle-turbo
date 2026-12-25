#if DEBUG
import RCChess
import RCDesign
import SwiftUI

private func at(_ name: String) -> Square { Square(name) ?? Square(index: 0) }

let galleryFEN = "r1bqk2r/pp2bppp/2n1pn2/2pp4/3P1B2/2PBPN2/PP1N1PPP/R2QK2R w KQkq - 0 8"
let galleryEarlier = RCMoveItem.list(["d4", "d5", "Bf4", "Nf6", "e3", "c5", "c3"])
let galleryMoves: [RCMoveItem] = {
    let sans = [
        "Nc6", "Nd2", "e6", "Ngf3", "Be7", "Bd3", "O-O", "h4", "h6", "Qe2", "a6", "dxc5", "Bxc5", "e4", "Ba7", "e5", "Ng4", "Bg3", "f5", "exf6",
        "Nxf6", "O-O-O", "Qe8", "Nh2", "Nh5", "Qe3", "Bd7", "Rde1", "e5", "Bh7+", "Kh8", "Bg6", "Qxg6", "Qxe5+",
    ]
    let grades: [Int: RCMoveGrade] = [2: .book, 7: .inaccuracy, 13: .great, 18: .blunder, 19: .best, 29: .miss, 32: .brilliant]
    return RCMoveItem.list(sans, startPly: 7, grades: sans.indices.map { grades[$0] })
}()

/// A game against oneself with the real rules: moves, premoves, promotion, check, flip, themes.
struct GalleryLiveBoard: View {
    @State private var chess = Chess()
    @State private var orientation = Side.white
    @State private var last: BoardMove?
    @State private var style = BoardStyle()
    @State private var isPremove = false
    @State private var premoves: [BoardMove] = []
    @State private var event = "–"
    @State private var showsStart = true

    var body: some View {
        VStack(spacing: RCSpacing.s12) {
            RCBoardView(model, onEvent: handle).boardStyle(style)
            Text(verbatim: event).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).accessibilityIdentifier("event")
            RCFlow {
                RCButton("Flip", kind: .control, size: .small) { orientation = orientation.opposite }
                RCButton("Undo", kind: .control, size: .small) { last = nil; _ = chess.undo() }
                RCButton("Premove", kind: .control, size: .small, isOn: isPremove) { isPremove.toggle() }
                RCButton("Promotion", kind: .control, size: .small) { load("8/1P4k1/8/8/8/8/6K1/8 w - - 0 1") }
                RCButton("Check", kind: .control, size: .small) { load("rnb1kbnr/pppp1ppp/8/4p3/5PPq/8/PPPPP2P/RNBQKBNR w KQkq - 1 3") }
                RCButton("Theme", kind: .control, size: .small) {
                    let all = RCBoardThemeID.allCases
                    style.theme = all[(all.firstIndex(of: style.theme)! + 1) % all.count]
                }
                RCButton("Coordinates", kind: .control, size: .small) {
                    let all = BoardStyle.Coordinates.allCases
                    style.coordinates = all[(all.firstIndex(of: style.coordinates)! + 1) % all.count]
                }
                RCButton("Large", kind: .control, size: .small, isOn: style.largePieces) { style.largePieces.toggle() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, RCSpacing.s16)
            Spacer()
        }
        .padding(.top, RCSpacing.s8)
    }

    private var model: BoardModel {
        BoardModel(
            fen: chess.fen, orientation: orientation, lastMove: last, check: chess.isCheck ? chess.king(chess.turn) : nil, premoves: premoves,
            input: isPremove
                ? .premove(chess.turn.opposite, ChessRules.premoveDestinations(chess.fen, side: chess.turn.opposite))
                : .move(chess.turn, chess.boardTargets))
    }

    private func load(_ fen: String) {
        guard let next = try? Chess(fen: fen) else { return }
        (chess, last, premoves) = (next, nil, [])
    }

    private func handle(_ next: BoardEvent) {
        event = "\(next)".replacingOccurrences(of: "RCChess.", with: "")
        switch next {
        case .move(let move):
            if chess.play(move) != nil { last = move }
            event = "move \(move.uci)"
        case .premove(let move):
            premoves = [move]
            event = "premove \(move.uci)"
        case .premoveCancelled: premoves = []
        default: break
        }
    }
}

struct GalleryBoards: View {
    var body: some View {
        GallerySection("Marks") {
            RCBoardPicture(
                BoardModel(
                    fen: "r1bqk2r/pp2bQpp/2n1p3/2pp4/3P1B2/2PBPn2/PP1N1PPP/R3K2R b KQkq - 0 9", lastMove: BoardMove(uci: "h5f7"), check: at("e8"),
                    ghosts: [BoardGhost(Piece(.black, .knight), on: at("g4"))], highlights: [at("d5"): .green, at("c5"): .blue],
                    arrows: [BoardArrow(from: at("e8"), to: at("f7")), BoardArrow(from: at("f3"), to: at("d2"), paint: .line(.pv2))],
                    badges: [at("f7"): .grade(.blunder), at("f3"): .grade(.brilliant)]), look: .live, label: "Marks")
        }
        GallerySection("Themes") {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: RCSpacing.s12), GridItem(.flexible())], spacing: RCSpacing.s12) {
                ForEach(RCBoardThemeID.allCases) { id in
                    RCBoardPicture(BoardModel(fen: galleryFEN), look: .live, label: id.theme.label).boardStyle(BoardStyle(theme: id))
                }
            }
        }
        GallerySection("Lesson") {
            RCBoardPicture(
                BoardModel(
                    fen: "8/8/3k4/8/3PK3/8/8/8 w - - 0 1", highlights: [at("e6"): .green, at("d5"): .orange, at("c6"): .purple, at("e5"): .red, at("e3"): .yellow],
                    arrows: [BoardArrow(from: at("e4"), to: at("e5"), paint: .line(.pv1))]), look: .lesson, label: "Lesson")
        }
        GallerySection("Ends") {
            RCBoardPicture(
                BoardModel(
                    fen: "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", lastMove: BoardMove(uci: "d8h4"), check: at("e1"),
                    badges: [at("e1"): .end(.mate), at("e8"): .end(.win)]), look: .live, label: "Mate")
        }
        GallerySection("Mini") {
            HStack(alignment: .bottom, spacing: RCSpacing.s12) {
                ForEach([44, 56, 88, 120] as [CGFloat], id: \.self) {
                    RCMiniBoard(fen: galleryFEN, lastMove: BoardMove(uci: "f1d3"), size: $0)
                }
            }
        }
    }
}

/// A whole game screen, as `RCFeatureGame` lays it out.
struct GalleryGame: View {
    let variant: String
    @State private var current: Int? = 41
    @State private var showsMoves = false

    var body: some View {
        GeometryReader { stage in
            let isCompact = stage.size.height <= RCSize.compactStageHeight
            VStack(spacing: 0) {
                RCPlayerBar(
                    RCPlayer("knightowl_88", rating: "1192"),
                    note: variant == "away" ? RCPlayerNote("Disconnected", isWarning: true) : variant == "low" ? RCPlayerNote("Thinking", pulses: true) : nil,
                    away: variant == "away" ? RCPlayerAway(until: .now + 24) : nil, isToMove: variant == "low",
                    clock: variant == "low" ? .running(until: .now + 48) : .waiting(271_000), boardEdge: .bottom, isCompact: isCompact
                ) { if variant == "eval" { RCEvalBar(whiteShare: 38, orientation: .white, score: "−1.3") } }
                RCBoardView(
                    BoardModel(fen: galleryFEN, lastMove: BoardMove(uci: "f8e7"), input: .move(.white, targets)), onEvent: { _ in })
                RCPlayerBar(
                    RCPlayer("You", rating: "1184?", look: .ink), note: variant == "low" ? RCPlayerNote("+1 material") : RCPlayerNote("Your move"),
                    isToMove: variant != "low", clock: variant == "low" ? .waiting(8_400) : .running(until: .now + 187), boardEdge: .top,
                    isCompact: isCompact)
                if variant == "viewing" {
                    RCViewingBar("Viewing 11.Bxb5+ · clock running", isFlashing: true) {}
                } else {
                    RCMoveStrip(galleryMoves, current: current, onSelect: { current = $0 }, onList: { showsMoves = true })
                }
                Group {
                    switch variant {
                    case "away":
                        RCGameZone(
                            "Opponent disconnected", note: "If they don’t come back in time, you win. Their clock keeps running.",
                            until: (.now + 24, 30))
                    case "offer": RCStatusLine("Check · block, capture or move the king", isUrgent: true)
                    default: RCStatusLine("King selected · castling both ways is legal")
                    }
                }
                .frame(maxHeight: .infinity, alignment: .top)
                if variant == "offer" { RCOfferBar("knightowl_88", "offers a draw", onDecline: {}) }
                RCControlBar([
                    RCControl("Back", icon: .movePrevious) {}, RCControl("Next", icon: .moveNext, isDisabled: true) {},
                    RCControl("Offer Draw", icon: .offerDraw) {},
                    RCControl("More", icon: .more, spoken: "More: Resign, Flip Board, Sound, Board settings") {},
                ])
            }
        }
        .rcSheet(isPresented: $showsMoves, title: "Moves", height: .medium) {
            RCMoveList(galleryMoves, earlier: galleryEarlier, current: current) { ply in
                current = ply
                showsMoves = false
            }
        }
    }

    private var targets: BoardTargets { (try? Chess(fen: galleryFEN))?.boardTargets ?? [:] }
}

struct GalleryFurniture: View {
    @State private var ply: Int? = 26

    var body: some View {
        GallerySection("Clocks") {
            RCFlow {
                RCClock(.idle(300_000), label: "Idle")
                RCClock(.waiting(271_000), label: "Waiting")
                RCClock(.running(until: .now + 187), label: "Running")
                RCClock(.running(until: .now + 48), label: "Amber")
                RCClock(.running(until: .now + 18), label: "Red")
                RCClock(.running(until: .now + 9.4), label: "Tenths")
                RCClock(.stopped(0), label: "Flag")
                RCClock(.waiting(3_725_000), label: "Hour")
                RCClock(.untimed, label: "Untimed")
                RCClock(.study, label: "Study")
                RCClock(.waiting(271_000), label: "Compact", isCompact: true)
                RCClock(.waiting(271_000), label: "Narrow", isCompact: true, isNarrow: true)
            }
        }
        GallerySection("Player bars", isWide: true) {
            VStack(spacing: RCSpacing.s8) {
                bar(RCPlayer("knightowl_88", rating: "1192"), note: RCPlayerNote("Thinking", pulses: true), clock: .running(until: .now + 187), isToMove: true)
                bar(RCPlayer("Bot", rating: "≈1400", look: .neutral), clock: .untimed)
                bar(RCPlayer("You", rating: "1184?", look: .ink), note: RCPlayerNote("Low time", isWarning: true), clock: .running(until: .now + 9), isToMove: true)
                RCPlayerBar(
                    RCPlayer("a_very_long_player_name_that_never_ends", rating: "2210"), note: RCPlayerNote("Disconnected", isWarning: true),
                    away: RCPlayerAway(until: .now + 24), clock: .waiting(271_000), boardEdge: .bottom)
                RCPlayerBar(RCPlayer("Rosa", rating: "1420"), outcome: .won, clock: .stopped(42_000), boardEdge: .bottom)
                RCPlayerBar(RCPlayer("Boris", rating: "1420"), outcome: .lost, clock: .stopped(0), boardEdge: .bottom)
                RCPlayerBar(RCPlayer("knightowl_88", rating: "1192"), outcome: .draw, clock: .stopped(61_000), boardEdge: .top)
                RCPlayerBar(RCPlayer("knightowl_88", rating: "1192"), note: RCPlayerNote("+3 material"), clock: .waiting(61_000), boardEdge: .top)
                    .frame(width: 280)
                RCPlayerBarSkeleton()
            }
        }
        GallerySection("Strips", isWide: true) {
            RCMoveStrip(galleryMoves, current: 41, onSelect: { _ in }, onList: {})
            RCMoveStrip(galleryMoves, current: ply, style: .review) { ply = $0 }
        }
        GallerySection("Control bars", isWide: true) {
            RCControlBar([
                RCControl("Hint", icon: .hint, isLoading: true) {}, RCControl("Undo", icon: .takeBack) {},
                RCControl("Moves Locked", icon: .movesLocked, isDisabled: true) {}, RCControl("More", icon: .more, isOn: true) {},
            ])
            RCReviewBar(
                leading: [RCControl("Back", icon: .stepBack) {}], primary: .init("Next Moment", icon: .stepForward) {},
                trailing: [RCControl("Ask", icon: .askCoach) {}, RCControl("More", icon: .more) {}])
            RCOfferBar("knightowl_88", "offers a draw", onDecline: {})
            RCOfferBar("knightowl_88", "wants a rematch · you’d play Black", until: (.now + 22, 30), onDecline: {})
            RCOfferBar("Rematch offered", "· colours swap, you’ll play Black", decline: "Cancel", accept: nil, onDecline: {})
            RCControlBar([
                RCControl("Moves Locked", icon: .movesLocked, isDisabled: true) {}, RCControl("Offer Draw", icon: .offerDraw) {},
                RCControl("Take Back", icon: .takeBack) {}, RCControl("Flip Board", icon: .flipBoard) {}, RCControl("More", icon: .more) {},
            ])
        }
        GallerySection("Move list") {
            RCMoveList(galleryMoves, earlier: galleryEarlier, current: 30) { _ in }
        }
    }

    private func bar(_ player: RCPlayer, note: RCPlayerNote? = nil, clock: RCClockFace, isToMove: Bool = false) -> some View {
        RCPlayerBar(player, note: note, isToMove: isToMove, clock: clock, boardEdge: .bottom)
    }
}

struct GalleryZones: View {
    var body: some View {
        GallerySection("Study", isWide: true) {
            RCStudyZone(
                until: .now + 24, note: "Moves are locked while you plan. Then each side gets 30 s for a first move.",
                button: "I’m Ready · Start When Both Are"
            ) {}
            RCRule()
            RCStudyZone(until: .now + 4.5, note: "Moves are locked while you plan.", isReady: true, waiting: "Waiting for knightowl_88…") {}
        }
        GallerySection("Zones", isWide: true) {
            RCGameZone("Loading game", isLoading: true, isWarning: false)
            RCRule()
            RCGameZone("Reconnecting…", note: "Your clock is running. Nf3 is queued and will be sent when you’re back.", until: (.now + 24, 30))
            RCRule()
            RCGameZone(
                "Server error", note: "Your last move is safe. Reload to fetch the current position.", button: .init("Reload Game", icon: .reload) {})
            RCRule()
            RCGameZone("Make your first move", note: "No move by then and the game is aborted, unrated.", until: (.now + 18, 30), isWarning: false)
            RCViewingBar("Viewing 11.Bxb5+ · clock running") {}
            RCStatusLine("Check · block, capture or move the king", isUrgent: true)
        }
        GallerySection("Typing") {
            RCMoveField(fen: galleryFEN) { _ in }
        }
    }
}

struct GalleryResult: View {
    let variant: String

    var body: some View {
        VStack(spacing: 0) {
            RCPlayerBar(RCPlayer("knightowl_88", rating: "1184"), outcome: .lost, clock: .stopped(41_000), boardEdge: .bottom)
            RCBoardView(
                BoardModel(
                    fen: "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", orientation: .black, lastMove: BoardMove(uci: "d8h4"),
                    check: at("e1"), badges: [at("e1"): .end(.mate), at("e8"): .end(.win)]), onEvent: { _ in })
            RCPlayerBar(RCPlayer("You", rating: "1192", look: .ink), outcome: .won, clock: .stopped(271_000), boardEdge: .top)
            RCRule()
            RCResultCard(
                .victory, title: "You won by checkmate", method: "Checkmate · move 17", rating: "Blitz 1184 → 1192 (+8)",
                primary: .init("See What the Coach Thinks") {},
                actions: [
                    RCControl("Rematch", icon: .rematch) {}, RCControl("New Game", icon: .tabPlay) {}, RCControl("Share", icon: .share) {},
                ]
            ) {
                if variant == "long" {
                    RCStatGrid([.init("Accuracy", value: "91.4"), .init("Best", value: "9"), .init("Blunders", value: "0")])
                    RCBanner("Two positions went to your mistake bank.")
                }
            }
        }
    }
}

/// Plays a game as fast as it can and says how long each position takes on the main thread, and how many frames were late.
struct GallerySpeed: View {
    @State private var meter = SpeedMeter()

    var body: some View {
        VStack(spacing: RCSpacing.s12) {
            RCBoardView(meter.model, onEvent: { _ in })
            Text(verbatim: meter.report).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text).multilineTextAlignment(.center)
                .accessibilityIdentifier("speed")
            Spacer()
        }
        .task { await meter.run() }
    }
}

@MainActor @Observable
private final class SpeedMeter {
    private(set) var model = BoardModel(fen: FEN.initial)
    private(set) var report = "…"

    func run() async {
        guard var chess = try? Chess(fen: FEN.initial) else { return }
        let frames = FrameLog()
        let sans = (galleryEarlier + galleryMoves).map(\.san)
        try? await Task.sleep(for: .seconds(1))
        frames.start()
        for round in 0..<4 {
            for san in sans {
                guard let move = chess.play(san: san) else { continue }
                model = BoardModel(
                    fen: chess.fen, orientation: round % 2 == 0 ? .white : .black, lastMove: move.squares,
                    check: chess.isCheck ? chess.king(chess.turn) : nil, input: .move(chess.turn, chess.boardTargets))
                try? await Task.sleep(for: .milliseconds(120))
            }
            chess = Chess()
        }
        report = frames.stop()
    }
}

/// Counts the frames of the screen that came late.
@MainActor
private struct FrameLog {
    #if os(iOS)
    private final class Target: NSObject {
        var gaps: [Double] = []
        var last: CFTimeInterval?
        var link: CADisplayLink?
        var interval: Double = 0
        @objc func tick(_ link: CADisplayLink) {
            interval = link.duration
            if let last { gaps.append(link.timestamp - last) }
            last = link.timestamp
        }
    }
    private let target = Target()

    func start() {
        let link = CADisplayLink(target: target, selector: #selector(Target.tick))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        target.link = link
    }

    func stop() -> String {
        target.link?.invalidate()
        let late = target.gaps.filter { $0 > target.interval * 1.5 }.count
        let worst = (target.gaps.max() ?? 0) * 1000
        return "\(target.gaps.count) frames at \(Int((1 / max(target.interval, 0.001)).rounded())) Hz, \(late) late, worst \(worst.formatted(.number.precision(.fractionLength(1)))) ms"
    }
    #else
    func start() {}
    func stop() -> String { "Only on iOS" }
    #endif
}
#endif
