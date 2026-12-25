package tech.playchess.replaychess.feature.auth.onboarding

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingTitle
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.haptic.rcHaptics
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The set-up after the first sign-in: accounts, level, goals and the plan (ON1 to ON8). */
@Composable
internal fun OnboardingScreen(asked: OnboardingStep?) {
    val model = hiltViewModel<OnboardingViewModel, OnboardingViewModel.Factory> { it.create(asked) }
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(state.notice) {
        val notice = state.notice ?: return@LaunchedEffect
        overlays.toast(RcToast(notice))
        model.noticeShown()
    }
    LaunchedEffect(state.shown, lifecycle) {
        if (state.shown != OnboardingStep.Activating && state.shown != OnboardingStep.Done) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.watchImport() }
    }
    LaunchedEffect(state.step, lifecycle) {
        if (state.step == OnboardingStep.Activating) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.keepChecking() }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { model.resumed() }
    BackHandler(enabled = state.previous != null, onBack = model::back)
    OnboardingContent(state, model)
}

@Composable
internal fun OnboardingContent(state: OnboardingState, model: OnboardingViewModel) {
    val fade = RcMotion.fade.spec<Float>(RcTheme.reduceMotion)
    AnimatedContent(state.shown, transitionSpec = { fadeIn(fade) togetherWith fadeOut(fade) }, label = "step") { step ->
        when (step) {
            OnboardingStep.Welcome -> WelcomeStep(state, model)
            OnboardingStep.Link -> LinkStep(state, model)
            OnboardingStep.Confirm -> ConfirmStep(state, model)
            OnboardingStep.Level -> LevelStep(state, model)
            OnboardingStep.Goals -> GoalsStep(state, model)
            OnboardingStep.Plan -> PlanStep(state, model)
            OnboardingStep.Activating -> ActivatingStep(state, model)
            OnboardingStep.Done -> DoneStep(state, model)
        }
    }
}

/** [StepPage] with what every step has: Back where there is a step before, and Sign Out. */
@Composable
internal fun Step(
    step: OnboardingStep,
    state: OnboardingState,
    model: OnboardingViewModel,
    footer: @Composable ColumnScope.() -> Unit,
    board: StepBoard? = null,
    art: RcArt? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val overlays = LocalRcOverlays.current
    StepPage(
        step = step,
        onBack = if (state.previous != null) model::back else null,
        onSignOut = {
            overlays.dialog(
                RcDialog(
                    title = "Sign Out?",
                    text = "What you’ve chosen so far is kept. Sign in again to go on from here.",
                    confirmLabel = "Sign Out",
                    onConfirm = model::signOut,
                    dismissLabel = "Stay",
                ),
            )
        },
        footer = footer,
        board = board,
        art = art,
        content = content,
    )
}

/** The main button of a step. */
@Composable
internal fun NextButton(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String = label,
    icon: RcIcon? = null,
    trailingIcon: RcIcon? = RcIcon.Forward,
) = RcButton(
    label,
    onClick,
    Modifier.fillMaxWidth().testTag("onboarding-next"),
    size = RcButtonSize.Large,
    icon = icon,
    trailingIcon = trailingIcon,
    enabled = enabled,
    loading = loading,
    loadingLabel = loadingLabel,
)

/** The quiet way past a step. */
@Composable
internal fun SkipButton(label: String, state: OnboardingState, onClick: () -> Unit) {
    val isSkipping = state.work == OnboardingWork.Skipping
    RcButton(
        label,
        onClick,
        Modifier.testTag("onboarding-skip"),
        variant = RcButtonVariant.Text,
        enabled = !state.isBusy || isSkipping,
        loading = isSkipping,
        loadingLabel = label,
    )
}

// Welcome (ON1)

