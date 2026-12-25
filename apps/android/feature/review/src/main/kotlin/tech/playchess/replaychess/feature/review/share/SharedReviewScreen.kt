package tech.playchess.replaychess.feature.review.share

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcEvalBar
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.RcMoveStrip
import tech.playchess.replaychess.core.board.game.RcMoveStripStyle
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcReviewBar
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.review.AnalysisState
import tech.playchess.replaychess.core.chess.review.GameGrades
import tech.playchess.replaychess.core.chess.review.GradedPlies
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.review.ReviewText
import tech.playchess.replaychess.core.chess.review.StoredEval
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.model.SharedReview
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.game.ReviewCopy
import tech.playchess.replaychess.feature.review.game.scoreText
import tech.playchess.replaychess.feature.review.shared.BoardStage
import tech.playchess.replaychess.feature.review.shared.CoachBlock
import tech.playchess.replaychess.feature.review.shared.ReviewWindow
import tech.playchess.replaychess.feature.review.shared.StageMetrics
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.boardAfter
import tech.playchess.replaychess.feature.review.shared.itemPly
import tech.playchess.replaychess.feature.review.shared.items
import tech.playchess.replaychess.feature.review.shared.lockedReason
import tech.playchess.replaychess.feature.review.shared.plyOfItem
import tech.playchess.replaychess.feature.review.shared.reviewLine
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.roundToInt

/** RV7: a review that somebody shared, behind `/r/{code}`. It needs no account. */
@HiltViewModel(assistedFactory = SharedReviewModel.Factory::class)
internal class SharedReviewModel @AssistedInject constructor(
    @Assisted private val code: String,
    private val api: ApiClient,
    private val haptics: Haptics,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data class Ready(val review: SharedReview, val line: ReviewLine, val grades: GameGrades) : Phase

        /** Expired, or turned off by the person who shared it. */
        data object Gone : Phase

        data object Missing : Phase

        data class Failed(val error: ApiError) : Phase
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set

    /** -1 is the start. */
    var ply: Int by mutableIntStateOf(-1)
        private set

    init {
        load()
    }

    fun load() {
        phase = Phase.Loading
        viewModelScope.launch {
            phase = try {
                val review = api.send(ReviewApi.shared(code)).data.review
                val line = reviewLine(review.startFen, startPly(review.startFen), review.moves)
                if (line == null) {
                    Phase.Failed(ApiError(ApiErrorCode.CONTRACT_MISMATCH))
                } else {
                    ply = line.nearestPly(review.moment?.ply ?: (line.size - 1))
                    Phase.Ready(review, line, GameGrades(line, GradedPlies(review.j.length, line.size, review.evals, "", review.j)))
                }
            } catch (e: ApiException) {
                when (e.error.code) {
                    ApiErrorCode.GONE -> Phase.Gone
                    ApiErrorCode.NOT_FOUND, ApiErrorCode.VALIDATION_FAILED -> Phase.Missing
                    else -> Phase.Failed(e.error)
                }
            }
        }
    }

    fun show(next: Int) {
        val line = (phase as? Phase.Ready)?.line ?: return
        val at = line.nearestPly(next)
        if (at != ply) haptics.perform(HapticCue.Select)
        ply = at
    }

    @AssistedFactory
    interface Factory {
        fun create(code: String): SharedReviewModel
    }

    companion object {
        /** Half-moves before a position, from its move number. */
        fun startPly(fen: String): Int {
            val fields = fen.split(' ')
            val number = fields.getOrNull(5)?.toIntOrNull() ?: return 0
            return (number - 1).coerceAtLeast(0) * 2 + if (fields[1] == "b") 1 else 0
        }
    }
}

/** The board stands on the side of the person who shared it. */
private val SharedReview.side: Side get() = if (players.b.isYou) Side.BLACK else Side.WHITE

/** "Rapid 10+0 · 0–1 resigned · Dec 24, 2026" */
internal val SharedReview.meta: String
    get() {
        val day = try {
            LocalDate.parse(playedOn.take(10)).format(DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.ENGLISH))
        } catch (_: DateTimeParseException) {
            playedOn
        }
        return listOf(tcLabel, ReviewCopy.unbroken(endLabel), day).filter(String::isNotEmpty).joinToString(" · ")
    }

@Composable
internal fun SharedReviewScreen(route: AppRoute.SharedReview) = SharedReviewScreen(hiltViewModel<SharedReviewModel, SharedReviewModel.Factory> { it.create(route.code) })

@Composable
internal fun SharedReviewScreen(model: SharedReviewModel) {
    val leave = LocalNavigator.current.let { navigator -> RcAction("Go Back", onClick = navigator::pop) }
    ReviewWindow("Shared Review") {
        when (val phase = model.phase) {
            SharedReviewModel.Phase.Loading -> Box(
                Modifier.fillMaxSize().semantics { contentDescription = "Loading the review…" },
                contentAlignment = Alignment.Center,
            ) { RcSpinner(color = RcTheme.colors.textSoft) }
            is SharedReviewModel.Phase.Ready -> Stage(model, phase)
            SharedReviewModel.Phase.Gone -> StagePage {
                RcEmptyState(
                    "This Link No Longer Works",
                    "Shared reviews stay up for 30 days, and the player who shared one can turn it off at any time.",
                    icon = RcIcon.ShareReview,
                    action = leave,
                )
            }
            SharedReviewModel.Phase.Missing -> StagePage {
                RcEmptyState(
                    "This Review Link Doesn’t Exist",
                    "Check the link you were sent. A character may be missing.",
                    art = RcArt.Error404,
                    action = leave,
                )
            }
            is SharedReviewModel.Phase.Failed -> StagePage {
                val isOffline = phase.error.isConnectionProblem
                if (isOffline) OnReconnect(model::load)
                RcErrorState(
                    "Couldn’t Load the Review",
                    if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                    art = if (isOffline) RcArt.Offline else RcArt.Error500,
                    icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                    action = RcAction("Try Again", onClick = model::load),
                )
            }
        }
    }
}

