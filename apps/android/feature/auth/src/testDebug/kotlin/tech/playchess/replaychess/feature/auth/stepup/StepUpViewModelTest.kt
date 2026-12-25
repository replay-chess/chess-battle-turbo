package tech.playchess.replaychess.feature.auth.stepup

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.feature.auth.signin.AuthFailure
import tech.playchess.replaychess.feature.auth.signin.FixtureAuthGateway
import tech.playchess.replaychess.feature.auth.signin.StepUpMethod

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class StepUpViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val gateway = FixtureAuthGateway(pauseMillis = 10)
    private val email = StepUpMethod.EmailCode("idn_1", "k•••@example.com")

    @Before fun start() = Dispatchers.setMain(dispatcher)

    @After fun stop() = Dispatchers.resetMain()

    @Test
    fun `a code is sent at once, a wrong one says so, the right one confirms`() = runTest(dispatcher) {
        val model = StepUpViewModel("delete your account", gateway)
        assertEquals(StepUpPage.Loading, model.state.value.page)
        advanceUntilIdle()
        assertEquals(StepUpPage.Asking(email), model.state.value.page)
        assertEquals("To delete your account, confirm it’s you. We sent a 6-digit code to k•••@example.com.", model.state.value.lead)
        model.confirm("111111")
        advanceUntilIdle()
        assertEquals("That code isn’t right. Check it and try again.", model.state.value.problem)
        model.sendAgain()
        advanceUntilIdle()
        assertEquals("We sent a new code.", model.state.value.note)
        assertNull(model.state.value.problem)
        model.confirm(FixtureAuthGateway.CODE)
        advanceUntilIdle()
        assertEquals(StepUpPage.Confirmed, model.state.value.page)
    }

    @Test
    fun `another way can be chosen`() = runTest(dispatcher) {
        val model = StepUpViewModel("sign out everywhere", gateway)
        advanceUntilIdle()
        model.showChoices()
        assertEquals(StepUpPage.Choosing, model.state.value.page)
        model.choose(StepUpMethod.Password)
        assertEquals("To sign out everywhere, confirm it’s you.", model.state.value.lead)
        model.answer.setTextAndPlaceCursorAtEnd("long enough password")
        model.confirm()
        advanceUntilIdle()
        assertEquals(StepUpPage.Confirmed, model.state.value.page)
        assertEquals("", model.answer.text.toString())
    }

    @Test
    fun `a password that was typed is gone when the sheet is closed`() = runTest(dispatcher) {
        val model = StepUpViewModel("sign out everywhere", gateway)
        advanceUntilIdle()
        model.choose(StepUpMethod.Password)
        model.answer.setTextAndPlaceCursorAtEnd("long enough password")
        model.forget()
        assertEquals("", model.answer.text.toString())
    }

    @Test
    fun `without any way, and without a network`() = runTest(dispatcher) {
        gateway.stepUpMethods = emptyList()
        val nothing = StepUpViewModel("delete your account", gateway)
        advanceUntilIdle()
        assertEquals(StepUpPage.Unavailable, nothing.state.value.page)
        gateway.nextFailure = AuthFailure.Unreachable
        gateway.stepUpMethods = listOf(StepUpMethod.Password)
        val offline = StepUpViewModel("delete your account", gateway)
        advanceUntilIdle()
        assertEquals(StepUpPage.Failed(AuthFailure.Unreachable.message), offline.state.value.page)
        offline.start()
        advanceUntilIdle()
        assertEquals(StepUpPage.Asking(StepUpMethod.Password), offline.state.value.page)
    }

    @Test
    fun `whoever asks waits for the sheet, and a second question does not cover the first`() = runTest(dispatcher) {
        val desk = StepUpDesk()
        val first = async { desk.confirm("delete your account") }
        runCurrent()
        assertEquals("delete your account", desk.question.value?.purpose)
        assertEquals(StepUpAnswer.Unavailable, desk.confirm("sign out everywhere"))
        desk.question.value?.answer?.complete(StepUpAnswer.Cancelled)
        assertEquals(StepUpAnswer.Cancelled, first.await())
        assertNull(desk.question.value)
    }
}
