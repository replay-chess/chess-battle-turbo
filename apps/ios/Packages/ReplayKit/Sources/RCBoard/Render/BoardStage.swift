import QuartzCore
import RCChess
import RCDesign

/// What the view around the board gives it.
struct BoardSurroundings: Hashable {
    var size: CGSize = .zero
    var scale: CGFloat = 1
    var isDark = false
    var highContrast = false
    var reduceMotion = false
}

/// What the person's own touches add to the picture.
struct BoardOverlay: Hashable {
    var selection: Square?
    var targets: [Square] = []
    /// The target that waits for the second tap.
    var confirming: Square?
    var drawing = BoardDrawing()
    var focus: Square?
}

/// Where the board stands in its view: squares of whole pixels, the rest shared by both sides.
struct BoardLayout: Hashable {
    /// The 64 squares.
    var frame = CGRect.zero
    /// Of the smallest square. Pieces, dots and badges have sizes from it, so they are the same on every square.
    var side: CGFloat = 0
    /// Where the columns and the rows begin, and where the last one ends. A width that eight does not divide is shared out:
    /// some squares are one pixel wider, and the board reaches both edges of the screen.
    var lines = [CGFloat](repeating: 0, count: 9)

    init() {}

    init(size: CGSize, scale: CGFloat, look: BoardLook, style: BoardStyle) {
        let room = look != .mini && style.coordinates == .outside ? RCBoardTokens.coordinateOutsideMargin : 0
        let width = min(size.width, size.height) - 2 * room
        side = max(0, RCBoardTokens.squareSide(boardWidth: width, displayScale: scale))
        // On a small board one pixel more would show; there the rest is a margin.
        let pixels = side <= 0 ? 0 : look == .mini ? side * 8 * scale : (width * scale).rounded(.down)
        lines = (0...8).map { (pixels * CGFloat($0) / 8).rounded() / scale }
        let full = pixels / scale
        func start(_ length: CGFloat) -> CGFloat { ((length - full) / 2 * scale).rounded(.down) / scale }
        frame = CGRect(x: start(size.width), y: start(size.height), width: full, height: full)
    }

    func box(_ square: Square, orientation: Side) -> CGRect {
        let (column, row) = square.displayPosition(orientation)
        return CGRect(x: lines[column], y: lines[row], width: lines[column + 1] - lines[column], height: lines[row + 1] - lines[row])
    }

    /// The point where a piece stands. On a wider square it is half a pixel beside the middle, so that its picture stays on
    /// whole pixels.
    func centre(_ square: Square, orientation: Side) -> CGPoint {
        let box = box(square, orientation: orientation)
        return CGPoint(x: box.minX + side / 2, y: box.minY + side / 2)
    }
}

/// The board as Core Animation layers. Nothing here runs per frame: slides are played by the render server, and a drag
/// moves one layer. That is what keeps it at 120 fps while the rest of the app is busy.
@MainActor
final class BoardStage {
    let root = CALayer()

    private(set) var model = BoardModel(fen: "")
    private(set) var style = BoardStyle()
    private(set) var look = BoardLook.live
    private(set) var surroundings = BoardSurroundings()
    private(set) var overlay = BoardOverlay()
    private(set) var placement = BoardPlacement(fen: "")

    private let board = CALayer()
    private let squares = CALayer()
    private let marks = CALayer()
    private let coordinates = CALayer()
    private let pieces = CALayer()
    private let ghosts = CALayer()
    private let arrows = CALayer()
    private let badges = CALayer()
    private let border = CALayer()
    private let focus = CALayer()
    private let drag = CALayer()

    private var placed: [PlacedPiece] = []
    private var pieceLayers: [String: CALayer] = [:]
    private var generation = 0
    private var palette = BoardPalette(.live, BoardStyle())

    private struct Lift {
        let id: String
        let layer: CALayer
        let halo: CALayer
        let target: CALayer
        var over: Square?
    }
    private var lift: Lift?
    /// A piece that the person put on a square, before the position says so.
    private var landed: BoardMove?

