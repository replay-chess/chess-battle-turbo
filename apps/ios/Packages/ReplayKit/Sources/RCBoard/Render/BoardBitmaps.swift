import CoreText
import RCChess
import RCDesign
import SwiftUI

/// The board's pictures, drawn once per size in whole pixels and then only moved by the GPU.
@MainActor
enum BoardBitmaps {
    private static let cache: NSCache<NSString, CGImage> = {
        let cache = NSCache<NSString, CGImage>()
        cache.totalCostLimit = 48 << 20
        return cache
    }()

    static func cached(_ key: String, _ make: () -> CGImage?) -> CGImage? {
        if let image = cache.object(forKey: key as NSString) { return image }
        guard let image = make() else { return nil }
        cache.setObject(image, forKey: key as NSString, cost: image.bytesPerRow * image.height)
        return image
    }

    /// An sRGB bitmap with the origin at the top left.
    static func draw(width: Int, height: Int, _ body: (CGContext) -> Void) -> CGImage? {
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: 1, y: -1)
        context.interpolationQuality = .high
        body(context)
        return context.makeImage()
    }

    // MARK: Squares

    /// All 64 squares. Light and dark are drawn once and copied. The pattern is the same from both sides.
    /// `lines`: where the columns and rows begin, in pixels, and the end of the last one.
    static func squares(_ palette: BoardPalette, lines: [Int], scale: CGFloat, dark: Bool, highContrast: Bool) -> CGImage? {
        guard lines.count == 9, let full = lines.last, full > 0 else { return nil }
        return cached("squares \(palette.key) \(lines) \(scale) \(dark) \(highContrast)") {
            var kinds: [String: CGImage] = [:]
            return draw(width: full, height: full) { context in
                context.interpolationQuality = .none
                for square in Square.all {
                    let (column, row) = square.displayPosition(.white)
                    let box = CGRect(
                        x: lines[column], y: lines[row], width: lines[column + 1] - lines[column], height: lines[row + 1] - lines[row])
                    let kind = "\(square.isLight) \(box.width) \(box.height)"
                    let image =
                        kinds[kind]
                        ?? self.square(palette, isLight: square.isLight, size: box.size, scale: scale, dark: dark, highContrast: highContrast)
                    kinds[kind] = image
                    if let image { context.drawUpright(image, in: box) }
                }
            }
        }
    }

    private static func square(
        _ palette: BoardPalette, isLight: Bool, size: CGSize, scale: CGFloat, dark: Bool, highContrast: Bool
    ) -> CGImage? {
        draw(width: Int(size.width), height: Int(size.height)) { context in
            let box = CGRect(origin: .zero, size: size)
            switch palette.squares {
            case .flat(let light, let other):
                context.setFillColor((isLight ? light : other).resolve(dark: dark, highContrast: highContrast).cgColor)
                context.fill(box)
            case .bevelled(let theme, let dims):
                let colors = isLight ? theme.lightSquare : theme.darkSquare
                if let gradient = CGGradient(
                    colorsSpace: nil, colors: [colors.edge.cgColor, colors.centre.cgColor, colors.edge.cgColor] as CFArray,
                    locations: [0, 0.5, 1])
                {
                    context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
                }
                for shadow in isLight ? RCBoardTokens.bevelLight : RCBoardTokens.bevelDark {
                    context.saveGState()
                    context.clip(to: box)
                    context.setShadow(
                        offset: CGSize(width: shadow.x * scale, height: -shadow.y * scale), blur: shadow.blur * scale,
                        color: shadow.color.cgColor)
                    // A frame around the square: only its shadow falls inside.
                    context.addRect(box.insetBy(dx: -box.width, dy: -box.height))
                    context.addRect(box)
                    context.setFillColor(CGColor(gray: 0, alpha: 1))
                    context.fillPath(using: .evenOdd)
                    context.restoreGState()
                }
                if dims, dark {
                    context.setFillColor(CGColor(gray: 0, alpha: 1 - RCBoardTokens.dimInDark))
                    context.fill(box)
                }
            }
        }
    }

    // MARK: Pieces

    /// A piece whose picture is `canvas` pixels wide, in the middle of a bitmap that has room for its shadow.
    static func piece(_ piece: RCPiece, canvas: Int, shadow: RCPieceShadow?, scale: CGFloat) -> CGImage? {
        cached("piece \(piece.rawValue) \(canvas) \(scale) \(shadow.map { "\($0.y) \($0.sigma) \($0.color.alpha)" } ?? "flat")") {
            guard let master = AssetPictures.bitmap(piece.assetName) else { return nil }
            let room = shadow.map { Int((($0.sigma * 3 + $0.y) * scale).rounded(.up)) } ?? 0
            return draw(width: canvas + 2 * room, height: canvas + 2 * room) { context in
                if let shadow {
                    // Core Graphics takes twice the standard deviation, and its offsets ignore the flipped axis.
                    context.setShadow(
                        offset: CGSize(width: 0, height: -shadow.y * scale), blur: shadow.sigma * 2 * scale,
                        color: shadow.color.cgColor)
                }
                context.drawUpright(master, in: CGRect(x: room, y: room, width: canvas, height: canvas))
            }
        }
    }

    // MARK: Small marks

    /// The red glow under a king in check, as wide as the square.
    static func checkGlow(side: Int) -> CGImage? {
        cached("glow \(side)") {
            let colors = RCBoardTokens.checkGlow.stops.map { $0.color.resolve(in: EnvironmentValues()).cgColor }
            let stops = RCBoardTokens.checkGlow.stops.map(\.location)
            guard let gradient = CGGradient(colorsSpace: nil, colors: colors as CFArray, locations: stops) else { return nil }
            return draw(width: side, height: side) { context in
                let centre = CGPoint(x: CGFloat(side) / 2, y: CGFloat(side) / 2)
                // CSS "farthest corner".
                context.drawRadialGradient(
                    gradient, startCenter: centre, startRadius: 0, endCenter: centre, endRadius: hypot(centre.x, centre.y),
                    options: [])
            }
        }
    }

    /// One letter of the coordinates, in a box one em high, as CSS sets it with a line height of 1.
    static func letter(_ text: String, size: CGFloat, color: RCColorValue, scale: CGFloat) -> CGImage? {
        cached("letter \(text) \(size) \(scale) \(color.rgb) \(color.alpha)") {
            RCFonts.register()
            let font = CTFontCreateWithName(RCBoardTokens.coordinateFontName as CFString, size * scale, nil)
            let line = CTLineCreateWithAttributedString(
                NSAttributedString(
                    string: text,
                    attributes: [
                        NSAttributedString.Key(kCTFontAttributeName as String): font,
                        NSAttributedString.Key(kCTForegroundColorAttributeName as String): color.cgColor,
                    ]))
            var ascent: CGFloat = 0
            var descent: CGFloat = 0
            let width = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
            let height = (size * scale).rounded(.up)
            return draw(width: Int(width.rounded(.up)), height: Int(height)) { context in
                context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
                context.textPosition = CGPoint(x: 0, y: (height + ascent - descent) / 2)
                CTLineDraw(line, context)
            }
        }
    }

    static func badge(_ badge: BoardBadge, on square: Square, in placement: BoardPlacement, side: Int, scale: CGFloat) -> CGImage? {
        if let name = BadgePlace.assetName(badge, on: square, in: placement) {
            return cached("badge \(name) \(side)") { AssetPictures.vector(name, side: side) }
        }
        guard case .grade(let grade) = badge else { return nil }
        return cached("badge \(grade.rawValue) \(side) \(scale)") {
            let renderer = ImageRenderer(content: RCGradeBadge(grade, size: CGFloat(side) / scale))
            renderer.scale = scale
            return renderer.cgImage
        }
    }
}

