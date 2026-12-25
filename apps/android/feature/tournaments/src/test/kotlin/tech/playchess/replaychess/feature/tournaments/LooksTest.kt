package tech.playchess.replaychess.feature.tournaments

import androidx.compose.runtime.Composable
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.Standings
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.arena.ArenaLive
import tech.playchess.replaychess.core.realtime.arena.ArenaPairing
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.core.realtime.arena.SearchEnd
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.ORIGIN
import tech.playchess.replaychess.feature.testing.PictureTest
import tech.playchess.replaychess.feature.tournaments.arena.AboutArena
import tech.playchess.replaychess.feature.tournaments.arena.ArenaModel
import tech.playchess.replaychess.feature.tournaments.arena.ArenaPhase
import tech.playchess.replaychess.feature.tournaments.arena.ArenaState
import tech.playchess.replaychess.feature.tournaments.arena.LiveArena
import tech.playchess.replaychess.feature.tournaments.arena.Lobby
import tech.playchess.replaychess.feature.tournaments.join.JoinCard
import tech.playchess.replaychess.feature.tournaments.join.JoinPhase
import tech.playchess.replaychess.feature.tournaments.join.TournamentJoinModel
import tech.playchess.replaychess.feature.tournaments.join.TournamentJoinState
import tech.playchess.replaychess.feature.tournaments.list.ListPage
import tech.playchess.replaychess.feature.tournaments.list.TournamentListModel
import tech.playchess.replaychess.feature.tournaments.list.TournamentListPage
import tech.playchess.replaychess.feature.tournaments.list.TournamentListState
import tech.playchess.replaychess.feature.tournaments.results.ResultsPage
import tech.playchess.replaychess.feature.tournaments.results.ResultsPart
import tech.playchess.replaychess.feature.tournaments.results.TournamentResultsModel
import tech.playchess.replaychess.feature.tournaments.results.TournamentResultsState
import tech.playchess.replaychess.feature.tournaments.support.ArenaMissing
import tech.playchess.replaychess.feature.tournaments.support.JoinGate
import tech.playchess.replaychess.feature.tournaments.support.LoadFailed

