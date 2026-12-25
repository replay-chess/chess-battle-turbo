package tech.playchess.replaychess.feature.tournaments

import kotlinx.coroutines.runBlocking
import org.junit.Test
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.InviteState
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.TournamentVisibility
import tech.playchess.replaychess.core.data.model.isoTime
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.realtime.arena.SearchEnd
import tech.playchess.replaychess.feature.testing.FakeClock
import tech.playchess.replaychess.feature.testing.FixtureClient
import tech.playchess.replaychess.feature.testing.ORIGIN
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaRow
import tech.playchess.replaychess.feature.tournaments.support.InviteText
import tech.playchess.replaychess.feature.tournaments.support.JoinIntent
import tech.playchess.replaychess.feature.tournaments.support.endsMillis
import tech.playchess.replaychess.feature.tournaments.support.joinStateAt
import tech.playchess.replaychess.feature.tournaments.support.lateEntryMillis
import tech.playchess.replaychess.feature.tournaments.support.lobbyMillis
import tech.playchess.replaychess.feature.tournaments.support.nextChangeAfter
import tech.playchess.replaychess.feature.tournaments.support.phaseAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis
import java.time.ZoneOffset
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ArenaRulesTest {
    private val api = FixtureClient()

    private fun card(slug: String, tab: TournamentListTab): TournamentCard =
        runBlocking { api.send(TournamentsApi.list(tab)).data.items.first { it.slug == slug } }

    @Test
    fun `the phase goes on after the server's answer`() {
        val lobby = card("immortal-game-night", TournamentListTab.Upcoming)
        assertEquals(TournamentPhase.Upcoming, lobby.phaseAt(lobby.lobbyMillis - 1))
        assertEquals(TournamentPhase.Lobby, lobby.phaseAt(lobby.lobbyMillis))
        assertEquals(TournamentPhase.Lobby, lobby.phaseAt(lobby.startsMillis + 60_000))
        assertEquals(lobby.startsMillis, lobby.nextChangeAfter(lobby.lobbyMillis))
        val live = card("christmas-eve-arena", TournamentListTab.Live)
        val end = assertNotNull(live.endsMillis)
        assertEquals(TournamentPhase.Live, live.phaseAt(end - 1))
        assertEquals(TournamentPhase.Finishing, live.phaseAt(end))
        assertNull(live.nextChangeAfter(end))
    }

    @Test
    fun `who may still join`() {
        val lobby = card("immortal-game-night", TournamentListTab.Upcoming)
        assertEquals(InviteState.Open, lobby.joinStateAt(lobby.startsMillis - 600_000))
        assertEquals(InviteState.StartingSoon, lobby.joinStateAt(lobby.startsMillis - 599_000))
        assertEquals(InviteState.Full, lobby.copy(cap = 32, players = 32).joinStateAt(lobby.startsMillis - 900_000))
        assertEquals(InviteState.Cancelled, lobby.copy(phase = TournamentPhase.Cancelled).joinStateAt(lobby.startsMillis))
        val live = card("christmas-eve-arena", TournamentListTab.Live)
        val last = assertNotNull(live.lateEntryMillis)
        assertEquals(InviteState.LateEntry, live.joinStateAt(last - 1))
        assertEquals(InviteState.Closed, live.joinStateAt(last))
        assertEquals(live.endsMillis!! - 600_000, live.copy(lateJoinUntil = null).lateEntryMillis)
    }

    @Test
    fun `the person's arenas are marked, and one by invitation comes in at its time`() {
        val cards = runBlocking { api.send(TournamentsApi.list(TournamentListTab.Upcoming)).data.items }
        val mine = runBlocking { api.send(TournamentsApi.mine()).data.items }
        val rows = ArenaRow.merged(cards, mine, TournamentListTab.Upcoming, FakeClock.NOW)
        assertEquals(cards.size + 1, rows.size)
        assertEquals(TournamentVisibility.Invite, rows.first { it.slug == "owls-and-friends" }.card.visibility)
        assertTrue(rows.first { it.slug == "boxing-day-blitz" }.isMine)
        assertFalse(rows.first { it.slug == "endgame-evening" }.isMine)
        assertEquals(rows.map { it.card.startsMillis }.sorted(), rows.map { it.card.startsMillis })
        assertEquals(cards.map { it.slug }, ArenaRow.merged(cards, emptyList(), TournamentListTab.Upcoming, FakeClock.NOW).map { it.slug })
    }

    @Test
    fun `a code, or any link to an arena, opens its invitation`() {
        val invitation = AppRoute.TournamentInvite("WESAEJ5Y")
        val routes = mapOf(
            "wesaej5y" to invitation,
            "  WESAEJ5Y \n" to invitation,
            "$ORIGIN/join-tournament/WESAEJ5Y" to invitation,
            "replaychess.example.com/join-tournament/WESAEJ5Y" to invitation,
            "/t/boxing-day-blitz" to AppRoute.Tournament("boxing-day-blitz"),
            "/t/boxing-day-blitz/join" to AppRoute.TournamentJoin("boxing-day-blitz"),
        )
        for ((text, route) in routes) assertEquals(route, InviteText.route(text, router), text)
        for (text in listOf("", "   ", "hello", "WESAEJ5", "https://example.org/join-tournament/WESAEJ5Y", "/play")) {
            assertNull(InviteText.route(text, router), text)
        }
    }

    private val router = RouteParser(ORIGIN)

    @Test
    fun `the access code of an invite link`() {
        assertEquals("WESAEJ5Y", InviteText.codeIn("$ORIGIN/join-tournament/WESAEJ5Y?i=kn8.4T7QHW"))
        assertNull(InviteText.codeIn("$ORIGIN/t/owls"))
        assertNull(InviteText.codeIn(null))
    }

    @Test
    fun `ordinals, places and times`() {
        assertEquals(
            listOf("1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd", "111th"),
            listOf(1, 2, 3, 4, 11, 12, 13, 21, 102, 111).map(ArenaCopy::ordinal),
        )
        assertEquals("31 of 32 players · 1 place left", ArenaCopy.places(31, 32))
        assertEquals("32 of 32 players · no places left", ArenaCopy.places(32, 32))
        assertEquals("1 player", ArenaCopy.places(1, null))
        assertEquals("Started", ArenaCopy.startsIn(0))
        assertEquals("4:12", ArenaCopy.startsIn(252_000))
        assertEquals("2h 14m", ArenaCopy.startsIn(8_040_000))
        assertEquals("3 days", ArenaCopy.startsIn(3 * 86_400_000L))
        assertEquals("18:42", ArenaCopy.countdown(1_122_000))
        assertEquals("2:05:09", ArenaCopy.countdown(7_509_000))
        assertEquals("0:00", ArenaCopy.countdown(-5))
    }

    @Test
    fun `a start reads like on the web`() {
        val now = FakeClock.NOW
        val day = 86_400_000L
        assertEquals("Today 19:30", ArenaCopy.start(now + 3_600_000, now, ZoneOffset.UTC))
        assertEquals("Tomorrow 18:30", ArenaCopy.start(now + day, now, ZoneOffset.UTC))
        assertEquals("Sat 26 Dec · 18:30", ArenaCopy.start(now + 2 * day, now, ZoneOffset.UTC))
        assertEquals("24 Dec", ArenaCopy.day(now, ZoneOffset.UTC))
        assertEquals("2026-12-24T18:30:00Z", isoTime(now).replace(".000", ""))
    }

    @Test
    fun `the search ends in the background, and the card says so`() {
        assertEquals("Your search stopped when you left the app.", ArenaCopy.searchEnded(SearchEnd.LeftApp, null))
        assertEquals("The arena has closed. Your final score: 7.", ArenaCopy.searchEnded(SearchEnd.Ended, 7))
        assertEquals("Finding an opponent near 1184 · 0:07", ArenaCopy.searching(1184, 7_900))
        assertEquals("Finding an opponent · 1:01", ArenaCopy.searching(null, 61_000))
    }

    @Test
    fun `an intent is used once, for its own arena, within half an hour`() = runBlocking {
        val intent = JoinIntent()
        intent.remember("a", now = 0)
        assertFalse(intent.take("a", now = 1_800_001))
        assertFalse(intent.take("b", now = 0))
        assertTrue(intent.take("a", now = 60_000))
        assertFalse(intent.take("a", now = 60_000))
        intent.remember("a", now = 0)
        intent.onSignOut()
        assertFalse(intent.take("a", now = 1))
    }
}
