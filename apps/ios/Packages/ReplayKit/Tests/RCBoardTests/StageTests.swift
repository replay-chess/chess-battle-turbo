import CoreGraphics
import Foundation
import QuartzCore
import RCChess
import RCDesign
import Testing

@testable import RCBoard

@MainActor
@Suite("Board pictures")
struct StageTests {
    /// Colour of one pixel, 0 to 255.
    private func pixel(_ image: CGImage, _ x: Int, _ y: Int) -> [Int] {
        let copy = BoardBitmaps.draw(width: 1, height: 1) { context in
            context.interpolationQuality = .none
            context.drawUpright(image, in: CGRect(x: -x, y: -y, width: image.width, height: image.height))
        }
        guard let data = copy?.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else { return [] }
        return [Int(bytes[2]), Int(bytes[1]), Int(bytes[0])]
    }

    private func near(_ a: [Int], _ b: UInt32, _ tolerance: Int = 2) -> Bool {
        let wanted = [Int(b >> 16 & 255), Int(b >> 8 & 255), Int(b & 255)]
        return a.count == 3 && zip(a, wanted).allSatisfy { abs($0 - $1) <= tolerance }
    }

    private let empty = "8/8/8/8/8/8/8/8 w - - 0 1"

    @Test("squares have whole pixels on every phone", arguments: [320, 375, 390, 393, 402, 420, 430, 440, 760], [2.0, 3.0])
    func layout(width: Double, scale: Double) {
        let layout = BoardLayout(size: CGSize(width: width, height: width), scale: scale, look: .live, style: BoardStyle())
        let pixels = layout.side * scale
        #expect(abs(pixels - pixels.rounded()) < 1e-6)
        // It fills the screen, and no square is more than one pixel wider than another.
        #expect(layout.frame == CGRect(x: 0, y: 0, width: width, height: width))
        for square in Square.all {
            let box = layout.box(square, orientation: .white)
            for length in [box.minX, box.minY, box.width, box.height] { #expect(abs(length * scale - (length * scale).rounded()) < 1e-6) }
            #expect((-0.0001...1.0001).contains((box.width - layout.side) * scale) && (-0.0001...1.0001).contains((box.height - layout.side) * scale))
        }
    }

    @Test("a1 is dark, the centre of a square has the theme's centre colour", arguments: RCBoardThemeID.allCases)
    func colours(theme: RCBoardThemeID) throws {
        let style = BoardStyle(theme: theme, coordinates: .off)
        let image = try #require(RCBoardPicture.image(BoardModel(fen: empty), side: 400, scale: 1, look: .live, style: style))
        #expect(near(pixel(image, 25, 375), theme.theme.darkSquare.centre.rgb))
        #expect(near(pixel(image, 75, 375), theme.theme.lightSquare.centre.rgb))
    }

    @Test("dimming darkens the squares by the token and never in the light theme")
    func dimming() throws {
        let model = BoardModel(fen: empty)
        let style = BoardStyle(theme: .walnut, coordinates: .off)
        let light = try #require(RCBoardPicture.image(model, side: 400, scale: 1, look: .live, style: style))
        let dark = try #require(RCBoardPicture.image(model, side: 400, scale: 1, look: .live, style: style, dark: true))
        let a = pixel(light, 75, 375)
        let b = pixel(dark, 75, 375)
        for (x, y) in zip(a, b) { #expect(abs(Double(x) * RCBoardTokens.dimInDark - Double(y)) <= 2) }
    }

    @Test("pieces stand where the position says, in both orientations")
    func pieces() throws {
        let fen = "8/8/8/8/8/8/8/Q7 w - - 0 1"
        for (side, x, y) in [(Side.white, 25, 375), (.black, 375, 25)] {
            let image = try #require(
                RCBoardPicture.image(BoardModel(fen: fen, orientation: side), side: 400, scale: 1, style: BoardStyle(coordinates: .off)))
            let body = pixel(image, x, y)
            #expect(body.allSatisfy { $0 > 150 }, "a white queen on a dark square: \(body)")
        }
    }

    @Test("a position change makes one slide, a flip none, and settle ends it")
    func slides() {
        let stage = BoardStage()
        let around = BoardSurroundings(size: CGSize(width: 400, height: 400), scale: 2)
        func show(_ model: BoardModel) {
            stage.update(model: model, style: BoardStyle(), look: .live, overlay: BoardOverlay(), surroundings: around)
        }
        show(BoardModel(fen: start))
        #expect(!stage.isSliding)
        let after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        show(BoardModel(fen: after, lastMove: BoardMove(uci: "e2e4")))
        #expect(stage.isSliding)
        stage.settle()
        #expect(!stage.isSliding)
        show(BoardModel(fen: after, orientation: .black, lastMove: BoardMove(uci: "e2e4")))
        #expect(!stage.isSliding)
        show(BoardModel(fen: start, orientation: .black, transition: .none))
        #expect(!stage.isSliding)
    }

    @Test("the pictures of one board are drawn once")
    func cache() throws {
        let first = try #require(BoardBitmaps.piece(.wK, canvas: 124, shadow: RCBoardTokens.whitePieceShadow, scale: 3))
        #expect(BoardBitmaps.piece(.wK, canvas: 124, shadow: RCBoardTokens.whitePieceShadow, scale: 3) === first)
        #expect(first.width == 124 + 2 * 33)
    }

    @Test func invalidPositionHasNoPicture() {
        #expect(!BoardPlacement.isValid(fen: "nonsense"))
    }
}
