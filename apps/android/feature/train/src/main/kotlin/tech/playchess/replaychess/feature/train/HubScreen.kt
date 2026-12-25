package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.PlanCtaKind
import tech.playchess.replaychess.core.data.model.PlanStep
import tech.playchess.replaychess.core.data.model.PlanStepStatus
import tech.playchess.replaychess.core.data.model.ThemeMastery
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.TrainToday
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Today's plan and every way to train (07 section 4). */
@Composable
internal fun HubScreen(model: HubViewModel = hiltViewModel()) {
    val state by model.today.state.collectAsStateWithLifecycle()
    val isNewDay by model.isNewDay.collectAsStateWithLifecycle()
    val starter by model.starter.state.collectAsStateWithLifecycle()
    val online by LocalAppServices.current.system.online.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    val navigator = LocalNavigator.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var showsStreak by rememberSaveable { mutableStateOf(false) }
    FollowLoad(model.today)
    LaunchedEffect(model, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.watchTheClock() } }

    val today = state.value.takeIf { !isNewDay }
    val isOffline = state.isOffline || !online
    val start: (suspend ((String) -> Unit) -> TrainSession?) -> Unit = { create ->
        scope.launch {
            create { overlays.toast(RcToast(it, RcToastKind.Error)) }
                ?.let { navigator.push(AppRoute.TrainSession(SessionStart.Resume(it.ref))) }
        }
    }
    val actions = HubActions(
        startOpenings = { start(model::startOpenings) },
        openStreak = { showsStreak = true },
        open = { href, target ->
            model.clicked(target)
            navigator.open(href)
        },
        push = { route, target ->
            model.clicked(target)
            navigator.push(route)
        },
    )
    state.value?.takeIf { showsStreak }?.let { value ->
        RcSheet({ showsStreak = false }, title = "Your Streak") {
            StreakSheet(value.streak) {
                showsStreak = false
                navigator.push(AppRoute.Profile(tab = ProfileTab.Milestones))
            }
        }
    }
    Column(Modifier.fillMaxSize()) {
        RcPullToRefresh(model::refresh, Modifier.weight(1f)) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val wide = maxWidth >= TwoColumnsFrom
                TrainPage(Modifier.testTag("hub"), wide = wide) {
                    val reason = state.error?.paywallReason
                    val failure = LoadFailure.of(state, "your plan")
                    when {
                        reason != null -> GateContent(TrainPlace.Hub, reason)
                        today != null && wide -> Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s24)) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                                Plan(today, actions)
                                val rows = today.mastery.filter { it.pct != null }
                                if (rows.isNotEmpty()) MasteryCard(rows)
                            }
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                                StreakRow(today, isOffline, actions)
                                WeekDots(today.streak.week, today.streak.aria)
                                AllTraining(today, starter.running == HubViewModel.OpeningsFromHub, actions)
                            }
                        }
                        today != null -> {
                            StreakRow(today, isOffline, actions)
                            Plan(today, actions)
                            AllTraining(today, starter.running == HubViewModel.OpeningsFromHub, actions)
                        }
                        failure != null -> RcLoadFailure(
                            failure.title,
                            failure.message,
                            isOffline = failure.isOffline,
                            waitSeconds = failure.waitSeconds,
                            loading = state.isLoading,
                        ) { scope.launch { model.today.load(fresh = true) } }
                        else -> HubSkeleton()
                    }
                }
            }
        }
        if (today != null && state.error?.paywallReason == null) {
            BigButton(today, isOffline, starter, { start(model::startPlan) }, actions)
        }
    }
}

private class HubActions(
    val startOpenings: () -> Unit,
    val openStreak: () -> Unit,
    /** A web path of the server, and what it is for the statistics. */
    val open: (String, String) -> Unit,
    val push: (AppRoute, String) -> Unit,
)

