package tech.playchess.replaychess.feature.play.legend

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlin.random.Random
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.model.NewGameReason
import tech.playchess.replaychess.core.data.model.PositionDetail
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.queue.Busy
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.GameProblem
import tech.playchess.replaychess.feature.play.support.Go
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.MemberText
import tech.playchess.replaychess.feature.play.support.OwnBarScreen
import tech.playchess.replaychess.feature.play.support.PlayStage
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.StageHeading
import tech.playchess.replaychess.feature.play.support.Ways
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.secondsLeft
import tech.playchess.replaychess.feature.play.support.side
import tech.playchess.replaychess.feature.play.support.toMove

internal sealed interface LegendPhase {
    data object Starting : LegendPhase

    data object Gone : LegendPhase

    /** "The game didn’t start. Request abc." */
    data class Failed(val text: String) : LegendPhase

    data class Wait(val until: Long) : LegendPhase

    data class Paywall(val reason: PaywallReason) : LegendPhase
}

internal data class LegendBoard(val fen: String, val side: Side, val title: String, val note: String, val label: String) {
    companion object {
        fun of(position: PositionDetail, side: Side?): LegendBoard {
            val event = position.event.orEmpty()
            val year = position.year?.toString()?.takeUnless { it in event }
            return LegendBoard(
                fen = position.fen,
                side = side ?: position.heroSide,
                title = position.title ?: "${position.white} vs ${position.black}",
                note = listOfNotNull(event.ifEmpty { null }, year, position.sideToMove.toMove).joinToString(" · "),
                label = position.label,
            )
        }
    }
}

internal data class LegendStartState(val phase: LegendPhase = LegendPhase.Starting, val board: LegendBoard? = null)

/**
 * PL8: opens a practice game from a legend position (docs/native/analysis/10, section 3): the unfinished one when there is
 * one, else a new one. The screen shows for a moment only, unless something goes wrong.
 */
@HiltViewModel(assistedFactory = LegendStartModel.Factory::class)
internal class LegendStartModel @AssistedInject constructor(
    @Assisted private val route: AppRoute.LegendGame,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.LegendGame): LegendStartModel
    }

    private val own = MutableStateFlow(LegendStartState())
    private val keys = IntentKey()
    private var starting: Job? = null

    /** Random is decided here: the server knows only sides. Null: the legend's side. */
    private val side: Side? = when (val color = route.color) {
        null -> null
        ColorChoice.Random -> if (Random.nextBoolean()) Side.WHITE else Side.BLACK
        else -> color.side
    }

    val ways = Ways()
    val state: StateFlow<LegendStartState> = own.asStateFlow()

    init {
        viewModelScope.launch {
            try {
                val position = api.send(CatalogApi.position(route.positionSlug, session.state.value.me?.catalogVersion)).data
                own.update { it.copy(board = LegendBoard.of(position, side)) }
            } catch (_: ApiException) {
                // The picture is only company while the game starts.
            }
        }
        viewModelScope.launch {
            // `me` may be on its way, and a membership can begin on the paywall above this screen.
            session.state.map { it.me?.entitlement?.entitled }.distinctUntilChanged().collect { start() }
        }
    }

    fun start() {
        val entitlement = session.state.value.me?.entitlement ?: return
        if (!entitlement.entitled) {
            own.update { it.copy(phase = LegendPhase.Paywall(entitlement.paywallReason)) }
            return
        }
        starting?.cancel()
        own.update { it.copy(phase = LegendPhase.Starting) }
        starting = viewModelScope.launch {
            try {
                ways.go(Go.Replace(AppRoute.Game(unfinished() ?: newGame())))
            } catch (failed: ApiException) {
                own.update { it.copy(phase = phaseOf(failed.error)) }
            }
        }
    }

    private suspend fun unfinished(): String? {
        if (route.entry == LegendEntry.Next) return null
        return try {
            api.send(PlayApi.legendResume(route.positionSlug)).data.gameRef
        } catch (_: ApiException) {
            // The next request says what is wrong.
            null
        }
    }

    private suspend fun newGame(): String {
        val game = NewGame(
            mode = GameMode.LegendBot,
            start = GameStart.LegendPosition(route.positionSlug),
            color = when (side) {
                Side.WHITE -> NewGameColor.White
                Side.BLACK -> NewGameColor.Black
                null -> NewGameColor.Auto
            },
            tc = null,
            reason = if (route.entry == LegendEntry.Next) NewGameReason.Next else NewGameReason.New,
            entry = route.entry,
        )
        val made = api.send(PlayApi.createGame(game, keys.keyFor(game))).data
        keys.finish()
        return made.game.ref
    }

    private fun phaseOf(error: ApiError): LegendPhase {
        val paywall = error.paywallReason
        return when {
            paywall != null -> LegendPhase.Paywall(paywall)
            error.status == 404 -> LegendPhase.Gone
            error.code == ApiErrorCode.RATE_LIMITED ->
                LegendPhase.Wait(clock.nowMillis() + (error.retryAfterSeconds ?: GameProblem.DEFAULT_WAIT_SECONDS) * 1_000L)
            error.code == ApiErrorCode.TIMEOUT -> LegendPhase.Failed("Starting is taking longer than usual.")
            error.isConnectionProblem -> LegendPhase.Failed("The game didn’t start. Check your connection.")
            else -> LegendPhase.Failed("The game didn’t start." + error.requestId?.let { " Request $it." }.orEmpty())
        }
    }

    fun openPositions() = ways.go(Go.Replace(AppRoute.Learn(LearnSection.Positions())))

    fun openPaywall(reason: PaywallReason) = ways.go(Go.Paywall(reason))
}

