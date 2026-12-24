import RCChess
import RCDesign
import SwiftUI

/// A board that nobody touches, as one cached bitmap: rows of a list, cards, share pictures, widgets.
public struct RCBoardPicture: View {
    private let model: BoardModel
    private let look: BoardLook
    private let label: String?

    @Environment(\.boardStyle) private var style
    @Environment(\.displayScale) private var scale
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    /// `label`: "Kasparov vs Topalov, after 23…Qd6. White to move." Nil when the words are beside it: VoiceOver skips it then.
    public init(_ model: BoardModel, look: BoardLook = .lesson, label: String?) {
        self.model = model
        self.look = look
        self.label = label
    }

    public var body: some View {
        if BoardPlacement.isValid(fen: model.fen) {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    GeometryReader { proxy in
                        if let image = Self.image(
                            model, side: min(proxy.size.width, proxy.size.height), scale: scale, look: look, style: style,
                            dark: scheme == .dark, highContrast: contrast == .increased)
                        {
                            Image(decorative: image, scale: scale)
                        }
                    }
                }
                .accessibilityElement()
                .accessibilityLabel(label ?? "")
                .accessibilityAddTraits(.isImage)
                .accessibilityHidden(label == nil)
        } else {
            BoardUnavailable()
        }
    }

    /// The bitmap itself, also for share pictures.
    @MainActor
    public static func image(
        _ model: BoardModel, side: CGFloat, scale: CGFloat, look: BoardLook = .lesson, style: BoardStyle = BoardStyle(),
        dark: Bool = false, highContrast: Bool = false
    ) -> CGImage? {
        let pixels = Int((side * scale).rounded())
        guard pixels > 0 else { return nil }
        let key = "board \(model.hashValue) \(style.hashValue) \(look) \(pixels) \(scale) \(dark) \(highContrast)"
        return BoardBitmaps.cached(key) {
            let stage = BoardStage()
            stage.update(
                model: model, style: style, look: look, overlay: BoardOverlay(),
                surroundings: BoardSurroundings(
                    size: CGSize(width: side, height: side), scale: scale, isDark: dark, highContrast: highContrast,
                    reduceMotion: true))
            return BoardBitmaps.draw(width: pixels, height: pixels) { context in
                context.scaleBy(x: scale, y: scale)
                stage.root.render(in: context)
            }
        }
    }
}

/// The board of lists: 44 to 120 points, 56 when nothing else is said.
public struct RCMiniBoard: View {
    private let model: BoardModel
    private let size: CGFloat
    private let label: String?

    public init(
        fen: String, orientation: Side = .white, lastMove: BoardMove? = nil, size: CGFloat = RCBoardTokens.miniDefault, label: String? = nil
    ) {
        model = BoardModel(fen: fen, orientation: orientation, lastMove: lastMove)
        self.size = min(max(size, RCBoardTokens.miniMin), RCBoardTokens.miniMax)
        self.label = label
    }

    public var body: some View { RCBoardPicture(model, look: .mini, label: label).frame(width: size, height: size) }
}

/// Eight squares of a board theme with a piece of each side, twice as wide as high: for `RCSwatch` in the settings. Size and
/// shadow of the pieces come from `\.boardStyle`.
public struct RCThemePreview: View {
    private let theme: RCBoardThemeID
    @Environment(\.boardStyle) private var style

    public init(_ theme: RCBoardThemeID) { self.theme = theme }

    public var body: some View {
        var style = style
        style.theme = theme
        style.coordinates = .off
        return GeometryReader { proxy in
            // The top left corner of a whole board.
            RCBoardPicture(BoardModel(fen: "2n5/N7/8/8/8/8/8/8 w - - 0 1"), look: .live, label: nil)
                .boardStyle(style)
                .frame(width: proxy.size.width * 2, height: proxy.size.width * 2)
        }
        .aspectRatio(2, contentMode: .fit)
        .clipped()
    }
}
