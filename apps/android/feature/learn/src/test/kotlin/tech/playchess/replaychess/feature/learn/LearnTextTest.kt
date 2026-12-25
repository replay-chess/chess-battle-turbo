package tech.playchess.replaychess.feature.learn

import kotlinx.coroutines.runBlocking
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.Visitor
import tech.playchess.replaychess.feature.learn.support.isReached
import tech.playchess.replaychess.feature.learn.support.soundOf
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LearnTextTest {
    private fun <T> data(request: ApiRequest<T>): T = runBlocking { FakeApi().send(request).data }

    @Test
    fun `numbers have a word and a thousands separator`() {
        assertEquals("1 legend", LearnText.count(1, "legend"))
        assertEquals("0 positions", LearnText.count(0, "position"))
        assertEquals("3,149 openings", LearnText.count(3_149, "opening"))
    }

    @Test
    fun `a line leaves out what is not there and never breaks before a dot or inside a short part`() {
        assertEquals("Linares · 1998", LearnText.line(" Linares ", null, "", "1998"))
        assertEquals("1\u00A0position\u00A0· 1\u00A0lesson", LearnText.breaking("1 position · 1 lesson"))
        assertEquals("Rosenwald Memorial, New York, 1956\u00A0· Black\u00A0to\u00A0move", LearnText.breaking("Rosenwald Memorial, New York, 1956 · Black to move"))
    }

    @Test
    fun `the lines about a legend`() {
        val card = data(CatalogApi.legends(null)).first { it.slug == "paul-morphy" }
        assertEquals("1837–1884 · Romantic · Attacking", LearnText.legendMeta(card))
        assertEquals("1 position · 1 lesson", LearnText.legendCounts(card))
        assertEquals("1 position", LearnText.legendCounts(card, showsLessons = false))
        assertEquals("1 lesson", LearnText.legendCounts(card.copy(positionsCount = 0)))
        assertEquals("0 positions", LearnText.legendCounts(card.copy(positionsCount = 0, lessonsCount = 0)))
        assertEquals("1837–1884 · New Orleans · Romantic era · Attacking", LearnText.legendFacts(data(CatalogApi.legend("paul-morphy", null))))
        assertEquals("Morphy", LearnText.shortName("Paul Morphy"))
    }

    @Test
    fun `the lines about a position`() {
        val position = data(CatalogApi.positions("legend-practice")).first { it.slug == "opera-game" }
        assertEquals("Paris Opera, 1858 · White to move", LearnText.positionRow(position))
        assertEquals("White to move", LearnText.positionRow(position.copy(event = null, year = null)))
        assertEquals("5+3 Blitz", LearnText.clockTag(position.tc))
        assertEquals("Kingside attack", LearnText.theme("kingsideAttack"))
        assertEquals("Mate in two", LearnText.theme("mate_in_two"))
        assertEquals("Wijk aan Zee · 1999 · Round 4", LearnText.event("Wijk aan Zee", 1999, "Round 4"))
    }

    @Test
    fun `a name is found by the beginnings of its words, without accents`() {
        assertTrue(LearnText.matches("José Raúl Capablanca", "raul cap"))
        assertTrue(LearnText.matches("Judit Polgár", "j pol"))
        assertTrue(LearnText.matches("Paul Morphy", "  "))
        assertFalse(LearnText.matches("Paul Morphy", "orphy"))
    }

    @Test
    fun `a search for moves goes without numbers and is never too long`() {
        assertEquals("e4 e5 nf3", LearnText.openingQuery("1. e4 e5 2.Nf3"))
        assertEquals("d4 nf6", LearnText.openingQuery("1.d4 1...Nf6"))
        assertEquals("c50", LearnText.openingQuery(" C50 "))
        assertEquals("grunfeld", LearnText.openingQuery("Grünfeld"))
        assertEquals(64, LearnText.openingQuery("a".repeat(200)).length)
    }

    @Test
    fun `an opening belongs to a family`() {
        assertEquals(EcoFamily.C, EcoFamily.of("C50"))
        assertEquals(EcoFamily.C, EcoFamily.of("c"))
        assertNull(EcoFamily.of(null))
        assertNull(EcoFamily.of("Z99"))
        assertEquals("A · Flank", EcoFamily.A.chip)
        assertEquals("C50 · Open game · 1.e4 e5 2.Nf3 Nc6 3.Bc4", LearnText.openingFacts(data(CatalogApi.opening("italian-game", null))))
    }

    @Test
    fun `a day in the future has not come`() {
        assertTrue(null.isReached(FakeClock.START))
        assertTrue("2026-12-24T18:30:00.000Z".isReached(FakeClock.START))
        assertFalse("2027-01-04T00:00:00.000Z".isReached(FakeClock.START))
    }

    @Test
    fun `every move has its sound`() {
        assertEquals(
            listOf(SoundCue.Move, SoundCue.Capture, SoundCue.Castle, SoundCue.Promote, SoundCue.Check, SoundCue.Check),
            listOf("Nf3", "Nxd7", "O-O-O", "e8=Q", "Bxf7+", "Rd8#").map(::soundOf),
        )
    }

    private fun viewer(scenario: String) = Viewer.of(FakeSession.state(scenario))

    @Test
    fun `everybody meets the right door`() {
        assertEquals(Visitor.Member, viewer("member-default").visitor)
        assertEquals(Visitor.Out, viewer("signed-out").visitor)
        assertEquals(Visitor.None, viewer("non-member").visitor)
        assertEquals(Visitor.Lapsed, viewer("lapsed").visitor)
        assertEquals("Play vs Bot", viewer("trial").visitor.label("Play vs Bot", "Play"))
        assertEquals("Sign In to Play", viewer("signed-out").visitor.label("Play vs Bot", "Play"))
        assertEquals("Become a Member to Play", viewer("non-member").visitor.label("Play vs Bot", "Play"))
        assertEquals("Renew to Play", viewer("lapsed").visitor.label("Play vs Bot", "Play"))
        assertEquals(PaywallReason.TrialAvailable, viewer("non-member").paywall)
        assertEquals(PaywallReason.Paused, viewer("paused").paywall)
        assertEquals(PaywallReason.PaymentFailed, viewer("payment-failed").paywall)
        assertFalse(Viewer.of(SessionState.Loading).isKnown)
    }
}
