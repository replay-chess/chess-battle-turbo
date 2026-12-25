import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// `.settings(.board)` (`11` §5.2). Every control changes the picture above it and every board of the app at once.
struct BoardSettings: View {
    @Environment(\.services) private var services
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.settingsIsSplit) private var isSplit

    var body: some View {
        let prefs = services.prefs
        let board = prefs.value.board
        SettingsPage {
            SettingsPreview(
                fen: Self.position, lastMove: BoardMove("b7b5"), highlight: Square("c4"), columns: isSplit ? 0.34 : 0.62,
                caption: "Preview · \(board.theme.title) · Coordinates \(board.coords.rawValue)",
                label: "Preview on \(board.theme.title): a position of the Opera Game, with a bishop chosen")
            SettingsGroup("Theme", note: "\(board.theme.title): \(board.theme.note).") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s8), count: columns), spacing: RCSpacing.s8) {
                    ForEach(BoardPreferences.Theme.allCases, id: \.self) { theme in
                        RCSwatch(theme.title, isOn: theme == board.theme) { prefs.update { $0.board.theme = theme } } preview: {
                            RCThemePreview(RCBoardThemeID(rawValue: theme.rawValue) ?? .graphite)
                        }
                    }
                }
                .padding(.top, RCSpacing.s4)
            }
            SettingsGroup("Display") {
                SettingsChoice(
                    "Coordinates", note: "Files and ranks on the board", options: [.off, .outside, .inside],
                    selection: prefs.binding(\.board.coords)
                ) { [.off: "Off", .outside: "Outside", .inside: "Inside"][$0] ?? "" }
                SettingsSwitch("Highlight last move", isOn: prefs.binding(\.board.lastMove))
                SettingsSwitch("Show legal moves", note: "Dots for moves, rings for captures", isOn: prefs.binding(\.board.legalMoves))
                SettingsChoice(
                    "Board orientation", note: "For games you play as Black", options: BoardPreferences.Orientation.allCases,
                    selection: prefs.binding(\.board.orientation)
                ) { $0 == .auto ? "Flip for Black" : "Always White" }
            }
            SettingsGroup("Moving pieces") {
                SettingsChoice("Move input", options: [.click, .drag, .both], selection: prefs.binding(\.board.input)) {
                    [.click: "Tap", .drag: "Drag", .both: "Both"][$0] ?? ""
                }
                SettingsChoice(
                    "Premoves", note: "Timed games against people only", options: BoardPreferences.Premove.allCases,
                    selection: prefs.binding(\.board.premove)
                ) { [.off: "Off", .one: "One", .three: "Up to 3"][$0] ?? "" }
                SettingsSwitch("Always promote to a queen", note: "Off: choose the piece each time", isOn: prefs.binding(\.board.autoQueen))
                SettingsSwitch("Tap twice to confirm a move", isOn: prefs.binding(\.board.tapConfirm))
            }
        }
        .settingsTitle(SettingsSection.board.pageTitle)
        .showsPreferencesSync()
    }

    private var columns: Int { textSize.isAccessibilitySize ? 1 : isSplit ? 4 : 2 }

    /// The Opera Game after 9…b5.
    private static let position = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10"
}

/// The board above the controls, drawn with the person's settings, and what it shows in words.
struct SettingsPreview: View {
    let fen: String
    var lastMove: BoardMove?
    var highlight: Square?
    /// The board's part of the page's width.
    let columns: CGFloat
    let caption: String
    let label: String

    var body: some View {
        VStack(spacing: RCSpacing.s8) {
            RCBoardPicture(
                BoardModel(fen: fen, lastMove: lastMove, highlights: highlight.map { [$0: .yellow] } ?? [:]), look: .live, label: label
            )
            .containerRelativeFrame(.horizontal) { width, _ in min(width * columns, 300) }
            .rcShadow(.board)
            Text(verbatim: caption).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }
}

/// `.settings(.pieces)` (`11` §5.3).
struct PieceSettings: View {
    @Environment(\.services) private var services

    var body: some View {
        let prefs = services.prefs
        let pieces = prefs.value.pieces
        SettingsPage {
            SettingsPreview(
                fen: FEN.initial, columns: 0.62,
                caption: "Preview · \(pieces.shadow == .flat ? "Flat" : "Classic") · \(pieces.size == .large ? "Large" : "Standard")",
                label: "Preview: the starting position")
            SettingsGroup("Look and feel") {
                SettingsChoice(
                    "Piece shadow", note: "Flat drops the lift shadow", options: PiecePreferences.Shadow.allCases,
                    selection: prefs.binding(\.pieces.shadow)
                ) { $0 == .classic ? "Classic" : "Flat" }
                SettingsChoice("Piece size", options: PiecePreferences.Size.allCases, selection: prefs.binding(\.pieces.size)) {
                    $0 == .standard ? "Standard" : "Large"
                }
                SettingsChoice("Move animation", options: [.off, .fast, .normal], selection: prefs.binding(\.pieces.animation)) {
                    [.off: "Off", .fast: "Fast", .normal: "Normal"][$0] ?? ""
                }
                SettingsSwitch(
                    "Show material difference", note: "Captured pieces and +N beside each player", isOn: prefs.binding(\.pieces.materialDiff))
            }
        }
        .settingsTitle(SettingsSection.pieces.pageTitle)
        .showsPreferencesSync()
    }
}
