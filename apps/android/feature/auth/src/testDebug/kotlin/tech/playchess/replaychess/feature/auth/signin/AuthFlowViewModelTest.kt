package tech.playchess.replaychess.feature.auth.signin

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class AuthFlowViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val gateway = FixtureAuthGateway(pauseMillis = 10)

    @Before fun start() = Dispatchers.setMain(dispatcher)

    @After fun stop() = Dispatchers.resetMain()

    private fun TestScope.model(
        page: AuthPage = AuthPage.SignIn, home: AuthPage? = AuthPage.Welcome, saved: SavedStateHandle = SavedStateHandle(),
    ) =
        AuthFlowViewModel(gateway, saved).also {
            it.clock = { testScheduler.currentTime }
            it.open(page, home)
            runCurrent()
        }

    private fun AuthFlowViewModel.type(email: String, password: String = "") {
        this.email.setTextAndPlaceCursorAtEnd(email)
        this.password.setTextAndPlaceCursorAtEnd(password)
    }

    private val AuthFlowViewModel.page get() = state.value.page
    private val AuthFlowViewModel.problem get() = state.value.problem

    @Test
    fun `a known person signs in on a new phone, and spaces around the address do not matter`() = runTest(dispatcher) {
        val model = model()
        model.type("  anna@example.com ", "long enough password")
        model.submit()
        assertEquals(AuthWork.Form, model.state.value.work)
        advanceUntilIdle()
        assertEquals("anna@example.com", model.email.text.toString())
        assertEquals(AuthPage.DeviceCode("anna@example.com"), model.page)
        model.submit(FixtureAuthGateway.EXPIRED)
        advanceTimeBy(20)
        runCurrent()
        // The old one is worthless, so a new one can be sent at once.
        assertEquals(0, model.state.value.secondsToNextCode)
        assertEquals("This code has expired. Send a new one below.", model.problem?.message)
        model.submit(FixtureAuthGateway.CODE)
        advanceUntilIdle()
        assertTrue(model.state.value.isDone)
        assertNull(model.problem)
    }

    @Test
    fun `the app was stopped while somebody read the email`() = runTest(dispatcher) {
        val saved = SavedStateHandle()
        model(saved = saved).run {
            show(AuthPage.SignUp)
            type("anna@example.com", "long enough password")
            submit()
            advanceUntilIdle()
        }
        val model = model(AuthPage.Welcome, saved = saved)
        assertEquals(AuthPage.VerifyEmail("anna@example.com"), model.page)
        advanceUntilIdle()
        assertEquals("resume NewAccount", gateway.calls.last())
        model.submit(FixtureAuthGateway.CODE)
        advanceUntilIdle()
        assertTrue(model.state.value.isDone)
        // Much later: the attempt is over, the address is still there.
        gateway.isWaiting = false
        val late = model(AuthPage.Welcome, saved = saved)
        advanceUntilIdle()
        assertEquals(AuthPage.SignUp, late.page)
        assertEquals("anna@example.com", late.email.text.toString())
        assertEquals(AuthPage.Welcome, model(AuthPage.Welcome, saved = saved).page)
    }

    @Test
    fun `whoever leaves while something is sent stays where they went`() = runTest(dispatcher) {
        val model = model()
        model.type("anna@example.com", "long enough password")
        model.submit()
        advanceTimeBy(5)
        model.back()
        assertEquals(AuthPage.Welcome, model.page)
        model.show(AuthPage.SignUp)
        model.type("anna@example.com", "long enough password")
        model.submit()
        advanceTimeBy(7)
        runCurrent()
        assertEquals(AuthWork.Form, model.state.value.work)
        advanceUntilIdle()
        assertEquals(AuthPage.VerifyEmail("anna@example.com"), model.page)
        assertFalse(model.state.value.isBusy)
    }

    @Test
    fun `nothing is sent while the form is not complete`() = runTest(dispatcher) {
        val model = model()
        val before = gateway.calls.size
        model.submit()
        assertEquals("Enter your email address.", model.problem?.message)
        model.type("anna@nowhere")
        model.submit()
        assertEquals("Enter a valid email address.", model.problem?.message)
        model.type("anna@example.com")
        model.submit()
        assertEquals(AuthProblem("Enter your password.", AuthField.Password), model.problem)
        advanceUntilIdle()
        assertEquals(before, gateway.calls.size)
    }

    @Test
    fun `a wrong password leads to a new one, an unknown address to a new account`() = runTest(dispatcher) {
        val model = model()
        model.type("anna@example.com", "wrong")
        model.submit()
        advanceUntilIdle()
        assertEquals(AuthHelp.ResetPassword, model.problem?.help)
        assertEquals(AuthField.Password, model.problem?.field)
        model.type("nobody@example.com", "long enough password")
        model.submit()
        advanceUntilIdle()
        assertEquals(AuthHelp.CreateAccount, model.problem?.help)
        model.show(AuthPage.SignUp)
        assertEquals("nobody@example.com", model.email.text.toString())
        assertNull(model.problem)
    }

    @Test
    fun `too many attempts lock the form until the time is over`() = runTest(dispatcher) {
        val model = model()
        model.type("locked@example.com", "long enough password")
        model.submit()
        advanceTimeBy(20)
        runCurrent()
        assertEquals(95, model.state.value.secondsLocked)
        val calls = gateway.calls.size
        model.submit()
        advanceTimeBy(50_000)
        runCurrent()
        assertEquals(45, model.state.value.secondsLocked)
        assertEquals(calls, gateway.calls.size)
        advanceUntilIdle()
        assertFalse(model.state.value.isLocked)
    }

    @Test
    fun `a new account is proven with the code of the email`() = runTest(dispatcher) {
        val model = model(AuthPage.SignUp)
        model.type("new@example.com", "long enough password")
        model.submit()
        advanceTimeBy(20)
        runCurrent()
        assertEquals(AuthPage.VerifyEmail("new@example.com"), model.page)
        assertEquals(60, model.state.value.secondsToNextCode)
        model.submit("111111")
        advanceTimeBy(20)
        runCurrent()
        assertEquals(AuthField.Code, model.problem?.field)
        // Not yet.
        model.resend()
        assertNull(model.state.value.work)
        advanceTimeBy(60_000)
        runCurrent()
        model.resend()
        assertEquals(AuthWork.Resend, model.state.value.work)
        advanceTimeBy(20)
        runCurrent()
        model.submit(FixtureAuthGateway.CODE)
        advanceUntilIdle()
        assertTrue(model.state.value.isDone)
    }

    @Test
    fun `another address keeps the sign-up that waits`() = runTest(dispatcher) {
        val model = model(AuthPage.SignUp)
        model.type("typo@example.com", "long enough password")
        model.submit()
        advanceUntilIdle()
        model.changeEmail()
        assertEquals(AuthPage.SignUp, model.page)
        model.password.setTextAndPlaceCursorAtEnd("long enough password")
        model.email.setTextAndPlaceCursorAtEnd("right@example.com")
        gateway.calls.clear()
        model.submit()
        advanceUntilIdle()
        assertEquals(AuthPage.VerifyEmail("right@example.com"), model.page)
        assertEquals(1, gateway.calls.size)
        assertTrue(gateway.calls.single(), gateway.calls.single().startsWith("changeSignUp"))
    }

    @Test
    fun `a new password ends with a page of its own, and X enters the app from there`() = runTest(dispatcher) {
        val model = model(AuthPage.ResetEmail, home = null)
        model.type("anna@example.com")
        model.submit()
        advanceUntilIdle()
        assertEquals(AuthPage.ResetPassword("anna@example.com"), model.page)
        model.password.setTextAndPlaceCursorAtEnd("another long password")
        model.submit(FixtureAuthGateway.CODE)
        advanceUntilIdle()
        assertEquals(AuthPage.ResetDone, model.page)
        assertFalse(model.state.value.isDone)
        assertTrue(model.close())
        assertTrue(model.state.value.isDone)
        assertEquals("enter", gateway.calls.last())
    }

    @Test
    fun `X leads to the first screen, or closes the flow where it was opened from another one`() = runTest(dispatcher) {
        val first = model(AuthPage.SignUp)
        assertTrue(first.close())
        assertEquals(AuthPage.Welcome, first.page)
        val asked = model(AuthPage.SignIn, home = null)
        assertFalse(asked.close())
    }

    @Test
    fun `a closed Google sheet says so, and an instance without a company offers none`() = runTest(dispatcher) {
        gateway.offered = listOf(SignInCompany.Google)
        val model = model()
        advanceUntilIdle()
        assertEquals(listOf(SignInCompany.Google), model.state.value.companies)
        gateway.nextFailure = AuthFailure.Cancelled
        model.signIn(SignInCompany.Google)
        assertEquals(AuthWork.With(SignInCompany.Google), model.state.value.work)
        advanceUntilIdle()
        assertEquals("Google sign-in was cancelled.", model.problem?.message)
        assertNull(model.problem?.field)
    }

    @Test
    fun `the answers of Clerk in our words`() {
        assertEquals(AuthFailure.TooManyAttempts(1800), AuthFailure.of("user_locked", wait = 1800))
        assertEquals(AuthFailure.WeakPassword(15), AuthFailure.of("form_password_length_too_short", text = "Passwords must be 15 characters or more."))
        assertEquals("Use 15 or more characters. Common passwords aren’t allowed.", AuthFailure.WeakPassword(15).message)
        assertEquals(AuthFailure.WrongCode, AuthFailure.of("form_param_format_invalid", field = "code"))
        assertEquals(AuthFailure.InvalidEmail, AuthFailure.of("form_param_format_invalid", field = "identifier"))
        assertEquals(AuthFailure.NoPassword, AuthFailure.of("strategy_for_user_invalid"))
        assertEquals(AuthFailure.Unreachable, AuthFailure.of("network_error"))
        assertEquals(AuthFailure.Other, AuthFailure.of("something_new"))
        assertEquals("1:05", AuthFlowViewModel.clockText(65))
    }
}
