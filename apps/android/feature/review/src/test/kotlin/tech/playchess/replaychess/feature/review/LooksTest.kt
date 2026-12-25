package tech.playchess.replaychess.feature.review

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.chess.review.PlanChoice
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.ExplanationSegment
import tech.playchess.replaychess.core.data.model.LegendExplanation
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.CompareTab
import tech.playchess.replaychess.core.data.route.GameResultFilter
import tech.playchess.replaychess.core.data.route.GameSource
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.PracticeStart
import tech.playchess.replaychess.core.data.route.SpeedFilter
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.feature.review.archive.ArchiveModel
import tech.playchess.replaychess.feature.review.archive.ArchiveScreen
import tech.playchess.replaychess.feature.review.compare.CompareModel
import tech.playchess.replaychess.feature.review.compare.CompareScreen
import tech.playchess.replaychess.feature.review.compare.NarrationSound
import tech.playchess.replaychess.feature.review.complete.CompleteModel
import tech.playchess.replaychess.feature.review.complete.CompleteScreen
import tech.playchess.replaychess.feature.review.game.MomentWalk
import tech.playchess.replaychess.feature.review.game.ReviewModel
import tech.playchess.replaychess.feature.review.game.ReviewScreen
import tech.playchess.replaychess.feature.review.game.WalkServices
import tech.playchess.replaychess.feature.review.practice.PracticeModel
import tech.playchess.replaychess.feature.review.practice.PracticeScreen
import tech.playchess.replaychess.feature.review.share.ShareReviewModel
import tech.playchess.replaychess.feature.review.share.ShareReviewScreen
import tech.playchess.replaychess.feature.review.share.SharedReviewModel
import tech.playchess.replaychess.feature.review.share.SharedReviewScreen