    init() {
        for layer in [squares, marks, coordinates, pieces, ghosts, arrows, badges, border, focus, drag] { board.addSublayer(layer) }
        root.addSublayer(board)
        root.masksToBounds = false
        // The lifted piece and shadows may leave the board; nothing else does.
        #if os(macOS)
        root.isGeometryFlipped = true
        #endif
    }

    // MARK: Geometry

    private(set) var layout = BoardLayout()
    private var side: CGFloat { layout.side }
    private var pixels: Int { Int((side * surroundings.scale).rounded()) }

    /// The square under a point of the view.
    func square(at point: CGPoint) -> Square? {
        guard side > 0 else { return nil }
        let frame = board.frame
        return Square(
            at: CGPoint(x: (point.x - frame.minX) / frame.width, y: (point.y - frame.minY) / frame.height),
            orientation: model.orientation)
    }

    /// Where a square is in the view.
    func frame(of square: Square) -> CGRect { box(square).offsetBy(dx: board.frame.minX, dy: board.frame.minY) }

    private func box(_ square: Square) -> CGRect {
        layout.box(square, orientation: model.orientation)
    }

    private func centre(_ square: Square) -> CGPoint { layout.centre(square, orientation: model.orientation) }
    private var width: CGFloat { layout.frame.width }

    // MARK: Updates

    func update(model next: BoardModel, style: BoardStyle, look: BoardLook, overlay: BoardOverlay, surroundings now: BoardSurroundings) {
        let was = (model: model, style: self.style, look: self.look, overlay: self.overlay, surroundings: surroundings)
        let isFirst = side == 0
        let restyled = was.style != style || was.look != look || was.surroundings != now
        guard isFirst || restyled || was.model != next || was.overlay != overlay else { return }
        model = next
        self.style = style
        self.look = look
        self.overlay = overlay
        surroundings = now

        withoutAnimations {
            if isFirst || restyled || was.model.orientation != next.orientation {
                palette = BoardPalette(look, style)
                layoutBoard()
                drawCoordinates()
            }
            root.opacity = next.isDimmed ? Float(RCOpacity.boardLocked) : 1
            let moved = was.model.fen != next.fen
            if moved { placement = BoardPlacement(fen: next.fen) }
            if moved || isFirst || restyled || was.model.orientation != next.orientation {
                let settles = isFirst || restyled || was.model.orientation != next.orientation
                placePieces(settles: settles, hint: next.lastMove ?? was.model.lastMove)
            }
            drawMarks(checkIsNew: next.check != nil && (was.model.check != next.check || moved))
            drawGhosts()
            drawArrows()
            if restyled || was.model.badges != next.badges || was.model.orientation != next.orientation || moved || isFirst { drawBadges() }
            drawFocus()
        }
    }

    private func layoutBoard() {
        let scale = surroundings.scale
        layout = BoardLayout(size: surroundings.size, scale: scale, look: look, style: style)
        root.frame = CGRect(origin: .zero, size: surroundings.size)
        board.frame = layout.frame
        for layer in [squares, marks, coordinates, pieces, ghosts, arrows, badges, border, focus, drag] { layer.frame = board.bounds }

        squares.contents = BoardBitmaps.squares(
            palette, lines: layout.lines.map { Int(($0 * scale).rounded()) }, scale: scale, dark: surroundings.isDark, highContrast: surroundings.highContrast)
        squares.contentsScale = scale
        squares.magnificationFilter = .nearest
        if look == .live {
            border.borderWidth = RCStroke.hairline
            border.borderColor = resolve(RCBoardTokens.boardBorder)
            let shadow = RCShadow.board
            squares.shadowPath = CGPath(rect: board.bounds, transform: nil)
            squares.shadowColor = CGColor(gray: 0, alpha: 1)
            squares.shadowOpacity = Float(surroundings.isDark ? shadow.dark : shadow.light)
            squares.shadowRadius = shadow.radius
            squares.shadowOffset = CGSize(width: 0, height: shadow.y)
        } else {
            border.borderWidth = 0
            squares.shadowOpacity = 0
        }
    }

