package tech.playchess.replaychess.feature.auth

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.AccountLookup
import tech.playchess.replaychess.core.data.model.AccountPreview
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.PurchaseState
import tech.playchess.replaychess.core.data.purchase.StoreOffers
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.feature.auth.onboarding.BandSuggestion
import tech.playchess.replaychess.feature.auth.onboarding.Candidate
import tech.playchess.replaychess.feature.auth.onboarding.FixtureLichess
import tech.playchess.replaychess.feature.auth.onboarding.Goal
import tech.playchess.replaychess.feature.auth.onboarding.LichessFailure
import tech.playchess.replaychess.feature.auth.onboarding.Lookup
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingContent
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingState
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingViewModel
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingWork
import tech.playchess.replaychess.feature.auth.onboarding.RatingBand
import tech.playchess.replaychess.feature.auth.onboarding.Waiting
import tech.playchess.replaychess.feature.auth.signin.AuthField
import tech.playchess.replaychess.feature.auth.signin.AuthFlowContent
import tech.playchess.replaychess.feature.auth.signin.AuthFlowState
import tech.playchess.replaychess.feature.auth.signin.AuthFlowViewModel
import tech.playchess.replaychess.feature.auth.signin.AuthFailure
import tech.playchess.replaychess.feature.auth.signin.AuthHelp
import tech.playchess.replaychess.feature.auth.signin.AuthPage
import tech.playchess.replaychess.feature.auth.signin.AuthProblem
import tech.playchess.replaychess.feature.auth.signin.AuthWork
import tech.playchess.replaychess.feature.auth.signin.FixtureAuthGateway
import tech.playchess.replaychess.feature.auth.signin.SignInCompany
import tech.playchess.replaychess.feature.auth.signin.StepUpMethod
import tech.playchess.replaychess.feature.auth.stepup.StepUpContent
import tech.playchess.replaychess.feature.auth.stepup.StepUpPage
import tech.playchess.replaychess.feature.auth.stepup.StepUpState
import tech.playchess.replaychess.feature.auth.stepup.StepUpViewModel

/** The address of the fixtures' member. */
private const val EMAIL = "knightowl_88@example.com"
private val companies = listOf(SignInCompany.Google)

private fun auth(
    state: AuthFlowState,
    email: String = "",
    password: String = "",
    code: String = "",
    waiting: AppRoute? = null,
): @Composable () -> Unit = {
    val model = AuthFlowViewModel(FixtureAuthGateway(), SavedStateHandle()).also {
        it.email.setTextAndPlaceCursorAtEnd(email)
        it.password.setTextAndPlaceCursorAtEnd(password)
        it.code.setTextAndPlaceCursorAtEnd(code)
    }
    CompositionLocalProvider(LocalNavigator provides FakeNavigator(waiting)) { AuthFlowContent(state, model) {} }
}

private fun stepUp(state: StepUpState, answer: String = ""): @Composable () -> Unit = {
    val model = StepUpViewModel(state.purpose, FixtureAuthGateway()).also { it.answer.setTextAndPlaceCursorAtEnd(answer) }
    Column(Modifier.padding(RcSpacing.sheetPadding)) { StepUpContent(state, model) {} }
}

private val methods = listOf(StepUpMethod.EmailCode("idn_1", "k•••@example.com"), StepUpMethod.Password)
private val asking = StepUpState("delete your account", StepUpPage.Asking(methods[0]), methods)