extension CGContext {
    /// Draws an image the right way up in a context whose origin is at the top left.
    func drawUpright(_ image: CGImage, in box: CGRect) {
        saveGState()
        translateBy(x: box.minX, y: box.maxY)
        scaleBy(x: 1, y: -1)
        draw(image, in: CGRect(origin: .zero, size: box.size))
        restoreGState()
    }
}

/// The colours that a `BoardLook` and a `BoardStyle` give.
struct BoardPalette: Hashable {
    enum Squares: Hashable {
        case bevelled(RCBoardTheme, dims: Bool)
        case flat(light: RCDynamicColor, dark: RCDynamicColor)
    }

    let key: String
    let squares: Squares
    let lastMoveOnLight, lastMoveOnDark: RCDynamicColor
    let coordinateOnLight, coordinateOnDark: RCDynamicColor
    let selection: RCDynamicColor
    let selectionRing: RCDynamicColor?
    let pieceScale: CGFloat
    let shadows: Bool

    init(_ look: BoardLook, _ style: BoardStyle) {
        switch look {
        case .live:
            let theme = style.theme.theme
            key = "\(theme.id.rawValue) \(style.dimsInDark)"
            squares = .bevelled(theme, dims: style.dimsInDark)
            (lastMoveOnLight, lastMoveOnDark) = (theme.lastMoveOnLight, theme.lastMoveOnDark)
            coordinateOnLight = RCDynamicColor(light: theme.coordinateOnLight, dark: theme.coordinateOnLight)
            coordinateOnDark = RCDynamicColor(light: theme.coordinateOnDark, dark: theme.coordinateOnDark)
            (selection, selectionRing) = (RCBoardTokens.selection, RCBoardTokens.selectionRing)
            pieceScale = style.largePieces ? RCBoardTokens.pieceScaleLarge : RCBoardTokens.pieceScale
            shadows = style.pieceShadows
        case .lesson, .mini:
            key = "paper"
            squares = .flat(light: RCBoardTokens.miniLight, dark: RCBoardTokens.miniDark)
            (lastMoveOnLight, lastMoveOnDark) = (RCBoardTokens.miniLastMove, RCBoardTokens.miniLastMove)
            (coordinateOnLight, coordinateOnDark) = (RCBoardTokens.lessonCoordOnLight, RCBoardTokens.lessonCoordOnDark)
            (selection, selectionRing) = (RCBoardTokens.lessonSelection, nil)
            pieceScale = look == .mini ? RCBoardTokens.pieceScaleMini : RCBoardTokens.pieceScale
            shadows = look == .lesson && style.pieceShadows
        }
    }
}
