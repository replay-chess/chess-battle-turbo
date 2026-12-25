package tech.playchess.replaychess.core.board.gallery

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClock
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcControlBar
import tech.playchess.replaychess.core.board.game.RcEvalBar
import tech.playchess.replaychess.core.board.game.RcEvalBarStyle
import tech.playchess.replaychess.core.board.game.RcGameZone
import tech.playchess.replaychess.core.board.game.RcMoveItem
import tech.playchess.replaychess.core.board.game.RcMoveList
import tech.playchess.replaychess.core.board.game.RcMoveStrip
import tech.playchess.replaychess.core.board.game.RcMoveStripStyle
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerAway
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.game.RcPlayerOutcome
import tech.playchess.replaychess.core.board.game.RcResultCard
import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.board.game.RcReviewBar
import tech.playchess.replaychess.core.board.game.RcStatusLine
import tech.playchess.replaychess.core.board.game.RcStudyZone
import tech.playchess.replaychess.core.board.game.RcViewingBar
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcOfferBar
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetHeight
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole

/** A moment [millis] from now, and again when it is over. */
@Composable
internal fun rememberDeadline(millis: Long): Long {
    var until by remember { mutableLongStateOf(SystemClock.elapsedRealtime() + millis) }
    LaunchedEffect(until) {
        delay(until - SystemClock.elapsedRealtime() + 1_000)
        until = SystemClock.elapsedRealtime() + millis
    }
    return until
}

@Composable
internal fun GamePage() {
    val long = RcClockFace.Running(rememberDeadline(201_000))
    val short = RcClockFace.Running(rememberDeadline(14_000))
    val amber = RcClockFace.Running(rememberDeadline(48_000))
    val waiting = RcClockFace.Waiting(201_000)
    val martin = RcPlayer("martin_k", rating = "1184")
    val owl = RcPlayer("knightowl_88", rating = "1240?")
    Part("Clocks") {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(
                RcClockFace.Idle(300_000), waiting, long, amber, short, RcClockFace.Waiting(8_400), RcClockFace.Stopped(0),
                RcClockFace.Waiting(5_400_000), RcClockFace.Untimed, RcClockFace.Study, RcClockFace.Pending,
            ).forEach { RcClock(it, "Your clock") }
            RcClock(long, "Your clock", compact = true)
            RcClock(waiting, "Your clock", narrow = true)
        }
    }
    Part("Player bars", edgeToEdge = true) {
        RcPlayerBar(martin, BoardEdge.Bottom, note = RcPlayerNote("Thinking", pulses = true), isToMove = true, clock = long)
        RcPlayerBar(owl, BoardEdge.Top, note = RcPlayerNote("Your move · +3 material"), isToMove = true, clock = short)
        RcPlayerBar(
            RcPlayer("Bot", rating = "≈1400", playsAs = "Morphy"),
            BoardEdge.Bottom,
            note = RcPlayerNote("Joined · not connected yet", pulses = true),
            clock = RcClockFace.Study,
        )
        RcPlayerBar(
            RcPlayer("a_very_long_name_that_never_ends", rating = "1184", playsAs = "Duke of Brunswick and Count Isouard"),
            BoardEdge.Bottom,
            note = RcPlayerNote("Low time", isWarning = true),
            clock = waiting,
        )
        RcPlayerBar(martin, BoardEdge.Bottom, away = RcPlayerAway(rememberDeadline(30_000)), clock = waiting)
        RcPlayerBar(martin, BoardEdge.Bottom, note = RcPlayerNote("Disconnected", isWarning = true), isDimmed = true, clock = waiting)
        RcPlayerOutcome.entries.forEach { RcPlayerBar(martin, BoardEdge.Bottom, outcome = it, clock = RcClockFace.Stopped(201_000)) }
        RcPlayerBar(martin, BoardEdge.Bottom, clock = waiting) { RcEvalBar(64f, Side.WHITE, score = "+1.3") }
        RcPlayerBar(martin, BoardEdge.Bottom, note = RcPlayerNote("Compact"), clock = waiting, compact = true)
        RcPlayerBar(owl, BoardEdge.Top, Modifier.width(248.dp), outcome = RcPlayerOutcome.Won, clock = waiting)
        RcPlayerBarSkeleton()
    }
}

