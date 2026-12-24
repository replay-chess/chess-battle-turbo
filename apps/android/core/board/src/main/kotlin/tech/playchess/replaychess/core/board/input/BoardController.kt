package tech.playchess.replaychess.core.board.input

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardPoint
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.board.model.squareAtPoint
import tech.playchess.replaychess.core.board.model.step
import tech.playchess.replaychess.core.board.render.PieceStage
import tech.playchess.replaychess.core.board.render.PieceStage.Companion.seenFrom
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcMotionToken

/**
 * Turns touches, keys and TalkBack into [BoardEvent]s and keeps what is selected, `useBoardInput.ts` of the web. Everything
 * that changes during a touch is state that only drawing reads.
 */
internal class BoardController(private val scope: CoroutineScope) {
    data class Promotion(val from: Square, val to: Square, val side: Side, val mode: Mode)

    /** A piece above the finger. [id]: its piece on the stage; null for a move ahead of a move ahead. */
    data class Hand(val from: Square, val piece: Piece, val id: String?)

    var onEvent: (BoardEvent) -> Unit = {}
    var onHaptic: (RcHaptic) -> Unit = {}

    var model by mutableStateOf(BoardModel(""))
        private set
    private var style by mutableStateOf(BoardStyle())
    private var reduceMotion = false
    private var isUpdated = false

    /** Of a square, in pixels. */
    var side by mutableIntStateOf(0)

    val stage = PieceStage(scope)
    val placement: Map<Square, Piece> by derivedStateOf { Fen.placement(model.fen) }
    private val logic by derivedStateOf { BoardLogic(placement, model.input, model.premoves) }

    private var picked by mutableStateOf<Selection?>(null)
    val selection: Selection? by derivedStateOf { logic.current(picked) }
    val targets: List<Square> by derivedStateOf { logic.targets(picked) }

    /** The target that waits for the second tap. */
    var confirming by mutableStateOf<Square?>(null)
        private set
    var promotion by mutableStateOf<Promotion?>(null)
        private set
    var hand by mutableStateOf<Hand?>(null)
        private set

    /** Where a waiting move already shows its piece: the one that stands there now is not drawn below it. */
    val coveredSquares: Set<Square> by derivedStateOf { model.ghosts.mapTo(mutableSetOf()) { it.square } - setOfNotNull(hand?.from) }

    /** The finger, in pixels of the board. */
    var finger by mutableStateOf(Offset.Zero)
        private set
    var over by mutableStateOf<Square?>(null)
        private set
    var handScale by mutableFloatStateOf(1f)
        private set

    var drawnArrows by mutableStateOf(emptyList<BoardArrow>())
        private set
    var drawnMarks by mutableStateOf(emptyMap<Square, RcHighlight>())
        private set
    var preview by mutableStateOf<BoardArrow?>(null)
        private set

    /** Where the keyboard is. */
    var focus by mutableStateOf<Square?>(null)
        private set

    /** The piece that shakes, and how far through. */
    var shaking by mutableStateOf<Square?>(null)
        private set
    private var shake by mutableFloatStateOf(0f)
    var checkGlow by mutableFloatStateOf(CHECK_REST)
        private set

    private var press: Press? = null
    private var landing: Job? = null
    private var lifting: Job? = null
    private var shakes: Job? = null
    private var glows: Job? = null

    // From the app

    fun update(model: BoardModel, style: BoardStyle, reduceMotion: Boolean) {
        val was = this.model
        val isFirst = !isUpdated
        isUpdated = true
        this.style = style
        this.reduceMotion = reduceMotion
        if (!isFirst && was == model) return
        val moved = isFirst || was.fen != model.fen
        this.model = model
        if (moved) {
            clearDrawings()
            confirming = null
            landing?.cancel()
            stage.show(model.fen, model.lastMove ?: was.lastMove, slide(model.transition))
        }
        if (was.orientation != model.orientation) stage.settle()
        if (model.check != null && (moved || was.check != model.check)) glow()
        // The piece is gone or the input is locked: whatever was in the hand goes back.
        if (hand != null && (selection == null || logic.pieces[hand?.from] != hand?.piece)) letGo()
        if (picked != null && selection == null) {
            picked = null
            confirming = null
        }
        promotion?.let { open ->
            if (logic.pieces[open.from] != Piece(open.side, PieceKind.PAWN) || logic.mode(open.from) == null) promotion = null
        }
    }

    private fun slide(transition: BoardTransition): RcMotionToken? = when {
        reduceMotion || transition == BoardTransition.None || style.slide == BoardStyle.Slide.Off -> null
        style.slide == BoardStyle.Slide.Fast -> RcMotion.pieceSlideFast
        transition == BoardTransition.Review -> RcMotion.pieceSlideReview
        else -> RcMotion.pieceSlide
    }