@Composable
private fun WelcomeStep(state: OnboardingState, model: OnboardingViewModel) = Step(
    OnboardingStep.Welcome,
    state,
    model,
    footer = { NextButton("Get Started", model::start, loading = state.work == OnboardingWork.Saving) },
    board = StepBoard.legend("Your first legend position"),
    art = RcArt.OnbWelcome,
) {
    RcOnboardingTitle(
        "Welcome, ${state.name}.",
        body = "ReplayChess is your chess coach. It analyses your Chess.com and Lichess games, finds the mistakes you keep making, " +
            "and turns them into a short daily plan of reviews and puzzles.",
    )
    val (plan, note) = planRow(state)
    Column {
        StepRow("01", "Link Chess.com or Lichess", "30 s", isFirst = true)
        StepRow("02", "Tell us your level", "10 s", isFirst = false)
        StepRow("03", "Pick your goals", "10 s", isFirst = false)
        StepRow("04", plan, note, isFirst = false)
    }
    RcText("About a minute. You can change all of it later in Settings.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

/** A trial is named only when the store gives this person one (ruling R29), and nothing here has to be bought. */
private fun planRow(state: OnboardingState): Pair<String, String> {
    val trial = state.me?.entitlement?.trial
    val days = state.trialDays
    return when {
        state.isMember && trial?.active == true -> "Your free trial has started" to (trial.daysLeft?.let { "${days(it)} left" } ?: "Trial")
        state.isMember -> "Your membership is active" to ""
        state.purchases.isOpen && days != null -> "Start your free trial" to "$days days free"
        else -> "See what a membership adds" to "Optional"
    }
}

internal fun days(count: Int) = "$count ${if (count == 1) "day" else "days"}"

// Level (ON4)

@Composable
private fun LevelStep(state: OnboardingState, model: OnboardingViewModel) {
    val haptics = rcHaptics()
    val colors = RcTheme.colors
    val found = state.suggestion
    val note = when {
        state.startRating == null -> "Pick one to continue."
        state.band == RatingBand.NewToChess -> "We’ll start with how the pieces work together, not ratings."
        else -> "Puzzles start near ${state.startRating!! / 50 * 50}, and coach lines skip what you already know."
    }
    Step(
        OnboardingStep.Level,
        state,
        model,
        footer = {
            NextButton(
                "Continue",
                model::saveLevel,
                enabled = state.band != null && state.work != OnboardingWork.Skipping,
                loading = state.work == OnboardingWork.Saving,
            )
            SkipButton("Skip", state, model::skipLevel)
        },
        board = (state.band ?: RatingBand.From800).samplePuzzle?.let(StepBoard::puzzle),
        art = RcArt.OnbLevel,
    ) {
        RcOnboardingTitle(
            "Where are you now?",
            body = "No linked account, so pick the level that fits. A rough guess is fine; the coach adjusts after a few games."
                .takeIf { found == null },
        )
        if (found != null) {
            StepBox(
                RcIcon.SettingsConnections,
                buildAnnotatedString {
                    append("From ${found.provider.siteName}: ")
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append("${found.pool.title} ${found.shownRating}") }
                    append(". We picked the level for you; change it if it feels off.")
                },
            )
        }
        StepSection("Your level") {
            Chips {
                for (band in RatingBand.entries) {
                    RcChip(
                        band.title,
                        selected = state.band == band,
                        onClick = {
                            if (state.band != band) {
                                model.pick(band)
                                haptics.perform(RcHaptic.ValueStep)
                            }
                        },
                        Modifier.testTag("level-${band.key}"),
                    )
                }
            }
            RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
private fun Chips(content: @Composable () -> Unit) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) { content() }

// Goals (ON5)

@Composable
private fun GoalsStep(state: OnboardingState, model: OnboardingViewModel) {
    val haptics = rcHaptics()
    Step(
        OnboardingStep.Goals,
        state,
        model,
        footer = {
            NextButton(
                "Continue",
                model::saveGoals,
                enabled = state.goals.isNotEmpty() && state.work != OnboardingWork.Skipping,
                loading = state.work == OnboardingWork.Saving,
            )
            SkipButton("Skip", state, model::skipGoals)
        },
    ) {
        RcOnboardingTitle("What do you want from it?", body = "Pick any. Your Home screen leads with these.")
        StepSection("Goals") {
            Chips {
                for (goal in Goal.entries) {
                    val isOn = goal in state.goals
                    RcChip(
                        goal.title,
                        selected = isOn,
                        onClick = {
                            model.toggle(goal)
                            haptics.perform(RcHaptic.ValueStep)
                        },
                        Modifier.testTag("goal-${goal.key}"),
                        icon = RcIcon.Selected.takeIf { isOn },
                    )
                }
            }
        }
        StepSection("Time a day") {
            RcSegmented(
                OnboardingViewModel.MINUTES.map { RcOption(it, "$it min") }, state.minutes, model::pickMinutes, "Time a day", fill = false,
            )
        }
        DayCard(state)
    }
}

@Composable
private fun DayCard(state: OnboardingState) {
    val colors = RcTheme.colors
    val day = SampleDay.of(state.goals, state.minutes)
    RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s12) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            RcOverline("Your day", Modifier.weight(1f))
            if (state.goals.isNotEmpty()) RcText("${day.total} min a day", RcTextRole.Overline, color = colors.textSoft)
        }
        if (state.goals.isEmpty()) RcText("Choose a goal to see a sample day.", RcTextRole.ButtonSecondary, color = colors.textSoft)
        day.rows.forEachIndexed { index, row ->
            if (index > 0) RcDivider(color = colors.borderSubtle)
            Row(
                Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcArtImage(row.goal.art)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                    RcText(row.goal.task, RcTextRole.Button, color = colors.text)
                    RcText(row.goal.note, RcTextRole.Ui, color = colors.textSoft)
                }
                RcText(row.minutes?.let { "$it min" } ?: "Any time", RcTextRole.Overline, color = colors.textSoft)
            }
        }
    }
}

private val Goal.art: RcArt
    get() = when (this) {
        Goal.StopBlundering -> RcArt.OnbGoalBlunders
        Goal.LearnOpenings -> RcArt.OnbGoalOpenings
        Goal.ImproveEndgames -> RcArt.OnbGoalEndgames
        Goal.StudyLegends -> RcArt.OnbGoalLegends
        Goal.PlayFriends -> RcArt.OnbGoalFriends
    }