    private func drawCoordinates() {
        coordinates.sublayers = nil
        guard look != .mini, style.coordinates != .off, side > 0 else { return }
        let lines = layout.lines
        let size = RCBoardTokens.coordinateSize(width)
        let inset = width * RCBoardTokens.coordinateInset
        for i in 0..<8 {
            guard let left = Square(column: 0, row: i, orientation: model.orientation),
                let bottom = Square(column: i, row: 7, orientation: model.orientation)
            else { continue }
            if style.coordinates == .outside {
                let soft = RCColor.Values.textSoft.resolve(dark: surroundings.isDark, highContrast: surroundings.highContrast)
                addLetter(String(left.rank + 1), soft, size) { box in
                    CGPoint(
                        x: -size * (RCBoardTokens.coordinateOutsideRankEm - 1) - box.width,
                        y: (lines[i] + lines[i + 1] - box.height) / 2)
                }
                addLetter(bottom.fileLetter, soft, size) { box in
                    CGPoint(x: (lines[i] + lines[i + 1] - box.width) / 2, y: width + size * (RCBoardTokens.coordinateOutsideFileEm - 1))
                }
            } else {
                addLetter(String(left.rank + 1), color(onLight: left.isLight), size) { _ in
                    CGPoint(x: inset, y: lines[i] + inset)
                }
                addLetter(bottom.fileLetter, color(onLight: bottom.isLight), size) { box in
                    CGPoint(x: lines[i + 1] - inset - box.width, y: width - inset - box.height)
                }
            }
        }
    }

    private func color(onLight: Bool) -> RCColorValue {
        (onLight ? palette.coordinateOnLight : palette.coordinateOnDark)
            .resolve(dark: surroundings.isDark, highContrast: surroundings.highContrast)
    }

    private func addLetter(_ text: String, _ color: RCColorValue, _ size: CGFloat, at place: (CGSize) -> CGPoint) {
        guard let image = BoardBitmaps.letter(text, size: size, color: color, scale: surroundings.scale) else { return }
        let box = CGSize(width: CGFloat(image.width) / surroundings.scale, height: CGFloat(image.height) / surroundings.scale)
        coordinates.addSublayer(picture(image, at: place(box)))
    }

    // MARK: Pieces

    /// The picture's width in pixels, odd when the square is odd, so that it stands exactly in the middle.
    private func canvas(_ share: CGFloat) -> Int {
        let wanted = Int((CGFloat(pixels) * share).rounded())
        return wanted % 2 == pixels % 2 ? wanted : wanted - 1
    }

    private func shadow(of piece: Piece) -> RCPieceShadow? {
        palette.shadows ? (piece.side == .white ? RCBoardTokens.whitePieceShadow : RCBoardTokens.blackPieceShadow) : nil
    }

    private func bitmap(_ piece: Piece) -> CGImage? {
        BoardBitmaps.piece(
            piece.picture, canvas: canvas(palette.pieceScale), shadow: shadow(of: piece), scale: surroundings.scale)
    }

    private func show(_ piece: Piece, in layer: CALayer) {
        guard let image = bitmap(piece) else { return }
        layer.contents = image
        layer.contentsScale = surroundings.scale
        layer.bounds = CGRect(
            x: 0, y: 0, width: CGFloat(image.width) / surroundings.scale, height: CGFloat(image.height) / surroundings.scale)
    }

    /// `settles`: nothing slides, everything is drawn again at its place.
    private func placePieces(settles: Bool, hint: BoardMove?) {
        generation += 1
        let landing = landed
        landed = nil
        let diff = PieceDiff(from: placed, to: placement, move: hint, generation: generation)
        placed = diff.pieces

        let slide = settles ? nil : slideToken
        for gone in diff.removed {
            guard let layer = pieceLayers.removeValue(forKey: gone.id) else { continue }
            if lift?.id == gone.id { endLift() }
            guard slide != nil, !layer.isHidden else {
                layer.removeFromSuperlayer()
                continue
            }
            layer.zPosition = -1
            fadeAndRemove(layer)
        }

        for piece in diff.pieces {
            let target = centre(piece.square)
            if let layer = pieceLayers[piece.id] {
                if settles || piece.fromPiece != nil { show(piece.piece, in: layer) }
                if settles { layer.removeAllAnimations() }
                guard piece.from != nil || settles || layer.position != target else { continue }
                let start = layer.presentation()?.position ?? layer.position
                let stands = landing?.to == piece.square && layer.position == target && layer.animation(forKey: "slide") == nil
                layer.position = target
                layer.zPosition = 0
                if let slide, !stands, !layer.isHidden, piece.from != nil || start != target {
                    layer.zPosition = 1
                    animate(layer, from: start, to: target, with: slide, showing: piece.fromPiece)
                }
            } else {
                let layer = CALayer()
                show(piece.piece, in: layer)
                layer.position = target
                pieces.addSublayer(layer)
                pieceLayers[piece.id] = layer
            }
        }
    }

