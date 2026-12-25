package tech.playchess.replaychess.core.chess.rules

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** `packages/game-core/test/timeClass.test.ts`. */
class TimeControlTest {
    @Test
    fun `the nine presets, their labels and pools`() {
        val labels = TimeControl.PRESETS.map { it.fullLabel }
        val expected = listOf(
            "Bullet 1+0", "Bullet 2+1", "Blitz 3+0", "Blitz 3+2", "Blitz 5+0", "Blitz 5+3", "Rapid 10+0", "Rapid 15+10", "Rapid 30+0",
        )
        assertEquals(expected, labels)
        assertEquals(TimeClass.CLASSICAL, TimeControl(1_800, 0).timeClass)
        assertEquals("classical", TimeClass.CLASSICAL.wire)
        assertEquals("classical", TimeClass.DAILY.wire)
        assertEquals(TimeControl(300, 3), TimeControl.preset("5+3"))
        assertNull(TimeControl.preset("10+5"))
        assertNull(TimeControl.preset("toString"))
        assertTrue(TimeControl(600, 0).isPreset)
        assertEquals("5 min + 3 s per move", TimeControl(300, 3).longLabel)
        assertEquals("1 min per side", TimeControl(60, 0).longLabel)
        assertEquals("30 min per side", TimeControl(1_800, 0).longLabel)
        assertEquals("15 min + 10 s per move", TimeControl(900, 10).longLabel)
        assertEquals("45 s per side", TimeControl(45, 0).longLabel)
    }

    @Test
    fun `the edges of the time classes`() {
        val classes = mapOf(
            TimeControl(179, 0) to TimeClass.BULLET,
            TimeControl(180, 0) to TimeClass.BLITZ,
            TimeControl(479, 0) to TimeClass.BLITZ,
            TimeControl(480, 0) to TimeClass.RAPID,
            TimeControl(1_499, 0) to TimeClass.RAPID,
            TimeControl(1_500, 0) to TimeClass.CLASSICAL,
            TimeControl(140, 1) to TimeClass.BLITZ,
        )
        for ((control, timeClass) in classes) assertEquals(timeClass, control.timeClass, "$control")
        assertEquals(TimeClass.UNTIMED, TimeClass.of(null))
        assertEquals("Untimed", TimeControl.fullLabel(null))
        assertEquals("15s+0", TimeControl(15, 0).label)
        assertNull(TimeClass.UNTIMED.pool)
        assertNull(TimeClass.ofWire("DAILY").pool)
        assertEquals(RatingPool.RAPID, TimeClass.ofWire("classical").pool)
        assertEquals(RatingPool.BLITZ, TimeClass.ofWire("blitz").pool)
        assertEquals(TimeClass.UNKNOWN, TimeClass.ofWire("hourglass"))
    }

    @Test
    fun `headers`() {
        val blitz = TimeControl(300, 3)
        fun live(control: TimeControl? = blitz, friend: Boolean = false, spectator: Boolean = false, rematch: Boolean = false, rated: Boolean? = null) =
            Descriptions.liveHeader(control, friend, spectator, rematch, rated)
        assertEquals("C41 · Philidor Defense", Descriptions.openingHeader("C41", "Philidor Defense"))
        assertEquals(
            "C41 · Philidor · Morphy vs Duke Karl / Count Isouard 1858",
            Descriptions.legendHeader("C41", "Philidor", "Morphy", "Duke Karl / Count Isouard", 1858),
        )
        assertEquals("vs Engine 1400 · unrated", Descriptions.botHeader(1_400))
        assertEquals("Blitz 5+3 · unrated", live())
        assertEquals("Friend game · 5+3", live(friend = true))
        assertEquals("Watching · Blitz 5+3", live(spectator = true, rated = true))
        assertEquals("Rematch · Blitz 5+3", live(friend = true, rematch = true))
        assertEquals("Rematch · Blitz 5+3 · rated", live(rematch = true, rated = true))
        assertEquals("Rematch · Blitz 5+3 · casual", live(friend = true, rematch = true, rated = false))
        assertEquals("Blitz 5+3 · rated", live(rated = true))
        assertEquals("Blitz 5+3 · casual", live(rated = false))
        assertEquals("Rapid 30+0 · casual", live(TimeControl(1_800, 0), friend = true, rated = false))
        assertEquals("Friend game · untimed", live(control = null, friend = true))
    }

    @Test
    fun `material, initials and the study time`() {
        assertEquals("Only kings left", Descriptions.material("8/8/4k3/8/8/2K5/8/8 w - - 0 1"))
        assertEquals("King and knight vs king", Descriptions.material("8/8/4k3/8/8/2K5/8/5N2 w - - 0 1"))
        assertEquals("King and bishop vs king", Descriptions.material("8/8/4kb2/8/8/2K5/8/8 w - - 0 1"))
        assertEquals("MK", Descriptions.initials("martin_k"))
        assertEquals("KN", Descriptions.initials("knightowl_88"))
        assertEquals("?", Descriptions.initials(" 88 "))
        assertEquals(0, studySecondsFor(INITIAL_FEN))
        assertEquals(0, studySecondsFor("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 3 7"))
        assertEquals(30, studySecondsFor("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"))
        assertEquals("+3 material", Material.of("4k3/8/8/8/8/8/8/4KN2 w - - 0 1").label(Side.WHITE))
        assertEquals("", Material.of("4k3/8/8/8/8/8/8/4KN2 w - - 0 1").label(Side.BLACK))
    }

    @Test
    fun `the hint for a selected king`() {
        fun hint(rights: String) = Descriptions.selectionHint(Chess("r3k2r/8/8/8/8/8/8/R3K2R w $rights - 0 1"), Square.of("e1"))
        assertEquals("King selected · castling both ways is legal", hint("KQkq"))
        assertEquals("King selected · castling long is legal", hint("Q"))
        assertEquals("King selected · castling short is legal", hint("K"))
        assertNull(hint("-"))
        assertNull(Descriptions.selectionHint(Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"), Square.of("e8")))
        assertNull(Descriptions.selectionHint(Chess(), Square.of("e2")))
    }
}
