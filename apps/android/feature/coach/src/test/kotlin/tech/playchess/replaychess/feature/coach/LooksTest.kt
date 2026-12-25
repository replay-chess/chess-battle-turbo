package tech.playchess.replaychess.feature.coach

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.FlowCollector
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CoachEvent
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachArrow
import tech.playchess.replaychess.core.data.model.CoachCheck
import tech.playchess.replaychess.core.data.model.CoachDone
import tech.playchess.replaychess.core.data.model.CoachFailure
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachMeta
import tech.playchess.replaychess.core.data.model.CoachPhase
import tech.playchess.replaychess.core.data.model.CoachRetraction
import tech.playchess.replaychess.core.data.model.CoachWork
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.StreamedSentence

/** Draws every state of the coach on a small phone, a phone, a tablet both ways, in the dark and with the largest text. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(form: String, private val name: String) : PictureTest(form) {
    @Test
    fun looks() {
        val world = World(CoroutineScope(main.dispatcher))
        val screen = STATES.getValue(name)(world)
        draw(name, fakeServices(world.session, world.prefs, world.isOnline), screen)
    }

    /** What stands behind a screen. */
    private class World(val scope: CoroutineScope) {
        val api = FakeApi()
        val coach = FakeCoach()
        var session = FakeSession.of()
        var isOnline = true
        val prefs = FakePrefs(Preferences(ai = AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION)))

        fun offline() {
            api.problem = FakeApi.OFFLINE
            isOnline = false
        }

        fun scenario(name: String) {
            api.fixtures = Fixtures(name)
            session = FakeSession.of(name)
        }

        fun screen(link: CoachLink = CoachLink(GAME, 36), then: (CoachModel) -> Unit = { }): @Composable () -> Unit {
            val news = FakeNews()
            val model = CoachModel(link, api, coach, session, prefs, FakeFiles(), FakeClock(), FakeAnalytics(), scope, news.news)
            then(model)
            return { CoachScreen(model) }
        }

        /** A question whose answer comes as [script] says. */
        fun answer(link: CoachLink = CoachLink(GAME, 36), then: (CoachModel) -> Unit = { }, script: suspend FlowCollector<CoachEvent>.() -> Unit) =
            screen(link) {
                coach.scripts += {
                    begin()
                    script()
                }
                it.draft.setTextAndPlaceCursorAtEnd("Could I have taken the bishop on f5 at once?")
                it.send()
                then(it)
            }

        suspend fun FlowCollector<CoachEvent>.begin() = emit(CoachEvent.Started(CoachMeta("thread", "question", "answer")))

        suspend fun FlowCollector<CoachEvent>.say(i: Int, text: String, vararg san: String) =
            emit(CoachEvent.Sentence(StreamedSentence(i, text, true, san.map { CoachCheck(it, "engine") })))

        suspend fun FlowCollector<CoachEvent>.tell() {
            say(0, "Yes: 19.Rxf5 wins the bishop, because nothing of Black’s defends it any more.", "Rxf5")
            emit(CoachEvent.Annotated(CoachAnnotation(listOf(CoachArrow("f1", "f5")), listOf("f5"), i = 0)))
            say(1, "After Bh2+ your king steps to h1, and you are a piece up.", "Bh2+")
        }

        suspend fun FlowCollector<CoachEvent>.end(isVerified: Boolean = true) = emit(CoachEvent.Finished(CoachDone(verified = isVerified, counted = true)))
    }

    companion object {
        private const val GAME = "cmuiis3aktoq8d299j90i4r67"
        private const val OTHER_GAME = "cmsqtlqeieei16pu8kvr3jkcd"

        private val STATES: Map<String, World.() -> (@Composable () -> Unit)> = buildMap {
            put("coach") { screen() }
            put("coach-new") { screen(CoachLink(OTHER_GAME)) }
            put("coach-explain") { screen(CoachLink(OTHER_GAME, explain = true)) }
            put("coach-explain-move") { screen(CoachLink(GAME, 40, explain = true)) }
            put("coach-arrows") { screen { it.toggleDrawing(it.turns.first().id) } }
            put("coach-draft") { screen { it.draft.setTextAndPlaceCursorAtEnd("Is the pawn on c6 worth a bishop when both kings are safe, or should I keep the pieces on?") } }
            put("coach-thinking") {
                answer {
                    emit(CoachEvent.Working(CoachWork(CoachPhase.Engine, "Checking 19.Rxf5")))
                    awaitCancellation()
                }
            }
            put("coach-writing") { answer { tell(); awaitCancellation() } }
            put("coach-rechecking") { answer { tell(); emit(CoachEvent.Retracted(CoachRetraction(1))); awaitCancellation() } }
            put("coach-answer") { answer { tell(); end() } }
            put("coach-stopped") { answer { tell(); emit(CoachEvent.Finished(CoachDone(stopped = true))) } }
            put("coach-fallback") {
                answer {
                    emit(CoachEvent.FellBack(CoachFallback(text = "The engine’s line is 19.Rxf5 Bh2+ 20.Kh1 (+2.7). The coach’s words could not be checked.")))
                    end(isVerified = false)
                }
            }
            put("coach-failed") { answer { emit(CoachEvent.Failed(CoachFailure(retryable = true))) } }
            put("coach-what-if") {
                screen {
                    coach.scripts += { begin(); tell(); end() }
                    it.play(UciMove.parse("f1f5")!!)
                }
            }
            put("coach-illegal") { screen { it.illegal() } }
            put("coach-burst") {
                screen {
                    coach.scripts += { throw ApiException(ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 40)) }
                    it.ask(it.view!!.suggestions.first())
                }
            }
            put("coach-gone") {
                screen {
                    coach.scripts += { throw ApiException(FakeApi.NOT_FOUND) }
                    it.ask(it.view!!.suggestions.first())
                }
            }
            put("coach-limit") {
                api.answers["/coach/context"] = { _, data ->
                    data.with("quota" to data.jsonObject.getValue("quota").with("state" to JsonPrimitive("reached"), "scope" to JsonPrimitive("month")))
                }
                screen()
            }
            put("coach-few-left") {
                api.answers["/coach/context"] = { _, data ->
                    data.with("quota" to data.jsonObject.getValue("quota").with("state" to JsonPrimitive("low"), "label" to JsonPrimitive("3 QUESTIONS LEFT TODAY")))
                }
                screen()
            }
            put("coach-analysing") { screen(CoachLink("cmxf814kvxykm9wdry95a7m5q")) }
            put("coach-no-review") { screen(CoachLink("cmt4oupo6mkyev37mimi4zi90")) }
            put("coach-missing") { api.problem = FakeApi.NOT_FOUND; screen() }
            put("coach-members") { session = FakeSession.of("non-member"); screen() }
            put("coach-ended") {
                screen {
                    coach.scripts += { throw ApiException(FakeApi.NO_MEMBER) }
                    it.ask(it.view!!.suggestions.first())
                }
            }
            put("coach-offline") { offline(); screen() }
            put("coach-broken") { api.problem = FakeApi.BROKEN; screen() }
            put("coach-went-offline") { isOnline = false; screen() }
            put("general") { screen(CoachLink()) }
            put("general-no-games") { scenario("empty"); screen(CoachLink()) }
        }

        /** One of each kind, for the other sizes and for the dark. */
        private val FEW = listOf(
            "coach", "coach-new", "coach-explain-move", "coach-arrows", "coach-writing", "coach-fallback", "coach-limit", "coach-members", "general",
        )

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1}")
        fun all(): List<Array<String>> = Form.entries.flatMap { form ->
            (if (form == Form.Phone || form == Form.Large) STATES.keys else FEW).map { arrayOf(form.name, it) }
        }
    }
}