@Composable
private fun StreakRow(today: TrainToday, isOffline: Boolean, actions: HubActions) {
    val colors = RcTheme.colors
    val streak = HubText.streak(today)
    val minutes = HubText.minutes(today)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.touchTarget)
            .clickable(role = Role.Button, onClickLabel = "Show your streak and milestones", onClick = actions.openStreak)
            .testTag("hub-streak")
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcIconImage(RcIcon.Streak, size = RcSize.iconControlBar, tint = if (today.streak.current > 0) colors.accent else colors.textMuted)
        if (isLargeText) {
            Column(Modifier.weight(1f)) {
                RcText(streak, RcTextRole.UiStrong, color = colors.text)
                RcText(minutes, RcTextRole.Overline, color = colors.textSoft)
                RcOfflineChip(!isOffline)
            }
        } else {
            RcText(streak, RcTextRole.UiStrong, Modifier.weight(1f), color = colors.text)
            RcOfflineChip(!isOffline)
            RcText(minutes, RcTextRole.Overline, color = colors.textSoft)
        }
    }
}

@Composable
private fun Plan(today: TrainToday, actions: HubActions) {
    val colors = RcTheme.colors
    val plan = today.plan
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            RcText(
                HubText.planTitle(plan),
                RcTextRole.SectionSerif,
                Modifier.alignByBaseline().testTag("hub-plan").semantics { heading() },
                color = colors.text,
            )
            if (plan.total > 0) {
                RcText(
                    "${plan.done} of ${plan.total} done",
                    RcTextRole.Rating,
                    Modifier.alignByBaseline(),
                    color = if (HubText.isDone(plan)) colors.good else colors.textSoft,
                )
            }
        }
        if (plan.steps.isNotEmpty()) {
            RcCard(padding = 0.dp) {
                plan.steps.forEachIndexed { index, step ->
                    StepRow(step, index, plan.steps.size) { actions.open(step.href, "step_${step.kind.key}") }
                }
            }
        }
        HubText.waiting(today)?.let { RcText(it, RcTextRole.Body, color = colors.textSoft) }
    }
}

@Composable
private fun StepRow(step: PlanStep, index: Int, count: Int, onOpen: () -> Unit) {
    val colors = RcTheme.colors
    val isDone = step.status == PlanStepStatus.Done
    val (tag, tone) = HubText.tag(step, index)
    val spoken = HubText.spoken(step, index, count)
    val large = isLargeText
    RcHubRow(
        step.title,
        onOpen,
        Modifier.testTag("hub-step-${index + 1}").clearAndSetSemantics {
            contentDescription = spoken
            role = Role.Button
            onClick {
                onOpen()
                true
            }
        },
        subtitle = step.subtitle.takeIf { it.isNotBlank() },
        last = index == count - 1,
        leading = {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                RcText("${index + 1}", RcTextRole.Rating, color = colors.textSoft)
                RcIconImage(HubText.icon(step.kind), size = RcSize.iconTab, tint = if (isDone) colors.textMuted else colors.text)
            }
        },
        trailing = { if (!large) RcTag(tag, tone = tone, icon = if (isDone) RcIcon.StatusGood else null) },
    )
}

private val RowArt = 48.dp

