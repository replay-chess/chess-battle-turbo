import RCBoard
import RCData
import RCDesign
import SwiftUI

/// Gives every screen the look and the habits that the person chose: the board, haptics, motion.
struct DesignSettings: ViewModifier {
    let services: AppServices

    func body(content: Content) -> some View {
        let prefs = services.prefs.value
        content
            .boardStyle(BoardStyle(prefs))
            .environment(\.rcHaptic, RCHapticAction { [haptics = services.haptics] haptic in
                if let cue = HapticCue(rawValue: haptic.rawValue) { haptics.play(cue) }
            })
            .rcMotion(RCMotionSetting(rawValue: prefs.appearance.motion.rawValue) ?? .system)
    }
}

extension BoardStyle {
    /// Settings, Board and Pieces. The premove limit and "White at the bottom" belong to the game screen.
    init(_ prefs: Preferences) {
        self.init(
            theme: RCBoardThemeID(rawValue: prefs.board.theme.rawValue) ?? RCBoardTokens.defaultTheme,
            coordinates: Coordinates(rawValue: prefs.board.coords.rawValue) ?? .inside, showsLastMove: prefs.board.lastMove,
            showsLegalMoves: prefs.board.legalMoves, moving: Moving(rawValue: prefs.board.input.rawValue) ?? .both,
            autoQueen: prefs.board.autoQueen, confirmsTaps: prefs.board.tapConfirm, largePieces: prefs.pieces.size == .large,
            pieceShadows: prefs.pieces.shadow == .classic, slide: Slide(rawValue: prefs.pieces.animation.rawValue) ?? .normal,
            dimsInDark: prefs.appearance.dimBoardInDark)
    }
}