@Composable
private fun Stage(model: SharedReviewModel, shown: SharedReviewModel.Phase.Ready) {
    val (review, line, grades) = shown
    val side = review.side
    val evaluation = grades.evalAt(model.ply + 1)?.takeIf(StoredEval::isValid)
    BoardStage(
        top = { metrics, modifier ->
            Player(review, side.opposite, BoardEdge.Bottom, metrics, modifier) {
                RcEvalBar(evaluation?.barPercent?.toFloat(), side, score = evaluation?.let { scoreText(it, side) })
            }
        },
        board = { size ->
            RcBoard(
                remember(shown, model.ply) { boardOf(shown, model.ply, side) },
                Modifier.size(size),
                label = label(shown, model.ply),
            )
        },
        bottom = { metrics, modifier -> Player(review, side, BoardEdge.Top, metrics, modifier) },
        strip = {
            RcMoveStrip(
                remember(shown) { line.items(grades) },
                line.itemPly(model.ply),
                onSelect = { model.show(line.plyOfItem(it)) },
                style = RcMoveStripStyle.Review,
            )
        },
        footer = {
            RcReviewBar(
                primary(),
                leading = listOf(RcControl("Previous Move", RcIcon.MovePrevious, enabled = model.ply >= 0) { model.show(model.ply - 1) }),
                trailing = listOf(RcControl("Next Move", RcIcon.MoveNext, enabled = model.ply < line.size - 1) { model.show(model.ply + 1) }),
            )
        },
    ) { Words(model, review) }
}

private fun boardOf(shown: SharedReviewModel.Phase.Ready, ply: Int, side: Side): BoardModel {
    val board = shown.line.boardAfter(ply, side, shown.grades)
    val arrow = shown.review.moment?.takeIf { it.ply == ply }?.arrow?.let { UciMove.parse(it.from + it.to) } ?: return board
    return board.copy(arrows = listOf(BoardArrow(arrow.from, arrow.to, BoardArrow.Paint.Custom(RcMoveGrade.Best.color))))
}

private fun label(shown: SharedReviewModel.Phase.Ready, ply: Int): String {
    if (ply < 0) return "Starting position."
    val grade = shown.grades.gradeAt(ply)?.let { ", marked ${it.label}" }.orEmpty()
    val arrow = if (shown.review.moment?.ply == ply) " The arrow shows the engine’s move." else ""
    return "Position after ${shown.line.textAt(ply)}$grade.$arrow"
}

@Composable
private fun Player(
    review: SharedReview,
    side: Side,
    edge: BoardEdge,
    metrics: StageMetrics,
    modifier: Modifier,
    accessory: (@Composable () -> Unit)? = null,
) {
    val player = review.players[side]
    RcPlayerBar(
        RcPlayer(player.name, player.rating?.let { "$it${if (player.provisional) "?" else ""}" }, style = if (player.isYou) RcAvatarStyle.Ink else RcAvatarStyle.Gradient),
        edge,
        modifier,
        compact = metrics.isCompact,
        accessory = accessory ?: {},
    )
}

@Composable
private fun Words(model: SharedReviewModel, review: SharedReview) {
    val colors = RcTheme.colors
    val side = review.side
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        RcOverline(review.meta, heading = false)
        RcText(
            "${review.players[side].name} vs ${review.players[side.opposite].name}",
            RcTextRole.Heading,
            Modifier.semantics { heading() },
            color = colors.text,
        )
        ReviewText.accuracy(AnalysisState.DONE, review.accuracy.you?.roundToInt(), review.accuracy.opp?.roundToInt())?.let {
            RcText(it, RcTextRole.MoveReview, color = colors.text)
        }
    }
    review.moment?.let { moment ->
        RcMoveProse(moment.caption, RcTextRole.Body, color = colors.text, pawnMoves = setOf(moment.playedSan, moment.bestSan))
        if (moment.ply != model.ply) RcButton("Show the Key Moment", { model.show(moment.ply) }, variant = RcButtonVariant.Secondary)
    }
    if (review.summary.isNotEmpty()) CoachBlock(review.summary.joinToString(" "))
}

/** "Get your own games reviewed, move by move", as a button. */
@Composable
private fun primary(): RcAction {
    val navigator = LocalNavigator.current
    val session = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value
    val reason = session.lockedReason
    return when {
        session.entitlement == null -> RcAction("Create an Account") { navigator.push(AppRoute.SignUp()) }
        reason != null -> RcAction("Review Your Own Games") { navigator.showPaywall(reason) }
        else -> RcAction("My Games") { navigator.switchTab(AppTab.Review) }
    }
}