    private val slideBack: RcMotionToken?
        get() = RcMotion.pieceSlideFast.takeUnless { reduceMotion || style.slide == BoardStyle.Slide.Off }

    private fun glow() {
        glows?.cancel()
        if (reduceMotion) {
            checkGlow = CHECK_REST
            return
        }
        val token = RcMotion.checkGlow
        checkGlow = token.fromAlpha
        glows = scope.launch {
            val half = token.durationMillis / 2
            animate(token.fromAlpha, 1f, animationSpec = tween(half, easing = token.easing)) { value, _ -> checkGlow = value }
            animate(1f, CHECK_REST, animationSpec = tween(half, easing = token.easing)) { value, _ -> checkGlow = value }
        }
    }

    // Touch

    /** One finger on the board. */
    private class Press(val start: Offset, var kind: Kind, val square: Square?, val again: Boolean = false) {
        enum class Kind { Piece, Idle, Drawing, Done }

        var isDragging = false
    }

    /** What the gesture detector has to do with the finger that just landed. */
    enum class Grip {
        /** Nothing: the page may scroll. */
        None,

        /** The board took it. */
        Held,

        /** A long press may start an arrow; until then the page may scroll. */
        MayDraw,
    }

    fun squareAt(point: Offset): Square? {
        val width = side * 8f
        return if (width == 0f) null else squareAtPoint(point.x / width, point.y / width, model.orientation)
    }

    fun touchDown(at: Offset, isSecondary: Boolean = false, isMouse: Boolean = false): Grip {
        press = null
        if (promotion != null || model.input == BoardInput.None) return Grip.None
        focus = null
        val square = squareAt(at)
        if (isSecondary) return secondaryDown(square, at)
        if (square == null) return Grip.None
        val action = logic.tap(square, picked)
        if (action == Action.Deselect && selection?.square == square) {
            press = Press(at, Press.Kind.Piece, square, again = true)
            return Grip.Held
        }
        if (action is Action.Select) {
            clearDrawings()
            apply(action, square)
            press = Press(at, Press.Kind.Piece, square)
            return Grip.Held
        }
        if (action == Action.None || action == Action.Locked) {
            if (action == Action.Locked) apply(action, square)
            press = Press(at, Press.Kind.Idle, square)
            return if (canDraw) Grip.MayDraw else Grip.None
        }
        clearDrawings()
        tap(action, square, isMouse)
        press = Press(at, Press.Kind.Done, square)
        return Grip.Held
    }

    private val canDraw: Boolean get() = (model.input as? BoardInput.Locked)?.draws == true

    /** The right button of a mouse: cancels what is set, or draws an arrow. */
    private fun secondaryDown(square: Square?, at: Offset): Grip {
        if (model.premoves.isNotEmpty()) {
            cancelPremove()
            return Grip.Held
        }
        deselect()
        if (!canDraw || square == null) return Grip.None
        press = Press(at, Press.Kind.Idle, square)
        startDrawing()
        return Grip.Held
    }

    /** The finger stayed where it landed. */
    fun startDrawing() {
        val now = press?.takeIf { it.kind == Press.Kind.Idle } ?: return
        val square = now.square ?: return
        now.kind = Press.Kind.Drawing
        preview = BoardArrow(square, square, DRAWN)
        onHaptic(RcHaptic.ArrowStart)
    }

    fun touchMoved(to: Offset, slop: Float) {
        val now = press ?: return
        when (now.kind) {
            Press.Kind.Piece -> {
                if (!now.isDragging && (to - now.start).getDistance() > slop && style.moving != BoardStyle.Moving.Click) {
                    now.isDragging = lift(to, again = now.again)
                }
                if (now.isDragging) moveHand(to)
            }
            Press.Kind.Drawing -> {
                val square = squareAt(to)
                val from = now.square
                if (square != null && from != null && square != preview?.to) preview = BoardArrow(from, square, DRAWN)
            }
            Press.Kind.Idle, Press.Kind.Done -> Unit
        }
    }

    fun touchUp(at: Offset) {
        val now = press ?: return
        press = null
        when (now.kind) {
            Press.Kind.Piece -> if (now.isDragging) drop(at) else if (now.again) deselect()
            Press.Kind.Drawing -> {
                val from = now.square ?: return
                preview = null
                val to = squareAt(at) ?: from
                if (to == from) {
                    drawnMarks = toggleMark(drawnMarks, from, RcHighlight.Green)
                } else {
                    drawnArrows = toggleArrow(drawnArrows, BoardArrow(from, to, DRAWN))
                }
            }
            // A plain tap wipes what was drawn.
            Press.Kind.Idle -> clearDrawings()
            Press.Kind.Done -> Unit
        }
    }