internal val authLooks: Map<String, @Composable () -> Unit> = mapOf(
    "auth-welcome" to auth(AuthFlowState(AuthPage.Welcome, companies = companies)),
    "auth-signin" to auth(AuthFlowState(AuthPage.SignIn, companies = companies)),
    "auth-signin-both" to auth(AuthFlowState(AuthPage.SignIn, companies = SignInCompany.entries)),
    "auth-signin-link" to auth(AuthFlowState(AuthPage.SignIn, companies = companies), waiting = AppRoute.Tournament("christmas-eve-arena")),
    "auth-signin-wrong" to auth(
        AuthFlowState(
            AuthPage.SignIn,
            problem = AuthProblem(AuthFailure.WrongPassword.message, AuthField.Password, "not the password", AuthHelp.ResetPassword),
            companies = companies,
        ),
        EMAIL,
        "not the password",
    ),
    "auth-signin-working" to auth(AuthFlowState(AuthPage.SignIn, AuthWork.Form, companies = companies), EMAIL, "a long password"),
    "auth-signin-locked" to auth(AuthFlowState(AuthPage.SignIn, companies = companies, secondsLocked = 95), EMAIL, "a long password"),
    "auth-signup" to auth(AuthFlowState(AuthPage.SignUp, companies = companies)),
    "auth-signup-offline" to auth(
        AuthFlowState(AuthPage.SignUp, problem = AuthProblem(AuthFailure.Unreachable.message), companies = emptyList()), EMAIL, "a long password",
    ),
    "auth-verify" to auth(AuthFlowState(AuthPage.VerifyEmail(EMAIL), secondsToNextCode = 42), code = "4242"),
    "auth-device-wrong" to auth(
        AuthFlowState(AuthPage.DeviceCode(EMAIL), problem = AuthProblem(AuthFailure.WrongCode.message, AuthField.Code, "123456")), code = "123456",
    ),
    "auth-reset" to auth(AuthFlowState(AuthPage.ResetEmail), EMAIL),
    "auth-reset-code" to auth(AuthFlowState(AuthPage.ResetPassword(EMAIL), secondsToNextCode = 12), password = "another long password"),
    "auth-reset-done" to auth(AuthFlowState(AuthPage.ResetDone)),
    "stepup-code" to stepUp(asking, "42"),
    "stepup-wrong" to stepUp(asking.copy(problem = StepUpViewModel.words(AuthFailure.WrongCode), about = "111111"), "111111"),
    "stepup-password" to stepUp(asking.copy(page = StepUpPage.Asking(StepUpMethod.Password))),
    "stepup-choosing" to stepUp(asking.copy(page = StepUpPage.Choosing)),
    "stepup-loading" to stepUp(StepUpState("delete your account")),
    "stepup-unavailable" to stepUp(StepUpState("delete your account", StepUpPage.Unavailable)),
)

private val newcomer = fixtureOf<MeData>("new-user", "GET_api_me")
private val linked = fixtureOf<MeData>("non-member", "GET_api_me")
private val onTrial = fixtureOf<MeData>("trial", "GET_api_me")
private val found = fixtureOf<AccountLookup>("new-user", "POST_api_accounts_chesscom_lookup")
private val preview = fixtureOf<AccountPreview>("member-default", "GET_api_accounts_chesscom_preview")
private val sold = PurchaseState(isOpen = true, offers = StoreOffers.Ready(FixtureStore.PRODUCTS))

private fun onboarding(state: OnboardingState, name: String = ""): @Composable () -> Unit = {
    val api = FakeApi()
    val session = FakeSession(state.me)
    val scope = CoroutineScope(Dispatchers.Main)
    val returns = LichessReturns("https://site.test")
    val model = OnboardingViewModel(
        state.step,
        api,
        session,
        PurchaseCenter(false, FixtureStore(), api, session, FakeAnalytics(), scope),
        FixtureLichess(returns),
        returns,
        FakePreferences(),
        FakeAnalytics(),
        FakeClock(1_798_137_000_000),
        AppConfig("https://site.test", "", "", "dev", "1", 1, storePurchases = true),
        SavedStateHandle(),
        scope,
    )
    model.username.setTextAndPlaceCursorAtEnd(name)
    OnboardingContent(state, model)
}

private fun at(step: OnboardingStep, me: MeData = linked) = OnboardingState(step, me, sold)