/** Draws every state of the review screens on a small phone, a phone, a tablet both ways, in the dark and with the largest text. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(ExperimentalCoroutinesApi::class)
class LooksTest(form: String, private val name: String) : PictureTest(form) {
    @Test
    fun looks() {
        val world = World(CoroutineScope(main.dispatcher), main.dispatcher.scheduler::advanceUntilIdle)
        val screen = STATES.getValue(name)(world)
        draw(name, world.services, screen)
    }

    /** What stands behind a screen. */
    private class World(val scope: CoroutineScope, val settle: () -> Unit) {
        val api = FakeApi()
        var session = FakeSession.of()
        var isOnline = true
        val senses = FakeSenses()
        val clock = FakeClock()
        val news = FakeNews()
        val services get() = fakeServices(session, isOnline)

        fun offline() {
            api.problem = FakeApi.OFFLINE
            isOnline = false
        }

        fun scenario(name: String) {
            api.fixtures = Fixtures(name)
            session = FakeSession.of(name)
        }

        fun archive(filter: GamesFilter = GamesFilter(), then: (ArchiveModel) -> Unit = { }): @Composable () -> Unit {
            val model = ArchiveModel(filter, api, session, clock, news.news).also(then)
            return { ArchiveScreen(model) }
        }

        fun review(ref: String = DONE, route: AppRoute.Review = AppRoute.Review(ref), then: (ReviewModel) -> Unit = { }): @Composable () -> Unit {
            val walk = WalkServices(api, FakeOutbox(), clock, senses, senses, scope)
            val model = ReviewModel(route, api, session, FakeRealtime(), walk, Dispatchers.Main, news.news).also(then)
            return { ReviewScreen(model) }
        }

        fun moment(index: Int = 0, then: (MomentWalk) -> Unit = { }) =
            review(route = AppRoute.Review(DONE, moment = index)) { then(checkNotNull(it.walk)) }

        fun complete(): @Composable () -> Unit {
            val model = CompleteModel(DONE, api, session)
            return { CompleteScreen(model) }
        }

        fun share(ref: String = DONE, then: (ShareReviewModel) -> Unit = { }): @Composable () -> Unit {
            val config = AppConfig("https://dev.example.test", "", "", "dev", versionName = "1", versionCode = 1, storePurchases = false)
            val model = ShareReviewModel(ref, api, FakeAnalytics(), config).also(then)
            return { ShareReviewScreen(model) }
        }

        fun shared(): @Composable () -> Unit {
            val model = SharedReviewModel("xyz2qr72", api, senses)
            return { SharedReviewScreen(model) }
        }

        fun compare(ref: String = SHIROV, tab: CompareTab? = null): @Composable () -> Unit {
            val model = CompareModel(AppRoute.LegendCompare(ref, tab), api, session, senses, { Silence }, news.news)
            return { CompareScreen(model) }
        }

        fun practice(
            start: PracticeStart = PracticeStart.Game(DONE, 36),
            engine: FakeEngine = FakeEngine("f1f5"),
            isAllowed: Boolean = true,
            then: (PracticeModel) -> Unit = { },
        ): @Composable () -> Unit {
            engine.thinkMillis = 0
            val ai = if (isAllowed) AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION) else AiPreferences()
            val model = PracticeModel(AppRoute.Practice(start), api, session, FakePrefs(Preferences(ai = ai)), { engine }, FakeFiles(), senses, senses, scope)
            (model.phase as? PracticeModel.Phase.Ready)?.session?.start()
            settle()
            then(model)
            settle()
            return { PracticeScreen(model) }
        }
    }

    private object Silence : NarrationSound {
        override val state = NarrationSound.State.Paused
        override val position = 0.0
        override fun play(rate: Float) = Unit
        override fun pause() = Unit
        override fun seek(seconds: Double) = Unit
        override fun close() = Unit
    }

    companion object {
        private const val DONE = "cmuiis3aktoq8d299j90i4r67"
        private const val SHIROV = "cmsqtlqeieei16pu8kvr3jkcd"

        private val STATES: Map<String, World.() -> (@Composable () -> Unit)> = buildMap {
            put("games") { archive() }
            put("games-filtered") { archive(GamesFilter(results = listOf(GameResultFilter.Loss), speeds = listOf(SpeedFilter.Rapid), withMoments = true)) }
            put("games-search") { archive { it.search.setTextAndPlaceCursorAtEnd("tal") } }
            put("games-nothing-found") { archive(GamesFilter(source = GameSource.Lichess, results = listOf(GameResultFilter.Draw), query = "zzz")) }
            put("games-importing") {
                val run = RcJson.parseToJsonElement("""{"runs":[{"ref":"run","provider":"chesscom","status":"running","imported":120,"total":480}]}""")
                api.answers["/import"] = { _, _ -> run }
                archive()
            }
            put("games-none") { scenario("empty"); archive() }
            put("games-members") { scenario("non-member"); archive() }
            put("games-old") { api.keeps = true; offline(); archive() }
            put("games-offline") { offline(); archive() }
            put("games-broken") { api.problem = FakeApi.BROKEN; archive() }

            put("review") { review() }
            put("review-move") { review { it.show(40) } }
            put("review-start") { review { it.show(-1) } }
            put("review-running") { review("cmxf814kvxykm9wdry95a7m5q") }
            put("review-queued") { review("cmvhevzu8q99ebvoyg9ts8oyg") }
            put("review-failed") { review("cmt4oupo6mkyev37mimi4zi90") }
            put("review-skipped") { review("cmp16ilxj7afsp2i6jwpytdlp") }
            put("review-no-moments") { review("cmj0b0wut6xw0u7v20rgm3fes") }
            put("review-members") { session = FakeSession.of("non-member"); review("cmd2o9kwbldd38x6wwozhl8ak") }
            put("review-missing") { api.problem = FakeApi.NOT_FOUND; review() }
            put("review-locked") { api.problem = FakeApi.NO_MEMBER; review() }
            put("review-old") { api.keeps = true; offline(); review() }
            put("review-offline") { offline(); review() }
            put("moment") { moment() }
            put("moment-plan") { moment { it.pick(PlanChoice.entries.first()) } }
            put("moment-wrong") { moment { it.play("b2b3") } }
            put("moment-found") { moment(1) { it.play("f1f5") } }
            put("moment-revealed") { moment(2) { it.reveal() } }
            put("moment-line") { moment(2) { it.reveal(); it.showLine(skipToEnd = true) } }

            put("complete") { complete() }
            put("complete-not-done") { api.problem = FakeApi.CONFLICT; complete() }
            put("complete-locked") { api.problem = FakeApi.NO_MEMBER; complete() }
            put("complete-offline") { offline(); complete() }

            put("share") { share() }
            put("share-link") { share { it.create() } }
            put("share-failed") { share { api.problem = ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 7_000); it.create() } }
            put("share-stopped") { share { it.create(); api.problem = FakeApi.GONE; it.stop() } }
            put("share-not-done") { share("cmxf814kvxykm9wdry95a7m5q") }
            put("shared") { shared() }
            put("shared-gone") { api.problem = FakeApi.GONE; shared() }
            put("shared-missing") { api.problem = FakeApi.NOT_FOUND; shared() }

            put("compare") { compare() }
            put("compare-legend") { compare(tab = CompareTab.LegendMoves) }
            put("compare-all-found") { compare("cmdnk5hnq6zxd3ybns8ju1u76") }
            put("compare-opponent-left") { compare("cmy5zdy7xl5f7lgyaj7a71j4l") }
            put("compare-narration") {
                val story = LegendExplanation(
                    fen = INITIAL_FEN,
                    segments = listOf(
                        ExplanationSegment(emptyList(), "Shirov gives his bishop to get the king across the board first.", 0.0, 4.0),
                        ExplanationSegment(emptyList(), "The pawn on d5 cannot be stopped by both pieces.", 4.0, 9.0),
                    ),
                )
                val text = RcJson.encodeToJsonElement(LegendExplanation.serializer(), story).jsonObject
                api.answers["legend"] = { _, data -> data.with("explanation" to text, "audioUrl" to JsonPrimitive("https://example.test/a.mp3")) }
                compare()
            }
            put("compare-missing") { api.problem = FakeApi.NOT_FOUND; compare() }
            put("compare-locked") { api.problem = FakeApi.NO_MEMBER; compare() }
            put("compare-offline") { offline(); compare() }

            put("practice") { practice() }
            put("practice-hint") { practice { it.session.showHint() } }
            put("practice-best") { practice { it.session.showHint(); settle(); it.session.showHint() } }
            put("practice-broken") { practice(engine = FakeEngine().also { it.isBroken = true }) }
            put("practice-offline") { api.keeps = true; offline(); practice() }
            put("practice-moves") { practice(engine = FakeEngine("d8d5")) { it.session.play("f1f5") } }
            put("practice-illegal") { api.problem = ApiError(ApiErrorCode.ILLEGAL_POSITION, status = 422); practice() }
            put("practice-missing") { api.problem = FakeApi.NOT_FOUND; practice() }
        }

        private val PracticeModel.session get() = (phase as PracticeModel.Phase.Ready).session

        /** One of each kind, for the other sizes and for the dark. */
        private val FEW = listOf(
            "games", "games-filtered", "games-none", "games-members", "review", "review-move", "review-running", "review-failed", "moment", "moment-found",
            "moment-line", "complete", "share-link", "shared", "compare", "compare-narration", "practice", "practice-hint", "practice-moves",
        )

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1}")
        fun all(): List<Array<String>> = Form.entries.flatMap { form ->
            (if (form == Form.Phone || form == Form.Large) STATES.keys else FEW).map { arrayOf(form.name, it) }
        }
    }
}