@Composable
private fun AllTraining(today: TrainToday, startsOpenings: Boolean, actions: HubActions) = RcCard(padding = 0.dp) {
    RcCardHeader("All training")
    val all = today.allTraining
    val lessons = today.lessons
    val lines = today.openingLines?.takeIf { it.total > 0 }
    // Switched off on the server its page answers 404.
    val hasWeakness = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value.me?.flags?.get("weakness") != false
    RcHubRow(
        "Mistake Bank",
        { actions.push(AppRoute.MistakeBank(), "bank") },
        Modifier.testTag("hub-bank"),
        subtitle = HubText.bank(all.bank),
        leading = { RcArtImage(RcArt.EntryBank, size = RowArt) },
    )
    RcHubRow(
        "Puzzles by Theme",
        { actions.push(AppRoute.TrainSession(SessionStart.Puzzles(pickTheme = true, source = SessionSource.Hub)), "puzzles") },
        Modifier.testTag("hub-puzzles"),
        subtitle = HubText.puzzles(all.puzzles),
        leading = { RcArtImage(RcArt.EntryPuzzles, size = RowArt) },
        last = !hasWeakness && lessons.isEmpty() && lines == null,
    )
    if (hasWeakness) {
        RcHubRow(
            "Weakness Profile",
            { actions.push(AppRoute.WeaknessProfile(), "weakness") },
            Modifier.testTag("hub-weakness"),
            subtitle = HubText.weakness(all.weakness),
            leading = { RcArtImage(RcArt.EntryWeakness, size = RowArt) },
            last = lessons.isEmpty() && lines == null,
        )
    }
    if (lessons.isNotEmpty()) {
        val next = lessons.firstNotNullOfOrNull { it.nextSlug }
        RcHubRow(
            "Legend Lessons",
            {
                val route = next?.let { AppRoute.Lesson(it, LessonSource.Train) } ?: AppRoute.Learn(LearnSection.Legends())
                actions.push(route, "lessons")
            },
            subtitle = HubText.lessons(lessons),
            leading = { RcArtImage(RcArt.EntryLesson, size = RowArt) },
            last = lines == null,
        )
    }
    if (lines != null) {
        RcHubRow(
            "Opening Lines",
            {
                if (lines.due > 0) actions.startOpenings() else actions.push(AppRoute.Learn(LearnSection.Openings()), "openings")
            },
            subtitle = if (startsOpenings) "Starting…" else HubText.openings(lines),
            leading = { RcArtImage(RcArt.EntryOpenings, size = RowArt) },
            last = true,
        )
    }
}

@Composable
private fun BigButton(today: TrainToday, isOffline: Boolean, starter: StarterState, onStart: () -> Unit, actions: HubActions) {
    val cta = today.plan.cta
    val modifier = Modifier.fillMaxWidth().testTag("hub-start")
    val href = cta.href ?: today.keepGoing?.href
    // Here and not in the list: a row far down the page can start a session too.
    val pause = secondsLeft(starter.pause)
    when {
        cta.kind == PlanCtaKind.KeepGoing && href != null -> BottomBar {
            PauseLine(starter.pause, pause)
            RcButton(cta.label, { actions.open(href, "keep_going") }, modifier, RcButtonVariant.Secondary, RcButtonSize.Large)
        }
        cta.kind != PlanCtaKind.KeepGoing && today.plan.steps.isNotEmpty() -> BottomBar {
            PauseLine(starter.pause, pause)
            RcButton(
                if (isOffline) "Needs a Connection" else cta.label,
                onStart,
                modifier,
                size = RcButtonSize.Large,
                icon = if (isOffline) RcIcon.Offline else null,
                enabled = !isOffline && !starter.isBusy && pause == 0,
                loading = starter.running is NewSession.Daily,
            )
        }
        pause > 0 -> BottomBar { PauseLine(starter.pause, pause) }
    }
}

/** Bars of the themes the member trains most: wide screens only. */
@Composable
private fun MasteryCard(rows: List<ThemeMastery>) = RcCard(padding = 0.dp) {
    RcCardHeader("Theme mastery")
    Column(Modifier.padding(RcSpacing.cardPadding), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        rows.forEach { row ->
            val pct = row.pct ?: 0
            Row(
                Modifier.clearAndSetSemantics { contentDescription = "${row.label} $pct percent" },
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcText(row.label, RcTextRole.Ui, Modifier.width(120.dp), color = RcTheme.colors.text)
                RcProgressBar(pct / 100f, row.label, Modifier.weight(1f))
                RcText("$pct%", RcTextRole.Rating, color = RcTheme.colors.textSoft)
            }
        }
    }
}

@Composable
private fun HubSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        RcSkeleton(Modifier.size(180.dp, 18.dp))
        RcSkeleton(Modifier.size(150.dp, 28.dp))
        RcCard(padding = 0.dp) { repeat(3) { RcSkeletonRow() } }
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.buttonLarge))
    }
}
