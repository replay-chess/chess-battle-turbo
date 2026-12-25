package tech.playchess.replaychess.shell

import kotlin.test.Test
import kotlin.test.assertEquals

class InitialsTest {
    @Test
    fun `first letters of the first two words`() {
        val names = mapOf(
            "Mikhail Tal" to "MT",
            "knightowl_88" to "K",
            "  Jose  Raul Capablanca" to "JR",
            "@tal (GM)" to "TG",
            "7up" to "7",
            "" to "",
            "!!!" to "",
        )
        for ((name, initials) in names) assertEquals(initials, initialsOf(name), name)
    }
}