/** Draws the states of every screen: see `draw`. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(form: String, private val name: String) : PictureTest(form, hasBars = true) {
    @Test
    fun looks() = draw(name, SCREENS.getValue(name))

    companion object {
        private const val NOW = FakeClock.NOW
        /** A new one each time: some answers change with the second question. */
        private val api get() = FixtureClient()

        // The list

        private val listModel = mockk<TournamentListModel>(relaxed = true)

        private fun list(tab: TournamentListTab, change: (TournamentListState) -> TournamentListState = { it }): @Composable () -> Unit {
            val answer = runBlocking { api.send(TournamentsApi.list(tab)) }
            val mine = runBlocking { api.send(TournamentsApi.mine()).data.items }
            val state = change(
                TournamentListState(
                    tab,
                    selected = null,
                    counts = answer.data.counts,
                    pages = mapOf(tab to ListPage(answer.data.items, answer.nextCursor, NOW)),
                    mine = mine,
                    now = NOW,
                ),
            )
            return { TournamentListPage(state, listModel) }
        }

        // The invitation

        private val joinModel = mockk<TournamentJoinModel>(relaxed = true)

        private fun join(code: String, now: Long = NOW, change: (TournamentJoinState) -> TournamentJoinState = { it }): @Composable () -> Unit {
            val answer = runBlocking { api.send(TournamentsApi.invite(code, "kn8.4T7QHW")).data }
            val me = runBlocking { runCatching { api.send(TournamentsApi.myState(answer.tournament.slug)).data }.getOrNull() }
            val state = change(TournamentJoinState(JoinPhase.Ready(answer.tournament), answer.inviter, me, now = now))
            return { JoinCard(state.card!!, state, joinModel) }
        }

        // The arena

        private fun arena(slug: String, now: Long = NOW, change: (ArenaState) -> ArenaState = { it }): ArenaState = runBlocking {
            val snapshot = api.send(TournamentsApi.tournament(slug)).data
            val me = runCatching { api.send(TournamentsApi.myState(slug)).data }.getOrNull()
            change(
                ArenaState(
                    now = now,
                    phase = ArenaPhase.Ready,
                    snapshot = snapshot,
                    me = me,
                    myRef = me?.row?.player?.ref ?: MY_REF,
                    participants = runCatching { api.send(TournamentsApi.participants(slug)).data }.getOrNull(),
                    standings = runCatching { api.send(TournamentsApi.standings(slug)).data }.getOrNull(),
                    connection = RealtimeStatus.Live,
                    siteOrigin = ORIGIN,
                ),
            )
        }

        private val MY_REF: String? = runBlocking { api.send(TournamentsApi.participants("boxing-day-blitz")).data }
            .firstOrNull { "you" in it.tags }?.player?.ref

        private fun arenaModel(state: ArenaState) = mockk<ArenaModel>(relaxed = true) {
            every { this@mockk.state } returns MutableStateFlow(state)
            every { serverNow() } returns state.now
        }

        private fun lobby(slug: String = "boxing-day-blitz", change: (ArenaState) -> ArenaState = { it }): @Composable () -> Unit {
            val state = arena(slug, change = change)
            return { Lobby(state, arenaModel(state)) }
        }

        private fun live(slug: String = "christmas-eve-arena", change: (ArenaState) -> ArenaState = { it }): @Composable () -> Unit {
            val state = arena(slug, change = change)
            return { LiveArena(state, arenaModel(state)) }
        }

        private val opponent = Person("p1", "e4_enjoyer", "e4_enjoyer", rating = 1186)
        private val late = "2026-12-24T18:31:30.000Z"

        private fun ArenaState.endingAt(end: String) = copy(snapshot = snapshot!!.copy(tournament = snapshot.tournament.copy(endsAt = end)))

        // Results

        private val resultsModel = mockk<TournamentResultsModel>(relaxed = true)

        private fun results(slug: String, change: (TournamentResultsState) -> TournamentResultsState = { it }): @Composable () -> Unit {
            val results = runBlocking { api.send(TournamentsApi.results(slug)).data }
            val mine = runBlocking { runCatching { api.send(TournamentsApi.myResults(slug)).data }.getOrNull() }
            val state = change(TournamentResultsState(mine = mine, myRef = MY_REF))
            return { ResultsPage(results, state, resultsModel) }
        }

        private val SCREENS: Map<String, @Composable () -> Unit> = mapOf(
            "list-live" to list(TournamentListTab.Live),
            "list-upcoming" to list(TournamentListTab.Upcoming),
            "list-finished" to list(TournamentListTab.Finished),
            "list-empty" to list(TournamentListTab.Live) { it.copy(pages = mapOf(TournamentListTab.Live to ListPage(emptyList(), null, NOW)), mine = emptyList()) },
            "list-stale-more" to list(TournamentListTab.Upcoming) { state ->
                val page = state.pages.getValue(TournamentListTab.Upcoming).copy(cursor = "next")
                state.copy(
                    pages = mapOf(TournamentListTab.Upcoming to page),
                    failure = FixtureClient.OFFLINE,
                    moreFailed = true,
                    showsCancelled = true,
                )
            },
            "list-loading" to { TournamentListPage(TournamentListState(null, null, now = NOW), listModel) },
            "list-failed" to { TournamentListPage(TournamentListState(null, null, failure = FixtureClient.OFFLINE, now = NOW), listModel) },
            "join-open" to join("JB9N6C1V"),
            "join-late" to join("GBGG9CJ4"),
            "join-joined" to join("ZDZ218E2"),
            "join-finished" to join("53RJVAQ2"),
            "join-full-problem" to join("JB9N6C1V") {
                val card = it.card!!
                it.copy(phase = JoinPhase.Ready(card.copy(cap = card.players)), problem = "The last place was just taken. All 7 places are taken.")
            },
            "join-non-member" to join("JB9N6C1V") { it.copy(gate = JoinGate.NotMember(PaywallReason.Expired)) },
            "join-cancelled" to join("JB9N6C1V") { it.copy(phase = JoinPhase.Ready(it.card!!.copy(phase = TournamentPhase.Cancelled))) },
            "missing" to { ArenaMissing(isInvite = true) },
            "failed" to { LoadFailed(FixtureClient.BROKEN, "the tournament") {} },
            "lobby" to lobby(),
            "lobby-not-joined" to lobby("endgame-evening") { it.copy(gate = JoinGate.NotMember(PaywallReason.TrialAvailable)) },
            "lobby-host" to lobby { state ->
                state.copy(
                    me = state.me!!.copy(isHost = true),
                    live = ArenaLive(delayedTo = NOW + 5 * 3_600_000, justJoined = state.participants!!.take(4).associate { it.player.ref!! to NOW }),
                )
            },
            "lobby-empty" to lobby("endgame-evening") { it.copy(participants = emptyList()) },
            "lobby-players-failed" to lobby("endgame-evening") { it.copy(participants = null, playersFailed = true) },
            "live" to live(),
            "live-board" to live { it.copy(view = ArenaView.Board) },
            "live-no-board" to live { it.copy(view = ArenaView.Board, live = ArenaLive(isKnown = true)) },
            "live-searching" to live { it.copy(pairing = ArenaPairing(PairingState.Searching, since = NOW - 72_000)) },
            "live-matched" to live {
                it.copy(
                    pairing = ArenaPairing(PairingState.Matched, gameRef = "g1", color = Side.BLACK, opponent = opponent, opensAt = NOW + 4_000),
                )
            },
            "live-in-game" to live { it.copy(pairing = ArenaPairing(PairingState.InGame, gameRef = "g1", opponent = opponent)) },
            "live-reconnecting" to live {
                it.copy(connection = RealtimeStatus.Reconnecting, pairing = ArenaPairing(PairingState.Searching, since = NOW - 9_000))
            },
            "live-last-games" to live { it.endingAt(late) },
            "live-notice" to live { it.copy(pairing = ArenaPairing(banner = SearchEnd.LeftApp)) },
            "live-watching" to live("bullet-before-dinner"),
            "live-guest" to live { it.copy(me = null, myRef = null, gate = JoinGate.SignedOut, connection = RealtimeStatus.Idle) },
            "live-loading" to live { it.copy(standings = null, me = null) },
            "live-no-results-yet" to live { it.copy(standings = Standings(0, 0, emptyList())) },
            "about" to arena("christmas-eve-arena") { it.copy(me = it.me!!.copy(isHost = true)) }.let { state -> { AboutArena(arenaModel(state)) } },
            "results-games" to results("midwinter-opera-arena"),
            "results-standings" to results("midwinter-opera-arena") { it.copy(part = ResultsPart.Standings) },
            "results-not-played" to results("fischer-friday"),
            "results-guest" to results("midwinter-opera-arena") { it.copy(mine = null, myRef = null) },
        )

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{1} {0}")
        fun pictures(): List<Array<Any>> = forms(SCREENS.keys)
    }
}