    fun touchCancelled() {
        press = null
        preview = null
        if (hand != null) letGo()
    }

    private fun clearDrawings() {
        if (drawnArrows.isNotEmpty()) drawnArrows = emptyList()
        if (drawnMarks.isNotEmpty()) drawnMarks = emptyMap()
    }

    // The hand

    private fun lift(at: Offset, again: Boolean): Boolean {
        val from = selection?.square ?: return false
        val piece = logic.pieces[from] ?: return false
        if (again) onHaptic(RcHaptic.Select)
        val id = stage.spriteOn(from)?.takeIf { it.piece == piece }?.id
        finger = at
        over = null
        stage.lifted = id
        hand = Hand(from, piece, id)
        lifting?.cancel()
        if (reduceMotion) {
            handScale = 1f
        } else {
            val token = RcMotion.dragLift
            handScale = 1 / RcBoardTokens.dragScale
            lifting = scope.launch {
                animate(handScale, 1f, animationSpec = tween(token.durationMillis, easing = token.easing)) { value, _ -> handScale = value }
            }
        }
        return true
    }

    private fun moveHand(to: Offset) {
        finger = to
        val square = squareAt(to)
        if (square != over) over = square
    }

    /** The middle of the piece above the finger. */
    val handCentre: Offset get() = finger - Offset(0f, side * RcBoardTokens.dragLiftUp)

    private fun letGo() {
        val held = hand ?: return
        val centre = handCentre
        dropHand()
        held.id?.let { stage.sendHome(it, centre.toPlace(), slideBack) }
    }

    private fun dropHand() {
        press = press?.takeIf { !it.isDragging }
        hand = null
        over = null
        stage.lifted = null
        lifting?.cancel()
    }

    /** The place of a piece whose middle is here, from White's side. */
    private fun Offset.toPlace(): BoardPoint = BoardPoint(x / side - 0.5f, y / side - 0.5f).seenFrom(model.orientation)

    private fun drop(at: Offset) {
        val square = squareAt(at)
        val action = logic.drop(square, picked)
        val held = hand
        if (action is Action.Play) {
            val opensPicker = action.promotes && !style.autoQueen
            dropHand()
            if (held?.id != null && (action.mode == Mode.Move || opensPicker)) stage.land(held.id, action.to)
        } else {
            letGo()
        }
        if (square != null) apply(action, square)
    }

    // Decisions

    /** A finger's tap: the settings "drag only" and "tap twice" apply. */
    private fun tap(action: Action, square: Square, isMouse: Boolean) {
        when {
            action !is Action.Play -> apply(action, square)
            style.moving == BoardStyle.Moving.Drag -> deselect()
            style.confirmsTaps && !isMouse && confirming != square -> {
                confirming = square
                onHaptic(RcHaptic.Select)
            }
            else -> apply(action, square)
        }
    }

    private fun apply(action: Action, square: Square) {
        when (action) {
            Action.None -> Unit
            is Action.Select -> {
                confirming = null
                picked = action.selection
                onHaptic(RcHaptic.Select)
                onEvent(BoardEvent.Selected(action.selection.square))
            }
            Action.Deselect -> deselect()
            is Action.Play -> play(action)
            is Action.Illegal -> {
                shake(action.from)
                onHaptic(RcHaptic.IllegalMove)
                onEvent(BoardEvent.Illegal(action.from, action.to))
            }
            Action.CancelPremove -> cancelPremove()
            Action.Locked -> onEvent(BoardEvent.Locked(square))
        }
    }

    private fun play(action: Action.Play) {
        val side = logic.pieces[action.from]?.side
        deselect()
        if (action.promotes && !style.autoQueen && side != null) {
            promotion = Promotion(action.from, action.to, side, action.mode)
            onEvent(BoardEvent.PromotionOpened(UciMove(action.from, action.to)))
        } else {
            play(UciMove(action.from, action.to, PieceKind.QUEEN.takeIf { action.promotes }), action.mode)
        }
    }

    private fun play(move: UciMove, mode: Mode) {
        landing?.cancel()
        if (mode == Mode.Premove) {
            returnLanded(null)
            onHaptic(RcHaptic.Premove)
            onEvent(BoardEvent.Premove(move))
            return
        }
        onEvent(BoardEvent.Move(move))
        landing = scope.launch {
            delay(LANDING_MILLIS)
            returnLanded(slideBack)
        }
    }

    /** A move that did not change the position: its piece goes home. */
    private fun returnLanded(slide: RcMotionToken?) {
        stage.landed?.let { stage.sendHome(it.id, null, slide) }
    }

