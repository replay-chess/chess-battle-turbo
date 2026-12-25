package tech.playchess.replaychess.feature.auth.signin

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.nav.LocalIsFirstScreen
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCodeField
import tech.playchess.replaychess.core.designsystem.component.RcFeature
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcBrandLockup
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Sign in, sign up, codes and a new password (AU1 to AU5), as the app's first screen or above a public one. */
@Composable
internal fun AuthFlowScreen(page: AuthPage, returnTo: String? = null, model: AuthFlowViewModel = hiltViewModel()) {
    val navigator = LocalNavigator.current
    val isFirst = LocalIsFirstScreen.current
    val session = LocalAppServices.current.session
    // The first screen of the app is the welcome page, unless a link already waits for somebody to sign in.
    val start = if (isFirst && navigator.routeAfterSignIn == null) AuthPage.Welcome else page
    model.open(start, home = AuthPage.Welcome.takeIf { isFirst })
    LaunchedEffect(Unit) {
        // A link to the sign-in page, opened by somebody who is signed in.
        if (session.state.value is SessionState.SignedIn) {
            navigator.pop()
            if (returnTo != null) navigator.open(returnTo)
        }
    }
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(navigator.routeAfterSignIn) {
        if (navigator.routeAfterSignIn != null && state.page == AuthPage.Welcome) model.show(AuthPage.SignIn)
    }
    BackHandler(enabled = model.pageBelow(state.page) != null) { model.back() }
    AuthFlowContent(state, model, onClose = { if (!model.close()) navigator.pop() })
}

@Composable
internal fun AuthFlowContent(state: AuthFlowState, model: AuthFlowViewModel, onClose: () -> Unit) {
    val fade = RcMotion.fade.spec<Float>(RcTheme.reduceMotion)
    Column(
        Modifier
            .fillMaxSize()
            .background(RcTheme.colors.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top)),
    ) {
        RcTopBar(
            leading = { RcBrandLockup(Modifier.padding(start = RcSpacing.screenMargin)) },
            trailing = {
                if (state.page != AuthPage.Welcome) RcIconButton(RcIcon.Close, "Close", Modifier.testTag("auth-close"), onClick = onClose)
            },
        )
        AnimatedContent(state.page, Modifier.weight(1f).fillMaxWidth(), { fadeIn(fade) togetherWith fadeOut(fade) }, label = "page") { page ->
            // A page that fades away keeps its own words.
            val shown = if (page == state.page) state else state.copy(page = page, problem = null)
            when (page) {
                AuthPage.Welcome -> WelcomePage(model::show)
                AuthPage.SignIn -> Form("Sign In") { SignInPage(shown, model) }
                AuthPage.SignUp -> Form("Create Account") { SignUpPage(shown, model) }
                is AuthPage.VerifyEmail -> Form("Check Your Email") { CodePage(shown, model, page.sentTo, isNewAccount = true) }
                is AuthPage.DeviceCode -> Form("Confirm This Device") { CodePage(shown, model, page.sentTo, isNewAccount = false) }
                AuthPage.ResetEmail -> Form("Reset Password") { ResetEmailPage(shown, model) }
                is AuthPage.ResetPassword -> Form("Choose a New Password") { ResetPasswordPage(shown, model, page.sentTo) }
                AuthPage.ResetDone -> Form("Password Changed") { ResetDonePage(shown, model) }
            }
        }
    }
}

/** A column that is never wider than comfortable reading, centred on a tablet. */
@Composable
private fun Form(title: String, content: @Composable ColumnScope.() -> Unit) = Box(
    Modifier.fillMaxSize().semantics { paneTitle = title }.imePadding().verticalScroll(rememberScrollState()),
    contentAlignment = Alignment.TopCenter,
) {
    Column(
        Modifier
            .widthIn(max = RcSize.readableMaxWidth + RcSpacing.screenMargin * 2)
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(start = RcSpacing.screenMargin, end = RcSpacing.screenMargin, top = RcSpacing.s16, bottom = RcSpacing.s24),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        content = content,
    )
}

// Sign in and sign up

@Composable
private fun SignInPage(state: AuthFlowState, model: AuthFlowViewModel) {
    AuthTitle("Sign In", "Welcome back. Your games and Mistake Bank are where you left them.")
    LocalNavigator.current.routeAfterSignIn?.let { ReturnNote(it) }
    FormNotes(state)
    CompanyButtons(state, "or", model::signIn)
    EmailField(state, model, ImeAction.Next)
    Column {
        PasswordField(state, model, "Password", isNew = false)
        RcButton(
            "Forgot Password?",
            { model.show(AuthPage.ResetEmail) },
            Modifier.align(Alignment.End),
            RcButtonVariant.Text,
            enabled = !state.isBusy,
        )
    }
    AuthButton("Sign In", "Signing in…", state) { model.submit() }
    AuthSwitch("No account yet?", "Create One", enabled = !state.isBusy) { model.show(AuthPage.SignUp) }
    SecuredNote()
}

