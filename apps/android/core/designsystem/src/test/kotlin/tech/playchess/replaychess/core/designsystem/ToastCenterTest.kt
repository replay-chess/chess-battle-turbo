package tech.playchess.replaychess.core.designsystem

import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastCenter
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertSame

class ToastCenterTest {
    private var time = 0L
    private val toasts = RcToastCenter { time }
    private val challenge = RcToast("Vera challenges you", actionLabel = "Accept", id = "chl:A", millis = 60_000)

    /** Time passes as on a screen: the host ends every turn when it is due. */
    private fun pass(millis: Long) {
        val end = time + millis
        while (toasts.current != null && time + toasts.untilTurnIsOver() <= end) {
            time += toasts.untilTurnIsOver()
            toasts.turnIsOver()
        }
        time = end
    }

    private fun show(vararg texts: String) = texts.forEach { toasts.show(RcToast(it)) }

    private val shown get() = toasts.current?.text
    private val queue get() = toasts.waiting.map { it.text }

    @Test
    fun `each kind has its time, and a toast can have its own`() {
        assertEquals(8_000, RcToast("a", RcToastKind.Error).millis)
        toasts.show(challenge)
        pass(59_000)
        assertSame(challenge, toasts.current)
        pass(1_000)
        assertNull(toasts.current)
        show("Link copied.")
        pass(2_900)
        assertEquals("Link copied.", shown)
        pass(100)
        assertNull(toasts.current)
    }

    @Test
    fun `several at once are all seen, in order, each for its time`() {
        show("One")
        toasts.show(RcToast("Two", RcToastKind.Error))
        show("Three")
        assertEquals("One" to listOf("Two", "Three"), shown to queue)
        pass(3_000)
        // An error gives way after six seconds when somebody waits.
        assertEquals("Two", shown)
        pass(5_900)
        assertEquals("Two", shown)
        pass(200)
        assertEquals("Three", shown)
        pass(3_000)
        assertNull(toasts.current)
    }

    @Test
    fun `one that stays long gives way after its turn and comes back for the rest`() {
        toasts.show(challenge)
        pass(2_000)
        show("Link copied.")
        assertEquals("chl:A", toasts.current?.id)
        assertEquals(4_000, toasts.untilTurnIsOver())
        pass(4_000)
        assertEquals("Link copied.", shown)
        pass(3_000)
        assertEquals("chl:A", toasts.current?.id)
        // It was told already: only its first turn is announced.
        assertEquals(true, toasts.turn?.isTold)
        assertEquals(54_000, toasts.untilTurnIsOver())
        // Its turn is long over: a new one is shown at once.
        pass(20_000)
        show("Undone.")
        pass(0)
        assertEquals("Undone.", shown)
        pass(3_000 + 33_000)
        assertEquals("chl:A", toasts.current?.id)
        pass(1_000)
        assertNull(toasts.current)
    }

    @Test
    fun `the same id takes the place of the older one, shown or waiting`() {
        toasts.show(RcToast("One player joined", id = "room"))
        toasts.show(RcToast("Draw declined", id = "game"))
        show("Last")
        pass(2_000)
        toasts.show(RcToast("Two players joined", id = "room"))
        toasts.show(RcToast("Draw accepted", id = "game"))
        assertEquals("Two players joined" to listOf("Draw accepted", "Last"), shown to queue)
        // Its time starts again.
        pass(2_000)
        assertEquals("Two players joined", shown)
        // The same words are the same message; two with a button are two.
        show("Last")
        assertEquals(2, queue.size)
        repeat(2) { toasts.show(RcToast("Position removed.", RcToastKind.Undo, "Undo") {}) }
        assertEquals(4, queue.size)
        assertNotEquals(RcToast("x", actionLabel = "Undo").id, RcToast("x", actionLabel = "Undo").id)
    }

    @Test
    fun `an old one cannot close the new one, and closing goes on to the next`() {
        val old = RcToast("One", id = "same")
        toasts.show(old)
        toasts.show(RcToast("Two", id = "same"))
        toasts.close(old)
        assertEquals("Two", shown)
        show("Three")
        toasts.show(RcToast("Four", id = "four"))
        toasts.current?.let(toasts::close)
        assertEquals("Three", shown)
        toasts.close("four")
        assertEquals(emptyList(), queue)
        toasts.closeAll()
        assertNull(toasts.current)
        show("Five", "Six")
        toasts.closeAll()
        assertEquals(null to emptyList(), shown to queue)
    }

    @Test
    fun `the phone can ask for more time`() {
        toasts.timeFor = { if (it.actionLabel != null) 20_000 else it.millis }
        toasts.show(RcToast("Position removed.", RcToastKind.Undo, "Undo") {})
        pass(19_000)
        assertEquals("Position removed.", shown)
        pass(1_000)
        assertNull(toasts.current)
    }
}
