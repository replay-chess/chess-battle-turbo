package tech.playchess.replaychess.shell

import org.junit.Test
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.navigation.Gate
import kotlin.test.assertEquals
import kotlin.test.assertNull

class GateTest {
    private val device = DevicePreferences()

    private fun me(onboarded: Boolean = false, done: Boolean = false) =
        SessionState.SignedIn(MeData(MeUser("u1", onboarded = onboarded), Entitlement(), onboarding = OnboardingView(done = done)))

    @Test
    fun `the tabs open after the set-up, or after Not Now on this phone`() {
        assertNull(gateOf(SessionState.Loading, device))
        assertEquals(Gate.SignedOut, gateOf(SessionState.SignedOut, device))
        assertEquals(Gate.Onboarding, gateOf(me(), device))
        assertEquals(Gate.Open, gateOf(me(onboarded = true), device))
        assertEquals(Gate.Open, gateOf(me(done = true), device))
        assertEquals(Gate.Onboarding, gateOf(me(), device.copy(planDeclinedBy = listOf("u2"))))
        assertEquals(Gate.Open, gateOf(me(), device.copy(planDeclinedBy = listOf("u2", "u1"))))
    }
}
