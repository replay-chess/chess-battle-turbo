import RCBoard
import RCData
import RCDesign
import Testing

@testable import ReplayChessApp

@MainActor
@Suite("Settings of the board, sound and haptics")
struct DesignTests {
    @Test("the volume, the switch of the board and the switch of the ten seconds")
    func volume() {
        var settings = SoundPreferences()
        settings.volume = 50
        #expect(Feedback.Sounds.volume(of: .move, gain: 1, settings) == 0.5)
        #expect(Feedback.Sounds.volume(of: .move, gain: 0.5, settings) == 0.25)
        #expect(Feedback.Sounds.volume(of: .move, gain: 7, settings) == 0.5)
        settings.board = false
        #expect(Feedback.Sounds.volume(of: .move, gain: 1, settings) == 0)
        #expect(Feedback.Sounds.volume(of: .tenSeconds, gain: 1, settings) == 0.5)
        settings.board = true
        settings.lowTimeTick = false
        #expect(Feedback.Sounds.volume(of: .tenSeconds, gain: 1, settings) == 0)
        #expect(Feedback.Sounds.volume(of: .move, gain: 1, settings) == 0.5)
        settings.volume = 0
        #expect(Feedback.Sounds.volume(of: .move, gain: 1, settings) == 0)
    }

    @Test("the board follows the settings")
    func board() {
        #expect(BoardStyle(Preferences()) == BoardStyle())
        var prefs = Preferences()
        prefs.board.lastMove = false
        prefs.board.autoQueen = true
        prefs.pieces.size = .large
        prefs.pieces.shadow = .flat
        let style = BoardStyle(prefs)
        #expect(!style.showsLastMove && style.autoQueen && style.largePieces && !style.pieceShadows)
        // No setting may fall back to the default because two names differ.
        for theme in BoardPreferences.Theme.allCases {
            prefs.board.theme = theme
            #expect(BoardStyle(prefs).theme.rawValue == theme.rawValue)
        }
        for coords in BoardPreferences.Coordinates.allCases {
            prefs.board.coords = coords
            #expect(BoardStyle(prefs).coordinates.rawValue == coords.rawValue)
        }
        for input in BoardPreferences.Input.allCases {
            prefs.board.input = input
            #expect(BoardStyle(prefs).moving.rawValue == input.rawValue)
        }
        for animation in PiecePreferences.MoveAnimation.allCases {
            prefs.pieces.animation = animation
            #expect(BoardStyle(prefs).slide.rawValue == animation.rawValue)
        }
    }
}
