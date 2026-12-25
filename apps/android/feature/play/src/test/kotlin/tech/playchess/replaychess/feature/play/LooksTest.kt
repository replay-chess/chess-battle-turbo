package tech.playchess.replaychess.feature.play

import android.os.SystemClock
import androidx.compose.runtime.Composable
import io.mockk.mockk
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.ChallengePosition
import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.ChallengeStatus
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.PlayPreferences
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.DeviceGame
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.queue.QueueError
import tech.playchess.replaychess.core.realtime.queue.QueueErrorCode
import tech.playchess.replaychess.core.realtime.queue.QueueErrorKind
import tech.playchess.replaychess.core.realtime.queue.QueueMatch
import tech.playchess.replaychess.core.realtime.queue.QueueModel
import tech.playchess.replaychess.core.realtime.queue.QueueOpponent
import tech.playchess.replaychess.core.realtime.queue.QueueRange
import tech.playchess.replaychess.core.realtime.queue.QueueSearch
import tech.playchess.replaychess.core.realtime.queue.QueueState
import tech.playchess.replaychess.core.realtime.queue.QueueTicket
import tech.playchess.replaychess.feature.play.accept.AcceptPhase
import tech.playchess.replaychess.feature.play.accept.AcceptProblem
import tech.playchess.replaychess.feature.play.accept.ChallengeAcceptContent
import tech.playchess.replaychess.feature.play.accept.ChallengeAcceptModel
import tech.playchess.replaychess.feature.play.accept.ChallengeAcceptState
import tech.playchess.replaychess.feature.play.accept.DeadLink
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.challenge.ChallengeShareContent
import tech.playchess.replaychess.feature.play.challenge.ChallengeShareModel
import tech.playchess.replaychess.feature.play.challenge.ChallengeShareState
import tech.playchess.replaychess.feature.play.challenge.SharePhase
import tech.playchess.replaychess.feature.play.hub.HubChoices
import tech.playchess.replaychess.feature.play.hub.HubFacts
import tech.playchess.replaychess.feature.play.hub.HubFailure
import tech.playchess.replaychess.feature.play.hub.HubLiveGame
import tech.playchess.replaychess.feature.play.hub.HubPhase
import tech.playchess.replaychess.feature.play.hub.HubState
import tech.playchess.replaychess.feature.play.hub.PlayHubContent
import tech.playchess.replaychess.feature.play.hub.PlayHubModel
import tech.playchess.replaychess.feature.play.legend.LegendBoard
import tech.playchess.replaychess.feature.play.legend.LegendPhase
import tech.playchess.replaychess.feature.play.legend.LegendStartContent
import tech.playchess.replaychess.feature.play.legend.LegendStartModel
import tech.playchess.replaychess.feature.play.legend.LegendStartState
import tech.playchess.replaychess.feature.play.queue.QueueContent
import tech.playchess.replaychess.feature.play.queue.QueueScreenModel
import tech.playchess.replaychess.feature.play.queue.QueueScreenState
import tech.playchess.replaychess.feature.play.shared.PositionToShare
import tech.playchess.replaychess.feature.play.shared.SharePositionForm
import tech.playchess.replaychess.feature.play.shared.SharedPhase
import tech.playchess.replaychess.feature.play.shared.SharedPositionContent
import tech.playchess.replaychess.feature.play.shared.SharedPositionModel
import tech.playchess.replaychess.feature.play.shared.SharedState
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.testing.FakeAnalytics
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FakePreferences
import tech.playchess.replaychess.feature.testing.FakeRealtime
import tech.playchess.replaychess.feature.testing.FakeSession
import tech.playchess.replaychess.feature.testing.FakeStatus
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.ORIGIN
import tech.playchess.replaychess.feature.testing.PictureTest
import tech.playchess.replaychess.feature.testing.personOf