@Composable
internal fun LegendStartScreen(route: AppRoute.LegendGame) {
    val model = hiltViewModel<LegendStartModel, LegendStartModel.Factory> { it.create(route) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    LegendStartContent(state, model)
}

@Composable
internal fun LegendStartContent(state: LegendStartState, model: LegendStartModel) {
    val navigator = LocalNavigator.current
    val board = state.board
    val phase = state.phase
    OwnBarScreen(title = null, back = null, onBack = navigator::pop) {
        PlayStage(
            BoardModel(board?.fen ?: START_FEN, orientation = board?.side ?: Side.WHITE, isDimmed = board == null),
            board?.let { "${it.title}. ${it.label}" } ?: "Board",
            top = {},
            bottom = {},
            footer = if (phase == LegendPhase.Starting) null else ({ LegendButton(phase, model) }),
        ) {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
                if (board != null) {
                    StageHeading(OVERLINE, board.title, message = board.note)
                } else {
                    RcOverline(OVERLINE, heading = false)
                    if (phase == LegendPhase.Starting) RcSkeleton(Modifier.size(220.dp, RcSpacing.s24))
                }
                when (phase) {
                    LegendPhase.Starting -> Busy("Starting the game…")
                    LegendPhase.Gone -> Line("This position isn’t available any more")
                    is LegendPhase.Failed -> Line(phase.text)
                    is LegendPhase.Wait -> Line(HubCopy.rateLimited(secondsLeft(phase.until)))
                    is LegendPhase.Paywall ->
                        Line(MemberText.message(phase.reason, "play this position with the coach’s review after the game"))
                }
            }
        }
    }
}

private const val OVERLINE = "Legend Practice"

@Composable
private fun Line(text: String) =
    RcText(text, RcTextRole.Button, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = RcTheme.colors.text)

@Composable
private fun LegendButton(phase: LegendPhase, model: LegendStartModel) = when (phase) {
    LegendPhase.Starting -> Unit
    LegendPhase.Gone -> WideButton("All Positions", model::openPositions)
    is LegendPhase.Failed -> WideButton("Try Again", model::start)
    is LegendPhase.Wait -> WideButton("Try Again", model::start, enabled = secondsLeft(phase.until) == 0)
    is LegendPhase.Paywall -> WideButton(MemberText.button(phase.reason), { model.openPaywall(phase.reason) })
}
