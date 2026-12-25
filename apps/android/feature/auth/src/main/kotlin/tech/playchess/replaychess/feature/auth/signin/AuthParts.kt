package tech.playchess.replaychess.feature.auth.signin

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPasswordField
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.R

/** The head of a sign-in page: a serif title and one sentence. */
@Composable
internal fun AuthTitle(title: String, lead: String) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcText(title, RcTextRole.EmptyPage, Modifier.semantics { heading() }, color = RcTheme.colors.text)
    RcText(lead, RcTextRole.Body, color = RcTheme.colors.textSoft)
}

/** An icon in a box of 48, above a title. */
@Composable
internal fun BoxedIcon(icon: RcIcon) {
    val colors = RcTheme.colors
    Box(
        Modifier.size(RcSize.buttonLarge).background(colors.surface).border(RcStroke.hairline, colors.border),
        contentAlignment = Alignment.Center,
    ) { RcIconImage(icon, size = RcSize.iconTab, tint = colors.text) }
}

/** With very large letters two buttons do not fit beside each other. */
internal val isLargeText: Boolean
    @Composable get() = LocalDensity.current.fontScale > LARGE_TEXT

private const val LARGE_TEXT = 1.5f

/** Two buttons of the same width beside each other, or below each other when their words need the room. */
@Composable
internal fun PairOfButtons(first: @Composable (Modifier) -> Unit, second: @Composable (Modifier) -> Unit) {
    if (isLargeText) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
            first(Modifier.fillMaxWidth())
            second(Modifier.fillMaxWidth())
        }
    } else {
        RcButtonPair(first = first, second = second)
    }
}

/** Two links at the ends of a line, or below each other. */
@Composable
internal fun LinkPair(first: @Composable () -> Unit, second: @Composable () -> Unit) = FlowRow(
    Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    first()
    second()
}

/** "Sign in to open Mistake Bank. You’ll come back to it after." */
@Composable
internal fun ReturnNote(route: AppRoute) =
    RcNote("Sign in to go on to ${route.place}.", icon = RcIcon.Forward)

/** The page inside a sentence. */
private val AppRoute.place: String
    get() = when (this) {
        is AppRoute.Tournament, is AppRoute.TournamentJoin, is AppRoute.TournamentInvite -> "the tournament"
        is AppRoute.TournamentResults -> "the results"
        is AppRoute.ChallengeShare, is AppRoute.ChallengeInvite -> "the challenge"
        is AppRoute.LegendGame, is AppRoute.LegendPosition, is AppRoute.SharedPosition -> "the position"
        is AppRoute.Game -> "the game"
        is AppRoute.Review, is AppRoute.ReviewComplete, is AppRoute.ReviewShare -> "the review"
        is AppRoute.Player, is AppRoute.PlayerByRef -> "the profile"
        else -> label
    }

/** What went wrong with the whole form, and how long too many tries last. */
@Composable
internal fun FormNotes(state: AuthFlowState) {
    if (state.isLocked) {
        val rest = if (state.page == AuthPage.SignIn) ", or reset your password." else "."
        RcNote(
            "Too many attempts. Try again in ${AuthFlowViewModel.clockText(state.secondsLocked)}$rest",
            Modifier.testTag("auth-locked"),
            tone = RcBannerTone.Warn,
            icon = RcIcon.TimeLeft,
        )
    }
    val problem = state.problem
    if (problem != null && problem.field == null) {
        RcNote(problem.message, Modifier.testTag("auth-problem").semantics { liveRegion = LiveRegionMode.Polite }, tone = RcBannerTone.Bad)
    }
}

/**
 * The terms, then Google and Apple as this instance offers them, then the line that leads to the form. An unknown person who
 * continues with Google gets a new account, so the terms stand above the buttons on both pages (ruling R30).
 */
@Composable
internal fun CompanyButtons(state: AuthFlowState, divider: String, onClick: (SignInCompany) -> Unit) {
    TermsLine()
    val companies = state.companies
    if (companies.isNullOrEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
        for (company in companies) {
            val isWorking = state.work == AuthWork.With(company)
            CompanyButton(company, isWorking, enabled = !state.isBusy || isWorking) { onClick(company) }
        }
    }
    Row(
        Modifier.clearAndSetSemantics { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcDivider(Modifier.weight(1f))
        RcOverline(divider, heading = false)
        RcDivider(Modifier.weight(1f))
    }
}

/**
 * "Continue with Google", "Continue with Apple": the same size and weight (`02` §3.5). The words are those of the companies'
 * own rules for such buttons.
 */
@Composable
private fun CompanyButton(company: SignInCompany, isWorking: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.buttonLarge)
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .clickable(enabled = enabled, role = Role.Button) { if (!isWorking) onClick() }
            .semantics { if (isWorking) stateDescription = "Loading" }
            .padding(horizontal = RcSpacing.s12, vertical = RcSpacing.s4),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.iconLabelGap, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(RcSize.iconControl).alpha(if (enabled) 1f else DISABLED_MARK), contentAlignment = Alignment.Center) {
            when {
                isWorking -> RcSpinner()
                company == SignInCompany.Google -> Image(painterResource(R.drawable.auth_google), null, Modifier.size(RcSize.iconControl))
                else -> Image(
                    painterResource(R.drawable.auth_apple), null, Modifier.size(RcSize.iconControl), colorFilter = ColorFilter.tint(colors.text),
                )
            }
        }
        RcText(
            "Continue with ${company.title}",
            RcTextRole.ButtonAuth,
            Modifier.weight(1f, fill = false),
            color = if (enabled) colors.text else colors.textDisabled,
            textAlign = TextAlign.Center,
        )
    }
}