/** Draws the states of every screen: see `draw`. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(form: String, private val name: String) : PictureTest(form, hasBars = name.startsWith("hub")) {
    @Test
    fun looks() = draw(name, SCREENS.getValue(name))

    companion object {
        private const val NOW = FakeClock.NOW
        /** A new one each time: some answers change with the second question. */
        private val api get() = FixtureClient()
        private val member = personOf("member-default").me!!
        private val lapsed = personOf("lapsed").me!!
        private val hub = runBlocking { api.send(PlayApi.hub()).data }

        private fun hub(setup: PlaySetup, change: (HubState) -> HubState = { it }): @Composable () -> Unit {
            val prefs = PlayPreferences()
            val facts = HubFacts(HubPhase.Ready, hub, hasTournaments = true, choices = HubChoices.of(setup, prefs))
            val state = change(HubState(facts, member, prefs))
            return { PlayHubContent(state, hubModel) }
        }

        /** A real one: the search field and the slider hold its state. */
        private val hubModel by lazy {
            PlayHubModel(
                PlaySetup(), api, FakeSession(), FakePreferences(), FakeRealtime(), FakeStatus(), FakeClock(), FakeAnalytics(), MemoryGames(),
                ChallengeLinks(), quietUserEvents(),
            )
        }

        private val queueModel = mockk<QueueScreenModel>(relaxed = true)
        private val ticket = QueueTicket(
            pool = TimeClass.Blitz, preset = "5+3", joinedAt = NOW - 7_000, serverNow = NOW, rating = QueueTicket.Rating(1107),
            range = QueueRange(1007, 1207, 100), widenAt = NOW + 13_000, timeoutAt = NOW + 53_000, studySeconds = 30,
            preview = hub.pod?.let {
                ChallengePosition(it.slug, "The Opera Game", "Paris Opera", 1858, Side.WHITE, "After 9…b5", it.fen)
            },
        )
        private val join = QueueModel.Join(ticket, offset = 0, answeredIn = 90)

        private fun queue(model: QueueModel): @Composable () -> Unit = {
            val ends = (SystemClock.elapsedRealtime() + 3_000).takeIf { model.state == QueueState.Matched }
            val search = QueueSearch(ClockPreset.Blitz5Plus3)
            QueueContent(QueueScreenState(search, model, member.user, hub, matchEndsAt = ends), queueModel)
        }

        private val match = QueueModel.Match(
            QueueMatch(
                "g1", Side.BLACK, QueueOpponent("p1", "e4_enjoyer", "E4", rating = 1186), "5+3", rated = true, startsAt = NOW + 3_000, serverNow = NOW,
            ),
            offset = 0,
            receivedAt = NOW,
        )

        private val shareModel = mockk<ChallengeShareModel>(relaxed = true)
        private val acceptModel = mockk<ChallengeAcceptModel>(relaxed = true)
        private val challenge = runBlocking { api.send(PlayApi.challenge("FM1FFVW7")).data }
        private val invitation = runBlocking { api.send(PlayApi.challenge("DH43FVR9")).data }
        private val plain = runBlocking { api.send(PlayApi.challenge("BRRXJXTV")).data }.copy(status = ChallengeStatus.Open, gameRef = null)

        private fun share(phase: SharePhase, change: (ChallengeShareState) -> ChallengeShareState = { it }): @Composable () -> Unit {
            val state = ChallengeShareState("$ORIGIN/join/FM1FFVW7", null, member.user, phase, challenge, hub.ratings)
            return { ChallengeShareContent(change(state), shareModel) }
        }

        private fun accept(state: ChallengeAcceptState): @Composable () -> Unit =
            { ChallengeAcceptContent(state.copy(ratings = hub.ratings), acceptModel) }

        private val sharedModel = mockk<SharedPositionModel>(relaxed = true)
        private val position = runBlocking { api.send(PlayApi.sharedPosition("nt3q5sa2")).data }

        private fun shared(change: (SharedState) -> SharedState = { it }): @Composable () -> Unit {
            val state = SharedState("$ORIGIN/s/nt3q5sa2", SharedPhase.Loaded(position), ratings = hub.ratings, me = member)
            return { SharedPositionContent(change(state), sharedModel) }
        }

        private val legendModel = mockk<LegendStartModel>(relaxed = true)
        private val legendBoard = runBlocking { LegendBoard.of(api.send(CatalogApi.position("opera-game", null)).data, null) }

        private fun legend(phase: LegendPhase, board: LegendBoard? = legendBoard): @Composable () -> Unit =
            { LegendStartContent(LegendStartState(phase, board), legendModel) }

        private val SCREENS: Map<String, @Composable () -> Unit> = mapOf(
            "hub-online" to hub(PlaySetup(PlayTab.Online)),
            "hub-legend" to hub(PlaySetup(PlayTab.Legend, "opera-game")),
            "hub-legend-no-match" to hub(PlaySetup(PlayTab.Legend)) { it.copy(facts = it.facts.copy(query = "zukertort")) },
            "hub-bot" to hub(PlaySetup(PlayTab.Bot)),
            "hub-bot-opening" to hub(PlaySetup(PlayTab.Bot)) {
                it.copy(facts = it.facts.copy(opening = runBlocking { api.send(CatalogApi.opening("italian-game", null)).data }))
            },
            "hub-friend" to hub(PlaySetup(PlayTab.Friend, opponent = "vera_b")),
            "hub-friend-legend" to hub(PlaySetup(PlayTab.Friend, friendStart = FriendStart.Legend)),
            "hub-live-game" to hub(PlaySetup(PlayTab.Online)) { it.copy(facts = it.facts.copy(liveGame = HubLiveGame("g1", "e4_enjoyer"))) },
            "hub-offline" to hub(PlaySetup(PlayTab.Online)) { it.copy(isOffline = true) },
            "hub-error" to hub(PlaySetup(PlayTab.Bot)) {
                it.copy(facts = it.facts.copy(failure = HubFailure.Error("Failed to create game. Check your connection and try again.")))
            },
            "hub-too-many" to hub(PlaySetup(PlayTab.Bot)) { it.copy(facts = it.facts.copy(failure = HubFailure.Wait(NOW + 24_000))) },
            "hub-creating" to hub(PlaySetup(PlayTab.Friend)) { it.copy(facts = it.facts.copy(isCreating = true)) },
            "hub-non-member-bot" to hub(PlaySetup(PlayTab.Bot)) { state ->
                val game = DeviceGame("device-1", START_FEN, Side.WHITE, 1200, ClockSeconds(300, 3), NOW - 60_000)
                state.copy(me = lapsed, facts = state.facts.copy(hub = null, deviceGame = game))
            },
            "hub-non-member-online" to hub(PlaySetup(PlayTab.Online)) { it.copy(me = lapsed, facts = it.facts.copy(hub = null)) },
            "hub-loading" to hub(PlaySetup()) { it.copy(facts = HubFacts()) },
            "hub-failed" to hub(PlaySetup()) { it.copy(facts = HubFacts(HubPhase.Failed(FixtureClient.OFFLINE))) },
            "queue-joining" to queue(QueueModel()),
            "queue-searching" to queue(QueueModel(QueueState.Searching, join)),
            "queue-widened" to queue(QueueModel(QueueState.Widened, join, widened = QueueModel.Widened(QueueRange(907, 1307, 200), merged = true))),
            "queue-held" to queue(QueueModel(QueueState.Searching, join, held = QueueModel.Held(NOW + 12_000, 12))),
            "queue-matched" to queue(QueueModel(QueueState.Matched, join, match = match)),
            "queue-nobody" to queue(QueueModel(QueueState.Timeout, join, searchedMillis = 60_000)),
            "queue-offline" to queue(QueueModel(QueueState.Offline, join)),
            "queue-moved" to queue(QueueModel(QueueState.Error, join, error = QueueError(QueueErrorKind.Moved, QueueErrorCode.Moved))),
            "queue-in-game" to queue(
                QueueModel(QueueState.Error, error = QueueError(QueueErrorKind.InGame, QueueErrorCode.AlreadyInGame, gameRef = "g1")),
            ),
            "queue-rate-limited" to queue(
                QueueModel(QueueState.Error, error = QueueError(QueueErrorKind.RateLimited, QueueErrorCode.RateLimited, retryAt = NOW + 45_000)),
            ),
            "share-waiting" to share(SharePhase.Waiting),
            "share-waiting-plain" to share(SharePhase.Waiting) {
                it.copy(
                    opponent = "vera_b",
                    challenge = challenge.copy(position = null, startFrom = ChallengeStart.Start, creatorColor = ColorChoice.Random),
                    problem = "Couldn’t cancel. Check your connection and try again.",
                )
            },
            "share-joined" to share(SharePhase.Joined("g1")),
            "share-expired" to share(SharePhase.Expired),
            "share-cancelled" to share(SharePhase.Cancelled),
            "share-missing" to share(SharePhase.Missing),
            "accept" to accept(ChallengeAcceptState(AcceptPhase.Loaded(invitation), member)),
            "accept-plain" to accept(ChallengeAcceptState(AcceptPhase.Loaded(plain), member)),
            "accept-problem" to accept(
                ChallengeAcceptState(AcceptPhase.Loaded(invitation), member, problem = AcceptProblem("Finish your current game first.", "g1")),
            ),
            "accept-guest" to accept(ChallengeAcceptState(AcceptPhase.Loaded(invitation))),
            "accept-non-member" to accept(ChallengeAcceptState(AcceptPhase.Loaded(invitation), lapsed)),
            "accept-dead" to accept(ChallengeAcceptState(AcceptPhase.Missing(DeadLink.Unknown), member)),
            "accept-loading" to accept(ChallengeAcceptState(me = member)),
            "shared" to shared(),
            "shared-owner" to shared { it.copy(phase = SharedPhase.Loaded(position.copy(sharer = position.sharer?.copy(ref = member.user.ref)))) },
            "shared-guest" to shared { it.copy(me = null) },
            "shared-non-member" to shared { it.copy(refused = PaywallReason.Expired) },
            "shared-missing" to shared { it.copy(phase = SharedPhase.Missing) },
            "shared-failed" to shared { it.copy(phase = SharedPhase.Failed(ApiError(ApiErrorCode.INTERNAL, status = 500))) },
            "legend-starting" to legend(LegendPhase.Starting),
            "legend-failed" to legend(LegendPhase.Failed("The game didn’t start. Check your connection.")),
            "legend-paywall" to legend(LegendPhase.Paywall(PaywallReason.Expired)),
            "legend-gone" to legend(LegendPhase.Gone, board = null),
            "sheet-share" to { SharePositionForm(PositionToShare.of(hub.positions.first())) },
        )

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{1} {0}")
        fun pictures(): List<Array<Any>> = forms(SCREENS.keys)
    }
}
