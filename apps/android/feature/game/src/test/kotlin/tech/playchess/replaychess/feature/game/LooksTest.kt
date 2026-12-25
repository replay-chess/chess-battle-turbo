package tech.playchess.replaychess.feature.game

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.GameArena
import tech.playchess.replaychess.core.data.model.RatingStakes
import tech.playchess.replaychess.core.data.model.ReviewSummaryStatus
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.game.GameScreenState
import tech.playchess.replaychess.core.realtime.game.viewState
import tech.playchess.replaychess.feature.game.bot.toBotGame
import tech.playchess.replaychess.feature.game.bot.toSnapshot
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.ReviewFacts
import tech.playchess.replaychess.feature.game.ui.GameStageView
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * Draws every state of the game screen on a small phone, a phone, a phone on its side and a tablet, light and dark, and with
 * the largest text. A state that cannot be drawn fails. `./gradlew :feature:game:recordRoborazziDebug` writes the pictures to
 * `build/looks`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(private val form: String, private val name: String) {
    private enum class Form(val qualifiers: String, val isDark: Boolean = false, val fontScale: Float = 1f) {
        Phone("w411dp-h891dp-420dpi"),
        Dark("w411dp-h891dp-420dpi", isDark = true),
        Small("w360dp-h640dp-320dpi"),
        Side("w891dp-h411dp-land-420dpi"),
        Tablet("w800dp-h1280dp-240dpi"),
        Large("w411dp-h891dp-420dpi", fontScale = 2f),
    }

    private val now = Form.valueOf(form)

    /** Before the activity of [compose] starts. */
    @get:Rule(order = 0)
    val screen = object : ExternalResource() {
        override fun before() {
            RuntimeEnvironment.setQualifiers("+${now.qualifiers}")
            RuntimeEnvironment.setFontScale(now.fontScale)
        }
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    @After
    fun stop() = scope.cancel()

    @OptIn(ExperimentalRoborazziApi::class)
    @Test
    fun looks() {
        val stage = STAGES.getValue(name)(scope)
        compose.setContent { Frame { GameStageView(stage) } }
        compose.waitForIdle()
        val file = "build/looks/${form.lowercase()}/$name.png"
        // A question is a window of its own.
        if (stage.question != null) {
            // The same for that window: drawn once here, so that the picture of the screen is not blank.
            compose.onAllNodes(isRoot()).onLast().captureToImage()
            return captureScreenRoboImage(file)
        }
        // Not `onRoot().captureRoboImage`: that one takes a blank picture when the window has not drawn its first frame yet.
        compose.onRoot().captureToImage().asAndroidBitmap().captureRoboImage(file)
    }

    @Composable
    private fun Frame(content: @Composable () -> Unit) {
        CompositionLocalProvider(
            LocalInspectionMode provides true,
            LocalNavigator provides FakeNavigator(),
            LocalRcOverlays provides FakeOverlays(),
        ) {
            RcTheme(dark = now.isDark) { Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) { content() } }
        }
    }

    companion object {
        private fun still(state: GameScreenState): (CoroutineScope) -> GameStage = { scope ->
            val game = assertNotNull(gameIn(state))
            assertEquals(state, game.viewState(NOW).primary)
            World(scope).stage(StillController(game), scope)
        }

        private fun live(change: (GameStage) -> Unit = {}, state: GameScreenState = GameScreenState.YourMove): (CoroutineScope) -> GameStage =
            { scope -> still(state)(scope).also(change) }

        private fun arena(state: GameScreenState): (CoroutineScope) -> GameStage = { scope ->
            val game = assertNotNull(gameIn(state))
            val arena = GameArena("eve", "Christmas Eve Arena", endsAt = NOW + 1_122_000, place = 3, of = 41, points = 14)
            World(scope).stage(StillController(game.copy(state = game.state.copy(tournament = arena))), scope)
        }

        private fun device(ref: String, act: suspend (GameStage) -> Unit = {}): (CoroutineScope) -> GameStage = { scope ->
            runBlocking {
                val world = World(scope) { fixtures(it) }
                val detail = fixture(ref)
                val start = assertNotNull(detail.toBotGame())
                val bot = assertNotNull(world.bots.open(start, scope) { NOW })
                GameStage.device(start, bot, detail.snapshot, detail.positionSlug, { NOW }, world.services, scope).also { act(it) }
            }
        }

        private fun onPhone(act: suspend (GameStage) -> Unit = {}): (CoroutineScope) -> GameStage = { scope ->
            runBlocking {
                val world = World(scope, scenario = "non-member")
                val game = world.deviceGames.start(INITIAL_FEN, Side.WHITE, 800, null)
                val bot = assertNotNull(world.bots.open(game.toBotGame(), scope) { NOW })
                val base = game.toSnapshot(world.session.state.value.me, NOW)
                GameStage.device(game.toBotGame(), bot, base, null, { NOW }, world.services, scope).also { act(it) }
            }
        }

        private fun reviewed(status: AnalysisStatus, review: ReviewSummaryStatus? = null): (GameStage) -> Unit =
            { it.review.seed(ReviewFacts(status, gradedPlies = 9, totalPlies = 14, etaSec = 40, review = review)) }

        private val DONE = ReviewSummaryStatus(
            ready = true,
            accuracy = 87,
            momentsCount = 3,
            coachLine = "You took the centre early and kept it. The one slip was 6…b5, which let the bishop retreat for free.",
            coachLineVerified = true,
        )

        private val STAGES: Map<String, (CoroutineScope) -> GameStage> = buildMap {
            for (state in GameScreenState.entries) if (gameIn(state) != null) put(state.key, still(state))
            put("tournament", arena(GameScreenState.YourMove))
            put("tournament_study", arena(GameScreenState.Study))
            put("over_analysing", live(reviewed(AnalysisStatus.Running), GameScreenState.OverResignWin))
            put("over_reviewed", live(reviewed(AnalysisStatus.Done, DONE), GameScreenState.OverResignWin))
            put("over_moves", live({ it.toggleBrowsing() }, GameScreenState.OverResignWin))
            put("opponent_left", { scope ->
                val game = assertNotNull(gameIn(GameScreenState.OverAbandoned))
                val state = game.state
                val gone = state.copy(players = state.players.copy(b = state.players.b.copy(online = false)))
                World(scope).stage(StillController(game.copy(state = gone)), scope)
            })
            put("resign_question", live({ it.question = GameStage.Question.Resign }))
            put("resign_rated", { scope ->
                val game = assertNotNull(gameIn(GameScreenState.YourMove))
                World(scope).stage(StillController(game.copy(state = game.state.copy(stakes = RatingStakes(8, 0, -9)))), scope)
                    .also { it.question = GameStage.Question.Resign }
            })
            put("abort_question", live({ it.question = GameStage.Question.Abort }, GameScreenState.Abort))
            // The live games come over a real socket.
            for (sheet in GameStage.Sheet.entries - GameStage.Sheet.Result - GameStage.Sheet.Watch) put("sheet_${sheet.name.lowercase()}", live({ it.sheet = sheet }))
            put("leave_question", live({ it.question = GameStage.Question.Leave }))
            put("locked", live({ it.onBoard(BoardEvent.Locked(Square.of("e2"))) }, GameScreenState.Study))
            put("bot_game", device("cmf8klfshmvb3n26ffkbl678w"))
            put("bot_hint", device("cmf8klfshmvb3n26ffkbl678w") { it.device!!.bot.showHint() })
            put("bot_over", device("cmf8klfshmvb3n26ffkbl678w") { it.controller.resign() })
            put("bot_restart", device("cmf8klfshmvb3n26ffkbl678w") { it.question = GameStage.Question.Restart })
            put("bot_ended_before", device("cm1e6x3849urjy8wo1l2qtji2"))
            put("legend_study", device("cmhhzd6ogh2vyuyd4dyi8mrq9"))
            put("legend_first", device("cmhhzd6ogh2vyuyd4dyi8mrq9") { it.controller.ready() })
            put("legend_over", device("cmhhzd6ogh2vyuyd4dyi8mrq9") {
                it.controller.ready()
                it.controller.resign()
            })
            put("phone_only", onPhone())
            put("phone_only_moved", onPhone { it.controller.move(UciMove.parse("e2e4")!!) })
            put("phone_only_over", onPhone {
                it.controller.move(UciMove.parse("e2e4")!!)
                it.controller.resign()
            })
        }

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1}")
        fun all(): List<Array<String>> = Form.entries.flatMap { form ->
            val names = if (form == Form.Phone || form == Form.Large) STAGES.keys else FEW
            names.map { arrayOf(form.name, it) }
        }

        /** One of each kind, for the other sizes and for the dark. */
        private val FEW = listOf(
            "study", "abort", "premove", "check", "promotion", "viewing", "draw_received", "reconnecting", "opp_disconnected", "already_ended",
            "server_error", "spectate", "tournament", "over_checkmate_win", "over_reviewed", "over_moves", "over_rematch_received",
            "opponent_left", "resign_rated", "bot_game", "bot_hint", "legend_study", "legend_over", "phone_only",
            "sheet_moves", "sheet_more", "sheet_board", "sheet_share",
        )
    }
}