@Composable
private fun SignUpPage(state: AuthFlowState, model: AuthFlowViewModel) {
    AuthTitle("Create Your Account", "It keeps your games, your plan and your progress together.")
    LocalNavigator.current.routeAfterSignIn?.let { ReturnNote(it) }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcFeature("Every Chess.com and Lichess game analysed")
        RcFeature("Your recurring mistakes, found and ranked")
        RcFeature("Daily puzzles built from your mistakes")
    }
    FormNotes(state)
    CompanyButtons(state, "or with email", model::signIn)
    EmailField(state, model, ImeAction.Next)
    PasswordField(state, model, "Password", isNew = true)
    AuthButton("Create Account", "Creating account…", state) { model.submit() }
    AuthSwitch("Already have an account?", "Sign In", enabled = !state.isBusy) { model.show(AuthPage.SignIn) }
    SecuredNote()
}

// Codes

@Composable
private fun CodePage(state: AuthFlowState, model: AuthFlowViewModel, address: String, isNewAccount: Boolean) {
    BoxedIcon(RcIcon.Mail)
    if (isNewAccount) {
        AuthTitle("Check Your Email", "We sent a 6-digit code to $address. It expires in 10 minutes.")
    } else {
        AuthTitle("Confirm This Device", "It’s the first sign-in on this device. We sent a 6-digit code to $address.")
    }
    FormNotes(state)
    CodeField(state, model, "6-Digit Code") { model.submit(it) }
    AuthButton("Verify", "Verifying…", state) { model.submit() }
    LinkPair(
        first = { ResendButton(state, model) },
        second = { RcButton("Use a Different Email", model::changeEmail, variant = RcButtonVariant.Text, enabled = !state.isBusy) },
    )
}

/** Six boxes, with the keyboard open. */
@Composable
private fun CodeField(state: AuthFlowState, model: AuthFlowViewModel, label: String, onComplete: (String) -> Unit) {
    val problem = state.problemWith(AuthField.Code, model)
    val focus = remember { FocusRequester() }
    val isOpen = !state.isBusy && !state.isLocked
    // At the start, and after a wrong code: the field was off while the server looked at it.
    LaunchedEffect(isOpen) { if (isOpen) focus.requestFocus() }
    RcField(label, error = problem?.message) {
        RcCodeField(
            model.code,
            label,
            Modifier.testTag("auth-code").focusRequester(focus),
            error = problem?.message,
            enabled = isOpen,
            onComplete = onComplete,
        )
    }
}

@Composable
private fun ResendButton(state: AuthFlowState, model: AuthFlowViewModel, label: String = "Resend Code") {
    if (state.secondsToNextCode > 0) {
        val clock = AuthFlowViewModel.clockText(state.secondsToNextCode)
        Box(Modifier.heightIn(min = RcSize.touchTarget), contentAlignment = Alignment.CenterStart) {
            RcText(
                "Code sent. Resend in $clock",
                RcTextRole.Ui,
                Modifier.semantics { contentDescription = "Code sent. You can send a new one in a minute." },
                color = RcTheme.colors.textSoft,
            )
        }
    } else {
        val isWorking = state.work == AuthWork.Resend
        RcButton(
            label,
            model::resend,
            variant = RcButtonVariant.Text,
            enabled = !state.isBusy || isWorking,
            loading = isWorking,
            loadingLabel = "Sending…",
        )
    }
}

// A new password

@Composable
private fun ResetEmailPage(state: AuthFlowState, model: AuthFlowViewModel) {
    AuthTitle("Reset Password", "Enter the email you signed up with. We’ll send a code.")
    FormNotes(state)
    EmailField(state, model, ImeAction.Send) { model.submit() }
    AuthButton("Send Code", "Sending code…", state) { model.submit() }
    AuthSwitch("Remember it?", "Back to Sign In", enabled = !state.isBusy) { model.show(AuthPage.SignIn) }
}

@Composable
private fun ResetPasswordPage(state: AuthFlowState, model: AuthFlowViewModel, address: String) {
    AuthTitle("Choose a New Password", "Code sent to $address.")
    FormNotes(state)
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    CodeField(state, model, "Code from the Email") { scope.launch { focus.moveFocus(FocusDirection.Next) } }
    PasswordField(state, model, "New Password", isNew = true)
    AuthButton("Reset Password", "Saving…", state) { model.submit() }
    LinkPair(
        first = { ResendButton(state, model, "Didn’t Get It? Send Again") },
        second = { RcButton("Use a Different Email", model::changeEmail, variant = RcButtonVariant.Text, enabled = !state.isBusy) },
    )
}

@Composable
private fun ResetDonePage(state: AuthFlowState, model: AuthFlowViewModel) {
    RcTag("Password Changed", tone = RcTone.Good, style = RcTagStyle.Tint, icon = RcIcon.Selected)
    AuthTitle("You’re All Set", "You’re signed in. Other devices have been signed out.")
    AuthButton("Continue", "Opening…", state) { model.submit() }
}