    private fun cancelPremove() {
        deselect()
        onHaptic(RcHaptic.Premove)
        onEvent(BoardEvent.PremoveCancelled)
    }

    private fun deselect() {
        if (picked == null && confirming == null) return
        picked = null
        confirming = null
        onEvent(BoardEvent.Selected(null))
    }

    private fun shake(square: Square) {
        shakes?.cancel()
        shaking = square
        shake = 0f
        val token = RcMotion.illegalShake
        shakes = scope.launch {
            if (reduceMotion) {
                delay(token.durationMillis.toLong() * token.repeats)
            } else {
                repeat(token.repeats) {
                    animate(0f, 1f, animationSpec = tween(token.durationMillis, easing = LinearEasing)) { value, _ -> shake = value }
                }
            }
            shaking = null
        }
    }

    /** True while the square of [shaking] gets a frame instead of a shake. */
    val shakesStill: Boolean get() = reduceMotion

    /** How far the shaking piece is to the side, of the distance of the token: 0, -1, 1, -1, 1, 0. */
    val shakeShare: Float
        get() {
            val step = (shake * 5).coerceIn(0f, 4.999f)
            val index = step.toInt()
            val eased = RcMotion.illegalShake.easing.transform(step - index)
            return SHAKE[index] + (SHAKE[index + 1] - SHAKE[index]) * eased
        }

    // Promotion

    fun promote(kind: PieceKind) {
        val open = promotion ?: return
        promotion = null
        onHaptic(RcHaptic.Select)
        play(UciMove(open.from, open.to, kind), open.mode)
    }

    fun cancelPromotion() {
        val open = promotion ?: return
        promotion = null
        returnLanded(slideBack)
        onEvent(BoardEvent.PromotionCancelled(open.from))
    }

    // Keyboard and TalkBack

    fun moveFocus(cols: Int, rows: Int): Boolean {
        if (promotion != null || model.input == BoardInput.None) return false
        // The first key only shows where the focus is.
        focus = focus?.step(cols, rows, model.orientation) ?: firstFocus()
        return true
    }

    fun hideFocus() {
        focus = null
    }

    private fun firstFocus(): Square =
        selection?.square ?: model.lastMove?.to
            ?: placement.entries.firstOrNull { it.value == Piece(model.orientation, PieceKind.KING) }?.key ?: Square.of("e1")

    fun activateFocus(): Boolean {
        activate(focus ?: return false)
        return true
    }

    /** A press by TalkBack, Switch Access or the keyboard. It is never the first tap of two. */
    fun activate(square: Square) {
        if (promotion != null || model.input == BoardInput.None) return
        clearDrawings()
        apply(logic.tap(square, picked), square)
    }

    /** Esc: the picker, then the selection, then the moves ahead, then the drawings. False: nothing to cancel. */
    fun cancel(): Boolean {
        when {
            promotion != null -> cancelPromotion()
            selection != null -> deselect()
            model.premoves.isNotEmpty() -> cancelPremove()
            drawnArrows.isNotEmpty() || drawnMarks.isNotEmpty() -> clearDrawings()
            else -> return false
        }
        return true
    }

    /** "e4, white knight". */
    fun label(square: Square): String {
        val piece = placement[square] ?: return "$square, empty"
        return "$square, ${piece.side.label.lowercase()} ${piece.kind.label}"
    }

    /** What nobody can hear in the label: "selected", "legal move", the badge. */
    fun value(square: Square): String = buildList {
        if (selection?.square == square) add("selected")
        if (square in targets) add("legal move")
        if (model.check == square) add("in check")
        if (model.premoves.any { it.from == square || it.to == square }) add("premove")
        val last = model.lastMove
        if (last != null && style.showsLastMove && (last.from == square || last.to == square)) add("last move")
        model.badges[square]?.let { add(it.label) }
    }.joinToString(", ")

    /** The targets of a piece that can move now: TalkBack offers them as actions. */
    fun movesOf(square: Square): List<Square> =
        if (logic.mode(square) == Mode.Move) logic.targets(Selection(square, Mode.Move)) else emptyList()

    fun playAction(from: Square, to: Square) {
        picked = Selection(from, Mode.Move)
        apply(logic.tap(to, picked), to)
    }

    companion object {
        /** How strong the glow of a check stays. */
        private const val CHECK_REST = 0.85f

        /** How long a dropped piece waits on its new square for the position to follow. */
        private const val LANDING_MILLIS = 300L
        private val SHAKE = floatArrayOf(0f, -1f, 1f, -1f, 1f, 0f)
        private val DRAWN = BoardArrow.Paint.Line(RcArrowColor.Pv1)
    }
}