    private var slideToken: RCMotionToken? {
        guard !surroundings.reduceMotion else { return nil }
        switch (model.transition, style.slide) {
        case (.none, _), (_, .off): return nil
        case (.review, .normal): return RCMotion.pieceSlideReview
        case (_, .fast): return RCMotion.pieceSlideFast
        case (.normal, .normal): return RCMotion.pieceSlide
        }
    }

    /// `showing`: the pawn of a promotion, until it arrives.
    private func animate(_ layer: CALayer, from: CGPoint, to: CGPoint, with token: RCMotionToken, showing before: Piece? = nil) {
        let slide = CABasicAnimation(keyPath: "position")
        slide.fromValue = from
        slide.toValue = to
        play(slide, token, on: layer, key: "slide")
        if let before, let pawn = bitmap(before), let after = layer.contents {
            let swap = CAKeyframeAnimation(keyPath: "contents")
            swap.values = [pawn, after]
            swap.keyTimes = [0, 1, 1]
            swap.calculationMode = .discrete
            play(swap, token, on: layer, key: "swap")
        }
    }

    private func play(_ animation: CAAnimation, _ token: RCMotionToken, on layer: CALayer, key: String) {
        animation.duration = token.duration
        if animation is CABasicAnimation { animation.timingFunction = token.curve.timingFunction }
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        layer.add(animation, forKey: key)
    }

    private func fadeAndRemove(_ layer: CALayer) {
        layer.opacity = 0
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 1
        fade.toValue = 0
        CATransaction.begin()
        CATransaction.setCompletionBlock { MainActor.assumeIsolated { layer.removeFromSuperlayer() } }
        play(fade, RCMotion.captureFade, on: layer, key: "fade")
        CATransaction.commit()
    }

    /// Ends every slide at once, at its end.
    func settle() {
        withoutAnimations { pieceLayers.values.forEach { $0.removeAllAnimations() } }
    }

    var isSliding: Bool { pieceLayers.values.contains { $0.animation(forKey: "slide") != nil } }

    // MARK: Marks

    private func drawMarks(checkIsNew: Bool) {
        marks.sublayers = nil
        guard side > 0 else { return }
        if style.showsLastMove, let move = model.lastMove {
            for square in Set([move.from, move.to]) {
                fill(square, square.isLight ? palette.lastMoveOnLight : palette.lastMoveOnDark)
            }
        }
        for (square, highlight) in model.highlights.merging(overlay.drawing.marks, uniquingKeysWith: { $1 }) {
            fill(square, highlight.value)
        }
        if let square = overlay.selection {
            fill(square, palette.selection)
            if let color = palette.selectionRing { ring(square, resolve(color)) }
        }
        for square in Set(model.premoves.flatMap { [$0.from, $0.to] }) { fill(square, RCBoardTokens.premove) }
        if let square = model.check, let image = BoardBitmaps.checkGlow(side: pixels) {
            let glow = picture(image, at: .zero)
            glow.frame = box(square)
            glow.opacity = 0.85
            marks.addSublayer(glow)
            if checkIsNew, !surroundings.reduceMotion {
                let flash = CAKeyframeAnimation(keyPath: "opacity")
                flash.values = [RCMotion.checkGlow.fromOpacity, 1, 0.85]
                flash.timingFunctions = Array(repeating: RCMotion.checkGlow.curve.timingFunction, count: 2)
                play(flash, RCMotion.checkGlow, on: glow, key: "flash")
            }
        }
        for (square, color) in model.rings { ring(square, color.cgColor) }
        if let square = overlay.confirming { ring(square, resolve(RCBoardTokens.selectionRing)) }
        if style.showsLegalMoves {
            for square in overlay.targets where square != overlay.confirming {
                if placement[square] == nil { dot(square) } else { capture(square) }
            }
        }
    }