@Composable
internal fun ZonesPage() {
    var ready by remember { mutableStateOf(false) }
    Part("Study", edgeToEdge = true) {
        RcStudyZone(rememberDeadline(30_000), "The game starts when both are ready.", isReady = ready, waiting = "Waiting for martin_k…", onReady = { ready = true })
        RcStudyZone(rememberDeadline(6_000), "You play Black now.", title = "Colours change", isReady = true, waiting = "Waiting for martin_k…")
    }
    Part("Zones", edgeToEdge = true) {
        RcGameZone("Opponent disconnected", note = "martin_k has 30 seconds to return.", until = rememberDeadline(30_000))
        RcGameZone("Reconnecting…", note = "Your clock keeps running.", loading = true)
        RcGameZone("Make your first move", note = "The game is cancelled without it.", until = rememberDeadline(20_000), totalMillis = 20_000, isWarning = false)
        RcGameZone("The connection is gone", note = "Your moves are safe.", isWarning = true, action = RcAction("Try Again", RcIcon.Retry) {})
        RcStatusLine("Check · block, capture or move the king", isUrgent = true)
        RcStatusLine("Your turn")
        RcViewingBar("Viewing 11.Bxb5+ · clock running", {}, isFlashing = true)
    }
    Part("Offers", edgeToEdge = true) {
        RcOfferBar("martin_k", "offers a draw", {}, {}, until = rememberDeadline(24_000))
        RcOfferBar("martin_k", "asks for a rematch", {}, {}, busy = true)
        RcOfferBar("You", "offered a draw", {}, {}, decline = "Cancel", accept = null)
    }
    val actions = listOf(
        RcControl("Rematch", RcIcon.Rematch) {},
        RcControl("New Game", RcIcon.TabPlay) {},
        RcControl("Share", RcIcon.Share) {},
    )
    Part("Results", edgeToEdge = true) {
        RcResultCard(
            RcResultOutcome.Victory,
            "You won by checkmate",
            Modifier.heightIn(max = 340.dp),
            method = "Checkmate · move 17",
            rating = "Blitz 1184 → 1192 (+8)",
            primary = RcAction("Review the Game") {},
            actions = actions,
            insets = false,
        ) {
            RcCard(padding = 0.dp) { RcCardHeader("Accuracy", line = false) { RcTag("84%", tone = RcTone.Good) } }
            RcCard(padding = 0.dp) { RcCardHeader("Mistake Bank", line = false) { RcTag("2 new") } }
            RcCard(padding = 0.dp) { RcCardHeader("What Morphy played", line = false) }
        }
        RcResultCard(
            RcResultOutcome.Defeat, "You lost on time", method = "Out of time · move 41", rating = "Blitz 1184 → 1177 (\u22127)", primary = RcAction("Review the Game") {}, insets = false,
        )
        RcResultCard(RcResultOutcome.Draw, "Draw by repetition", method = "Threefold repetition · move 38", insets = false)
    }
}

private val Sans = "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#"
    .split(" ")

private val Grades = mapOf(
    5 to RcMoveGrade.Best, 6 to RcMoveGrade.Inaccuracy, 11 to RcMoveGrade.Excellent, 18 to RcMoveGrade.Mistake, 19 to RcMoveGrade.Brilliant,
    22 to RcMoveGrade.Blunder, 25 to RcMoveGrade.Interesting, 31 to RcMoveGrade.Brilliant, 33 to RcMoveGrade.Great,
)

@Composable
internal fun MovesPage() {
    var ply by remember { mutableIntStateOf(22) }
    var showsList by remember { mutableStateOf(false) }
    val earlier = remember { RcMoveItem.list(Sans.take(18)) }
    val live = remember { RcMoveItem.list(Sans.drop(18), startPly = 18) }
    val graded = remember { RcMoveItem.list(Sans, grades = Sans.indices.map { Grades[it + 1] }) }
    Part("Move strip", edgeToEdge = true) {
        RcMoveStrip(live, ply, { ply = it }, onList = { showsList = true })
        RcMoveStrip(live.take(3), 21, {}, onList = {})
        RcMoveStrip(graded, ply, { ply = it }, style = RcMoveStripStyle.Review)
    }
    Part("Moves of a live game", edgeToEdge = true) { RcMoveList(live, ply, { ply = it }, Modifier.fillMaxWidth().height(312.dp), earlier = earlier) }
    Part("Moves of a review", edgeToEdge = true) { RcMoveList(graded, ply, { ply = it }, Modifier.fillMaxWidth().height(288.dp)) }
    Part("Evaluation") {
        Side.entries.forEach { side ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                RcEvalBar(64f, side, score = if (side == Side.WHITE) "+1.3" else "\u22121.3")
                RcText(side.label, RcTextRole.Ui)
            }
        }
        RcEvalBar(null, Side.WHITE)
        Row(Modifier.height(160.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            listOf(64f, 10f, 100f, null).forEach { RcEvalBar(it, Side.WHITE, style = RcEvalBarStyle.Tablet) }
            RcEvalBar(64f, Side.BLACK, style = RcEvalBarStyle.Tablet)
        }
    }
    Part("Control bars", edgeToEdge = true) {
        RcControlBar(
            listOf(RcControl("Back", RcIcon.MovePrevious) {}, RcControl("Offer Draw", RcIcon.OfferDraw) {}, RcControl("More", RcIcon.More) {}),
            insets = false,
        )
        RcControlBar(
            listOf(
                RcControl("Hint", RcIcon.Hint, loading = true) {},
                RcControl("Undo", RcIcon.TakeBack, enabled = false) {},
                RcControl("Flip", RcIcon.FlipBoard, isOn = true) {},
                RcControl("More", RcIcon.More) {},
            ),
            insets = false,
        )
        RcReviewBar(
            RcAction("Reveal the Answer") {},
            leading = listOf(RcControl("Previous", RcIcon.MovePrevious) {}),
            trailing = listOf(RcControl("Hint", RcIcon.Hint) {}, RcControl("More", RcIcon.More) {}),
            insets = false,
        )
    }
    if (showsList) {
        RcSheet({ showsList = false }, title = "Moves", height = RcSheetHeight.Sixty, scrolls = false) {
            RcMoveList(live, ply, { ply = it }, Modifier.fillMaxWidth(), earlier = earlier)
        }
    }
}