private val level = at(OnboardingStep.Level).copy(
    band = RatingBand.From800,
    suggestion = BandSuggestion.of(found.ratings, AccountProvider.ChessCom),
)

internal val onboardingLooks: Map<String, @Composable () -> Unit> = mapOf(
    "on-welcome" to onboarding(at(OnboardingStep.Welcome, newcomer)),
    "on-link" to onboarding(at(OnboardingStep.Link, newcomer)),
    "on-link-found" to onboarding(
        at(OnboardingStep.Link, newcomer).copy(lookup = Lookup.Found(found), lookedUp = found.profile.username), found.profile.username,
    ),
    "on-link-notfound" to onboarding(
        at(OnboardingStep.Link, newcomer).copy(lookup = Lookup.NotFound("knightowl_8"), lookedUp = "knightowl_8"), "knightowl_8",
    ),
    "on-link-limited" to onboarding(at(OnboardingStep.Link, newcomer).copy(lookup = Lookup.Limited, secondsLeft = 42), "knightowl_88"),
    "on-link-elsewhere" to onboarding(
        at(OnboardingStep.Link, newcomer).copy(
            lookup = Lookup.LinkedElsewhere, lookedUp = "knightowl_88", lichessProblem = LichessFailure.Denied.message,
        ),
        "knightowl_88",
    ),
    "on-link-linked" to onboarding(at(OnboardingStep.Link)),
    "on-confirm" to onboarding(
        at(OnboardingStep.Confirm, newcomer).copy(
            candidate = Candidate(AccountProvider.ChessCom, preview.account, Candidate.Recent.Games(preview.recent.orEmpty())),
        ),
    ),
    "on-confirm-loading" to onboarding(at(OnboardingStep.Confirm, newcomer).copy(candidate = Candidate(AccountProvider.Lichess))),
    "on-confirm-problem" to onboarding(
        at(OnboardingStep.Confirm, newcomer).copy(
            candidate = Candidate(
                AccountProvider.ChessCom,
                preview.account,
                Candidate.Recent.Unavailable,
                problem = OnboardingViewModel.LINKED_ELSEWHERE,
                isLinkedElsewhere = true,
            ),
        ),
    ),
    "on-level" to onboarding(level),
    "on-level-new" to onboarding(at(OnboardingStep.Level, newcomer).copy(band = RatingBand.NewToChess)),
    "on-goals" to onboarding(at(OnboardingStep.Goals).copy(goals = Goal.entries.toSet(), minutes = 20)),
    "on-goals-none" to onboarding(at(OnboardingStep.Goals).copy(goals = emptySet())),
    "on-plan" to onboarding(at(OnboardingStep.Plan)),
    "on-plan-yearly" to onboarding(at(OnboardingStep.Plan).copy(plan = StorePlan.Yearly, planProblem = PurchaseAnswer.Failed.message)),
    "on-plan-loading" to onboarding(at(OnboardingStep.Plan).copy(purchases = PurchaseState(isOpen = true, offers = StoreOffers.Loading))),
    "on-plan-unavailable" to onboarding(at(OnboardingStep.Plan).copy(purchases = PurchaseState(isOpen = true, offers = StoreOffers.Unavailable))),
    "on-plan-closed" to onboarding(at(OnboardingStep.Plan).copy(purchases = PurchaseState(isOpen = false))),
    "on-activating" to onboarding(at(OnboardingStep.Activating)),
    "on-activating-server" to onboarding(at(OnboardingStep.Activating).copy(waiting = Waiting.Server)),
    "on-activating-approval" to onboarding(at(OnboardingStep.Activating).copy(waiting = Waiting.Approval)),
    "on-done" to onboarding(at(OnboardingStep.Done, onTrial).copy(canLeave = true, imports = fixtureOf("member-default", "GET_api_import_status"))),
    "on-done-working" to onboarding(at(OnboardingStep.Done, onTrial).copy(work = OnboardingWork.Saving)),
)