    private func fill(_ square: Square, _ color: RCDynamicColor) {
        let layer = CALayer()
        layer.frame = box(square)
        layer.backgroundColor = resolve(color)
        marks.addSublayer(layer)
    }

    private func ring(_ square: Square, _ color: CGColor, in parent: CALayer? = nil, inset: CGFloat = 0, width: CGFloat = RCBoardTokens.ring) {
        let layer = CALayer()
        layer.frame = box(square).insetBy(dx: inset, dy: inset)
        layer.borderWidth = width
        layer.borderColor = color
        (parent ?? marks).addSublayer(layer)
    }

    private func dot(_ square: Square) {
        // As even or odd in pixels as the square, so the circle stands exactly in the middle.
        var size = Int((RCBoardTokens.legalDot(width) * surroundings.scale).rounded())
        if size % 2 != pixels % 2 { size += 1 }
        let across = CGFloat(size) / surroundings.scale
        let layer = CALayer()
        layer.bounds = CGRect(x: 0, y: 0, width: across, height: across)
        layer.position = centre(square)
        layer.cornerRadius = across / 2
        layer.backgroundColor = resolve(square.isLight ? RCBoardTokens.legalDotOnLight : RCBoardTokens.legalDotOnDark)
        marks.addSublayer(layer)
    }

    /// The four triangles of a capture, for a square at the origin.
    private func captureCorners(_ box: CGSize) -> CGPath {
        let leg = side * RCBoardTokens.captureCorner
        let path = CGMutablePath()
        for (x, y) in [(CGFloat(0), CGFloat(0)), (box.width, 0), (0, box.height), (box.width, box.height)] {
            let (dx, dy) = (x == 0 ? leg : -leg, y == 0 ? leg : -leg)
            path.addLines(between: [CGPoint(x: x, y: y), CGPoint(x: x + dx, y: y), CGPoint(x: x, y: y + dy)])
            path.closeSubpath()
        }
        return path
    }

    private func capture(_ square: Square) {
        let layer = CAShapeLayer()
        layer.frame = box(square)
        layer.contentsScale = surroundings.scale
        layer.path = captureCorners(layer.bounds.size)
        layer.fillColor = resolve(RCBoardTokens.legalCapture)
        marks.addSublayer(layer)
    }

    // MARK: Above the pieces

    private func drawGhosts() {
        ghosts.sublayers = nil
        guard side > 0 else { return }
        for ghost in model.ghosts {
            let layer = CALayer()
            layer.frame = box(ghost.square)
            if let image = BoardBitmaps.piece(
                ghost.piece.picture, canvas: canvas(RCBoardTokens.ghostScale), shadow: nil, scale: surroundings.scale)
            {
                let width = CGFloat(image.width) / surroundings.scale
                let piece = picture(image, at: CGPoint(x: (side - width) / 2, y: (side - width) / 2))
                piece.opacity = Float(RCBoardTokens.ghostOpacity)
                layer.addSublayer(piece)
            }
            let line = RCBoardTokens.ghostOutline
            let inset = RCBoardTokens.ghostOutlineInset + line / 2
            let outline = CAShapeLayer()
            outline.frame = layer.bounds
            outline.contentsScale = surroundings.scale
            outline.path = CGPath(rect: outline.bounds.insetBy(dx: inset, dy: inset), transform: nil)
            outline.fillColor = nil
            outline.strokeColor = resolve(RCBoardTokens.premoveOutline)
            outline.lineWidth = line
            // A whole number of dashes on each side, with a full corner at each end.
            let length = side - 2 * inset
            let period = length / max(1, (length / (line * 4)).rounded())
            outline.lineDashPattern = [NSNumber(value: Double(period / 2)), NSNumber(value: Double(period / 2))]
            outline.lineDashPhase = period / 4
            layer.addSublayer(outline)
            ghosts.addSublayer(layer)
        }
    }