private const val DISABLED_MARK = 0.5f

/** "By continuing you accept the Terms and the Privacy Policy." The links open the pages inside the app (R28, R30). */
@Composable
internal fun TermsLine(opening: String = "By continuing you accept ") {
    val navigator = LocalNavigator.current
    val style = TextLinkStyles(SpanStyle(color = RcTheme.colors.text, textDecoration = TextDecoration.Underline))
    val text = buildAnnotatedString {
        append(opening)
        withLink(LinkAnnotation.Clickable("terms", style) { navigator.present(AppRoute.Legal(LegalDocument.Terms)) }) { append("the Terms") }
        append(" and ")
        withLink(LinkAnnotation.Clickable("privacy", style) { navigator.present(AppRoute.Legal(LegalDocument.Privacy)) }) {
            append("the Privacy Policy")
        }
        append(".")
    }
    RcText(text, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
internal fun EmailField(state: AuthFlowState, model: AuthFlowViewModel, imeAction: ImeAction, onSubmit: (() -> Unit)? = null) {
    val problem = state.problemWith(AuthField.Email, model)
    Column {
        RcField("Email", error = problem?.message) {
            RcTextField(
                model.email,
                "Email",
                Modifier.testTag("auth-email").focusRequester(rememberFocusOn(problem, state)),
                placeholder = "you@example.com",
                kind = RcInputKind.Email,
                imeAction = imeAction,
                error = problem?.message,
                enabled = !state.isBusy && !state.isLocked,
                onSubmit = onSubmit,
            )
        }
        val help = problem?.help
        if (help != null) RcButton(help.label, { model.show(help.page) }, variant = RcButtonVariant.Text)
    }
}

@Composable
internal fun PasswordField(state: AuthFlowState, model: AuthFlowViewModel, label: String, isNew: Boolean) {
    val problem = state.problemWith(AuthField.Password, model)
    RcField(label, hint = if (isNew) "8 or more characters." else null, error = problem?.message) {
        RcPasswordField(
            model.password,
            label,
            Modifier.testTag("auth-password").focusRequester(rememberFocusOn(problem, state)),
            newPassword = isNew,
            imeAction = if (isNew) ImeAction.Done else ImeAction.Go,
            error = problem?.message,
            enabled = !state.isBusy && !state.isLocked,
            onSubmit = { model.submit() },
        )
    }
}

/** The cursor goes back to the field that has to be corrected. It lost it while the server looked at the answer. */
@Composable
private fun rememberFocusOn(problem: AuthProblem?, state: AuthFlowState): FocusRequester {
    val focus = remember { FocusRequester() }
    val isOpen = !state.isBusy && !state.isLocked
    LaunchedEffect(problem, isOpen) { if (problem != null && isOpen) focus.requestFocus() }
    return focus
}

/** The problem of [field], while the field still says what the problem is about. */
@Composable
internal fun AuthFlowState.problemWith(field: AuthField, model: AuthFlowViewModel): AuthProblem? =
    problem?.takeIf { it.field == field && it.about == model.textOf(field) }

/** The page's main button. */
@Composable
internal fun AuthButton(label: String, busy: String, state: AuthFlowState, onClick: () -> Unit) {
    val isWorking = state.work == AuthWork.Form || state.isDone
    RcButton(
        label,
        onClick,
        Modifier.fillMaxWidth().testTag("auth-submit"),
        size = RcButtonSize.Large,
        enabled = !state.isLocked && (!state.isBusy || isWorking),
        loading = isWorking,
        loadingLabel = busy,
    )
}

/** "No account yet? Create One" */
@Composable
internal fun AuthSwitch(question: String, label: String, enabled: Boolean, onClick: () -> Unit) = FlowRow(
    Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6, Alignment.CenterHorizontally),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    RcText(question, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
    RcButton(label, onClick, variant = RcButtonVariant.Text, enabled = enabled)
}

@Composable
internal fun SecuredNote() = Row(
    Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6, Alignment.CenterHorizontally),
    verticalAlignment = Alignment.CenterVertically,
) {
    RcIconImage(RcIcon.Security, size = RcSize.iconTag, tint = RcTheme.colors.textSoft)
    RcText("Sign-in secured by Clerk", RcTextRole.Caption, Modifier.weight(1f, fill = false), color = RcTheme.colors.textSoft)
}
