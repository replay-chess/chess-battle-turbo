package tech.playchess.replaychess.feedback

import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcSound
import kotlin.test.Test
import kotlin.test.assertEquals

/** The cues of `:core:data` and those of the design system are two lists. They must stay the same one. */
class CuesTest {
    @Test
    fun `every cue plays the sound of its name, and no sound is left over`() {
        for (cue in SoundCue.entries) assertEquals(cue.name, cue.toDesign().name)
        assertEquals(RcSound.entries.map { it.name }.toSet(), SoundCue.entries.map { it.name }.toSet())
    }

    @Test
    fun `every cue has the vibration of its name, and none is left over`() {
        for (cue in HapticCue.entries) assertEquals(cue.name, cue.toDesign().name)
        assertEquals(RcHaptic.entries.map { it.name }.toSet(), HapticCue.entries.map { it.name }.toSet())
    }
}