    private func drawArrows() {
        arrows.sublayers = nil
        guard side > 0 else { return }
        let zoom = width / RCBoardTokens.arrowSpace
        for arrow in model.arrows + overlay.drawing.arrows where arrow.from != arrow.to {
            let shape = ArrowShape(arrow, orientation: model.orientation)
            let colors = arrow.paint.colors(dark: surroundings.isDark, highContrast: surroundings.highContrast)
            for (path, color) in [(shape.shaft, colors.shaft), (shape.head, colors.head)] {
                var transform = CGAffineTransform(scaleX: zoom, y: zoom)
                let layer = CAShapeLayer()
                layer.frame = arrows.bounds
                layer.contentsScale = surroundings.scale
                layer.path = path.copy(using: &transform)
                layer.fillColor = color.cgColor
                arrows.addSublayer(layer)
            }
        }
    }

    private func drawBadges() {
        badges.sublayers = nil
        guard side > 0 else { return }
        let scale = surroundings.scale
        let size = Int((side * RCBoardTokens.badge * scale).rounded())
        for (square, badge) in model.badges {
            guard let image = BoardBitmaps.badge(badge, on: square, in: placement, side: size, scale: scale) else { continue }
            let origin = BadgePlace.origin(of: square, orientation: model.orientation, board: width)
            badges.addSublayer(
                picture(image, at: CGPoint(x: (origin.x * scale).rounded() / scale, y: (origin.y * scale).rounded() / scale)))
        }
    }

    private func drawFocus() {
        focus.sublayers = nil
        guard side > 0, let square = overlay.focus else { return }
        let width = RCBoardTokens.focusRing
        ring(square, resolve(RCBoardTokens.focusOuter), in: focus, width: width)
        ring(square, resolve(RCBoardTokens.focusInner), in: focus, inset: width, width: width)
    }

    // MARK: A piece in the hand

    var isLifting: Bool { lift != nil }

    /// Takes the piece off its square and puts it above the finger.
    func beginLift(_ square: Square, at point: CGPoint) {
        endLift()
        guard let piece = placed.first(where: { $0.square == square }), let home = pieceLayers[piece.id] else { return }
        let scale = surroundings.scale
        let canvas = Int((CGFloat(self.canvas(palette.pieceScale)) * RCBoardTokens.dragScale).rounded())
        guard
            let image = BoardBitmaps.piece(
                piece.piece.picture, canvas: canvas, shadow: palette.shadows ? RCBoardTokens.liftedShadow : nil, scale: scale)
        else { return }
        withoutAnimations {
            home.removeAllAnimations()
            home.isHidden = true
            let target = CALayer()
            target.bounds = CGRect(x: 0, y: 0, width: side, height: side)
            target.borderWidth = RCBoardTokens.ring
            target.borderColor = resolve(RCBoardTokens.dropTarget)
            target.isHidden = true
            marks.addSublayer(target)
            let halo = CALayer()
            let width = side * RCBoardTokens.dragHalo
            halo.bounds = CGRect(x: 0, y: 0, width: width, height: width)
            halo.cornerRadius = width / 2
            halo.backgroundColor = resolve(RCBoardTokens.dropHalo)
            pieces.insertSublayer(halo, at: 0)
            let layer = picture(image, at: .zero)
            drag.addSublayer(layer)
            lift = Lift(id: piece.id, layer: layer, halo: halo, target: target)
            moveLift(to: point)
            if !surroundings.reduceMotion {
                let grow = CABasicAnimation(keyPath: "transform.scale")
                grow.fromValue = 1 / RCBoardTokens.dragScale
                grow.toValue = 1
                play(grow, RCMotion.dragLift, on: layer, key: "grow")
            }
        }
    }

