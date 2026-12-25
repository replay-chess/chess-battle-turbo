package tech.playchess.replaychess.feature.profile

import kotlinx.coroutines.test.runTest
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.feature.profile.edit.Countries
import tech.playchess.replaychess.feature.profile.edit.ProfileRules
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ProfileTextTest {
    private val api = FixtureApi()

    @Test
    fun `the line below the name`() = runTest {
        val own = api.send(ProfileApi.overview()).data.player
        val headline = own.headline!!
        assertTrue(ProfileText.meta(own, isOwn = true).startsWith("${headline.label} ${headline.rating}"), ProfileText.meta(own, true))
        assertTrue("games incl. imported" in ProfileText.meta(own, isOwn = true))
        assertTrue("incl. imported" !in ProfileText.meta(own, isOwn = false))
        val other = api.send(PlayersApi.profile("martin_k")).data.player
        assertEquals("Joined Mar 2026", ProfileText.joined("2026-03-01T00:30:00Z"))
        assertNull(ProfileText.joined(""))
        assertTrue(ProfileText.meta(other, isOwn = false).isNotEmpty())
    }

    @Test
    fun `numbers and days`() {
        assertEquals("1 game", ProfileText.count(1, "game"))
        assertEquals("2,345 games", ProfileText.count(2345, "game"))
        assertEquals("1500?", ProfileText.rating(1500, provisional = true))
        assertEquals("24 Dec 2026", ProfileText.day("2026-12-24T18:30:00.000Z", ZoneOffset.UTC))
        assertEquals("", ProfileText.day("no date"))
    }

    @Test
    fun `a sentence that the server cut ends at a word`() {
        assertEquals("Trading queens too early.", ProfileText.sentence("trading queens too early."))
        val cut = "a".repeat(40) + " " + "b".repeat(30) + ", " + "c".repeat(8)
        assertEquals("A" + "a".repeat(39) + " " + "b".repeat(30) + "…", ProfileText.sentence(cut))
    }

    @Test
    fun `a wrong name is looked for by its beginning`() {
        assertEquals("mart", ProfileText.suggestion("@martinn_k"))
        assertEquals("ab", ProfileText.suggestion("ab"))
    }

    @Test
    fun `a row of a game is read out`() = runTest {
        val row = api.send(ProfileApi.overview()).data.overview!!.recentGames.first()
        val spoken = ProfileText.spoken(row)
        assertTrue(spoken.contains(row.opponent.name) && spoken.contains(ProfileText.about(row)), spoken)
        assertTrue("−" !in spoken, spoken)
    }

    @Test
    fun `the own best time control joins the three`() {
        assertEquals(3, poolsWith(TimeClass.Blitz).size)
        assertEquals(TimeClass.Classical, poolsWith(TimeClass.Classical).last())
        assertEquals(3, poolsWith(TimeClass.Unknown).size)
    }

    @Test
    fun `rules of the name`() {
        assertEquals("Anna B", ProfileRules.name("  Anna   B "))
        assertEquals("Use at least 3 characters.", ProfileRules.nameProblem(" a "))
        assertEquals("Use 24 characters or fewer.", ProfileRules.nameProblem("x".repeat(25)))
        assertEquals("Letters, numbers, spaces, dots and dashes only.", ProfileRules.nameProblem("Anna_B"))
        assertNull(ProfileRules.nameProblem("Zoë-Marie 2."))
    }

    @Test
    fun `rules of the bio`() {
        assertEquals("one two", ProfileRules.bio(" one \n\n two "))
        assertEquals("No links in your bio.", ProfileRules.bioProblem("see chess.com"))
        assertEquals("No links in your bio.", ProfileRules.bioProblem("HTTPS://x"))
        assertNull(ProfileRules.bioProblem("I like 1.e4 and e.g. the Vienna."))
        assertEquals("Keep it to 160 characters.", ProfileRules.bioProblem("x".repeat(161)))
    }

    @Test
    fun `countries are found without accents`() {
        assertTrue(Countries.all.size > 240)
        assertEquals("India", Countries.name("IN"))
        assertTrue(Countries.search("cote").any { it.code == "CI" })
        assertEquals(listOf("DE"), Countries.search("Germany").map { it.code })
        assertTrue(Countries.search("nowhere").isEmpty())
    }
}
