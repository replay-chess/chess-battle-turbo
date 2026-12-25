package tech.playchess.replaychess.shell

import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.NoticeArea
import tech.playchess.replaychess.core.data.model.NoticeMode
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.UserRole
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.navigation.Gate
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GateTest {
    private val device = DevicePreferences()

    private val work = SystemNotice(
        id = "n1",
        mode = NoticeMode.Active,
        startsAt = "2026-11-20T14:00:00.000Z",
        endsAt = "2026-11-20T15:00:00.000Z",
        affects = listOf(NoticeArea.All),
    )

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
        assertNull(gateOf(SessionState.Connecting("u1"), device))
    }

    @Test
    fun `an old version is stopped everywhere, planned work only outside a game`() {
        val state = ShellState(me(onboarded = true), server = ServerState(notice = work))
        assertEquals(Cover.Maintenance(work), state.cover(isDecided = true, showsGame = false))
        assertNull(state.cover(isDecided = true, showsGame = true))
        assertNull(state.copy(server = ServerState(work, passedNotice = "n1")).cover(isDecided = true, showsGame = false))
        assertNull(state.copy(server = ServerState(work.copy(affects = listOf(NoticeArea.Coach)))).cover(isDecided = true, showsGame = false))
        val old = state.copy(server = ServerState(work, updateRequired = UpdateRequired(null, null)))
        assertEquals(Cover.Update(null), old.cover(isDecided = true, showsGame = true))
    }

    @Test
    fun `somebody who runs the service gets past the planned work`() {
        val admin = SessionState.SignedIn(MeData(MeUser("u1", role = UserRole.Admin, onboarded = true), Entitlement()))
        assertNull(ShellState(admin, server = ServerState(work)).cover(isDecided = true, showsGame = false))
    }

    @Test
    fun `the sign-in screen stays while the account is loaded for the first time`() {
        val connecting = SessionState.Connecting("u1")
        assertEquals(Cover.Launch, ShellState().cover(isDecided = false, showsGame = false))
        assertEquals(Cover.Launch, ShellState(connecting).cover(isDecided = false, showsGame = false))
        assertNull(ShellState(connecting).cover(isDecided = true, showsGame = false))
        val failed = connecting.copy(error = ApiError(ApiErrorCode.INTERNAL, status = 500))
        assertEquals(Cover.NoAccount(failed.error!!), ShellState(failed).cover(isDecided = true, showsGame = false))
    }

    @Test
    fun `a dot on Train only for a weakness profile that is ready and switched on`() {
        fun dot(ready: Boolean, isOn: Boolean) = ShellState(
            SessionState.SignedIn(
                MeData(MeUser("u1"), Entitlement(), flags = mapOf("weakness" to isOn), badges = Badges(bankDue = 9, weaknessReady = ready)),
            ),
        ).trainDot
        assertTrue(dot(ready = true, isOn = true))
        assertFalse(dot(ready = false, isOn = true))
        assertFalse(dot(ready = true, isOn = false))
    }
}