    /// Called for each touch event: moves two layers, nothing else.
    func moveLift(to point: CGPoint) {
        guard var lift else { return }
        let finger = CGPoint(x: point.x - board.frame.minX, y: point.y - board.frame.minY)
        let over = square(at: point)
        withoutAnimations {
            lift.layer.position = CGPoint(x: finger.x, y: finger.y - side * RCBoardTokens.dragLiftUp)
            lift.halo.position = finger
            if over != lift.over {
                let isHome = over.map { square in placed.contains { $0.id == lift.id && $0.square == square } } ?? true
                lift.target.isHidden = isHome
                if let over { lift.target.position = centre(over) }
                lift.over = over
            }
        }
        self.lift = lift
    }

    /// Puts the piece down on `square` without a slide, or back on its own square.
    func endLift(on square: Square? = nil) {
        guard let lift else { return }
        self.lift = nil
        withoutAnimations {
            lift.halo.removeFromSuperlayer()
            lift.target.removeFromSuperlayer()
            lift.layer.removeFromSuperlayer()
            guard let home = pieceLayers[lift.id], let piece = placed.first(where: { $0.id == lift.id }) else { return }
            home.isHidden = false
            if let square {
                home.position = centre(square)
                home.zPosition = 1
                landed = BoardMove(from: piece.square, to: square)
            } else if !surroundings.reduceMotion, style.slide != .off {
                home.zPosition = 1
                animate(home, from: lift.layer.position, to: home.position, with: RCMotion.pieceSlideFast)
            }
        }
    }

    /// A move that the person made did not change the position: its piece goes home.
    func returnLanded() {
        guard let move = landed else { return }
        landed = nil
        guard let piece = placed.first(where: { $0.square == move.from }), let layer = pieceLayers[piece.id] else { return }
        withoutAnimations {
            let start = layer.position
            layer.position = centre(piece.square)
            if !surroundings.reduceMotion, style.slide != .off {
                animate(layer, from: start, to: layer.position, with: RCMotion.pieceSlideFast)
            }
        }
    }

    /// An illegal target: the piece shakes, or its square gets a red frame when motion is reduced.
    func shake(_ square: Square) {
        guard let piece = placed.first(where: { $0.square == square }), let layer = pieceLayers[piece.id] else { return }
        let token = RCMotion.illegalShake
        if surroundings.reduceMotion {
            let frame = CALayer()
            frame.frame = box(square)
            frame.borderWidth = RCBoardTokens.ring
            frame.borderColor = resolve(RCColor.Values.bad)
            frame.opacity = 0
            withoutAnimations { pieces.addSublayer(frame) }
            let hold = CABasicAnimation(keyPath: "opacity")
            hold.fromValue = 1
            hold.toValue = 1
            hold.duration = token.duration * Double(token.repeats)
            CATransaction.begin()
            CATransaction.setCompletionBlock { MainActor.assumeIsolated { frame.removeFromSuperlayer() } }
            frame.add(hold, forKey: "hold")
            CATransaction.commit()
        } else {
            let shake = CAKeyframeAnimation(keyPath: "position.x")
            shake.values = [0, -token.fromX, token.fromX, -token.fromX, token.fromX, 0]
            shake.timingFunctions = Array(repeating: token.curve.timingFunction, count: 5)
            shake.isAdditive = true
            shake.repeatCount = Float(token.repeats)
            layer.zPosition = 1
            play(shake, token, on: layer, key: "shake")
        }
    }

    // MARK: Helpers

    private func resolve(_ color: RCDynamicColor) -> CGColor {
        color.resolve(dark: surroundings.isDark, highContrast: surroundings.highContrast).cgColor
    }

    private func picture(_ image: CGImage, at origin: CGPoint) -> CALayer {
        let layer = CALayer()
        layer.contents = image
        layer.contentsScale = surroundings.scale
        layer.frame = CGRect(
            x: origin.x, y: origin.y, width: CGFloat(image.width) / surroundings.scale,
            height: CGFloat(image.height) / surroundings.scale)
        return layer
    }

    private func withoutAnimations(_ body: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        body()
        CATransaction.commit()
    }
}

extension RCCurve {
    var timingFunction: CAMediaTimingFunction {
        CAMediaTimingFunction(controlPoints: Float(x1), Float(y1), Float(x2), Float(y2))
    }
}
