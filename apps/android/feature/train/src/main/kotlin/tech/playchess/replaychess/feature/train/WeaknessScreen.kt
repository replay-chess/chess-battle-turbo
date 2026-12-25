package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessRow
import tech.playchess.replaychess.core.data.model.WeaknessStatus
import tech.playchess.replaychess.core.data.model.WeaknessStep
import tech.playchess.replaychess.core.data.model.WeaknessStepState
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** What costs the member points compared with players of their rating, and drills for it (07 section 11). */
@Composable
internal fun WeaknessScreen(route: AppRoute.WeaknessProfile, model: WeaknessViewModel = hiltViewModel()) {
    val state by model.profile.state.collectAsStateWithLifecycle()
    val ui by model.ui.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var drill by remember { mutableStateOf<WeaknessRow?>(null) }
    // The pattern of a link: its sheet opens when the profile is there.
    var wanted by rememberSaveable { mutableStateOf(route.drill) }

    RcTopBarContent(
        "Weakness Profile",
        actions = { RcIconButton(RcIcon.Info, "How this is calculated") { navigator.push(AppRoute.HowWeGrade) } },
    )
    FollowLoad(model.profile)
    LaunchedEffect(model) {
        model.news.collect { overlays.toast(RcToast(it.text, if (it.isError) RcToastKind.Error else RcToastKind.Info)) }
    }
    val profile = state.value
    val isMoving = profile?.isMoving == true
    LaunchedEffect(model, lifecycle, isMoving) {
        if (isMoving) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.poll() }
    }
    val open: (WeaknessRow) -> Unit = { row ->
        model.track("weakness_drill_opened", mapOf("pattern" to row.pattern, "rank" to row.rank, "surface" to "sheet"))
        drill = row
    }
    LaunchedEffect(profile?.status) {
        val key = wanted
        if (key == null || profile?.status != WeaknessStatus.Ready) return@LaunchedEffect
        wanted = null
        (profile.top + profile.more).firstOrNull { it.slug == key || it.pattern == key }?.let(open)
    }

    RcPullToRefresh({ model.profile.load(fresh = true) }, enabled = profile != null) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val wide = maxWidth >= TwoColumnsFrom && profile?.status == WeaknessStatus.Ready && !ui.justReady
            TrainPage(Modifier.testTag("weakness"), wide = wide) {
                val reason = state.error?.paywallReason
                val failure = LoadFailure.of(state, "your weakness profile")
                when {
                    reason != null -> GateContent(TrainPlace.Weakness, reason)
                    profile != null -> {
                        if (state.isOffline) RcOfflineChip(online = false)
                        when (profile.status) {
                            WeaknessStatus.Insufficient -> InsufficientView(profile, ui, model)
                            WeaknessStatus.Computing -> ComputingView(profile)
                            WeaknessStatus.Failed -> FailedView(profile, ui, model::retry)
                            else -> if (ui.justReady) {
                                JustReadyView(profile, model::showResult)
                            } else {
                                ReadyView(profile, wide, route.tab, open, model::track)
                            }
                        }
                    }
                    failure != null -> RcLoadFailure(
                        failure.title,
                        failure.message,
                        isOffline = failure.isOffline,
                        waitSeconds = failure.waitSeconds,
                        loading = state.isLoading,
                    ) { scope.launch { model.profile.load(fresh = true) } }
                    else -> WeaknessSkeleton()
                }
            }
        }
    }
    drill?.let { row ->
        DrillSheet(row, profile?.rating, model, { drill = null }) { ref ->
            drill = null
            navigator.push(AppRoute.TrainSession(SessionStart.Resume(ref)))
        }
    }
}

@Composable
private fun WeaknessSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        RcSkeleton(Modifier.size(200.dp, 10.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(56.dp))
        repeat(5) { RcSkeleton(Modifier.fillMaxWidth().height(72.dp)) }
    }
}

// Not enough games

@Composable
private fun InsufficientView(profile: Weakness, ui: WeaknessUi, model: WeaknessViewModel) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    val me = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value.me
    val analysed = minOf(profile.games.analysed, WeaknessText.SHOWN)
    WeaknessText.bulletOffer(profile)?.let {
        RcBanner(it, actionLabel = if (ui.isAsking) null else "Include Bullet Games", onAction = model::includeBullet)
    }
    PauseLine(ui.pause)
    RcArtImage(RcArt.EmptyWeakness, Modifier.fillMaxWidth())
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcTag("Preliminary", tone = RcTone.Warn, style = RcTagStyle.Medium)
        RcText(
            WeaknessText.insufficientTitle(profile.games),
            RcTextRole.SectionSerif,
            Modifier.testTag("weakness-title").semantics { heading() },
            color = colors.text,
        )
    }
    Column(
        Modifier.clearAndSetSemantics { contentDescription = "$analysed of ${WeaknessText.SHOWN} games analysed" },
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    ) {
        RcProgressBar(analysed.toFloat() / WeaknessText.SHOWN, "Games analysed", height = 8.dp)
        RcText("$analysed / ${WeaknessText.SHOWN} games analysed", RcTextRole.Rating, color = colors.textSoft)
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton(
            if (me?.accounts.isNullOrEmpty()) "Import Games" else "Check for New Games",
            {
                model.track("weakness_import_cta_clicked", mapOf("analysed" to profile.games.analysed))
                navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected))
            },
            Modifier.fillMaxWidth(),
            size = RcButtonSize.Large,
            icon = RcIcon.Download,
        )
        val left = WeaknessText.SHOWN - profile.games.inScope
        if (left > 0) {
            RcButton(
                "Or Play $left More ${TrainText.plural(left, "Game")} Here",
                {
                    model.track("weakness_play_cta_clicked", mapOf("analysed" to profile.games.analysed))
                    navigator.push(AppRoute.Play())
                },
                Modifier.fillMaxWidth(),
                RcButtonVariant.Secondary,
                RcButtonSize.Large,
            )
        }
    }
    RcOverline("What we can see so far")
    if (profile.preliminary.isEmpty()) {
        RcEmptyCard("Nothing yet", "Patterns show after ${profile.games.preliminaryFrom} analysed games.")
    } else {
        val signs = profile.preliminary.take(3)
        RcCard(padding = 0.dp) {
            signs.forEachIndexed { i, sign ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = RcSize.rowHub)
                        .rcEdges(colors.borderSubtle, bottom = i < signs.lastIndex)
                        .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8)
                        .semantics(mergeDescendants = true) {},
                    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                        RcText(sign.label, RcTextRole.UiStrong, color = colors.text)
                        RcText("Seen in ${sign.seenIn} of ${sign.of} games", RcTextRole.Caption, color = colors.textSoft)
                    }
                    RcTag("Preliminary", tone = RcTone.Warn)
                }
            }
        }
    }
    RcText("Under 20 games a pattern can be chance.", RcTextRole.Caption, color = colors.textSoft)
}

// Building

@Composable
private fun ComputingView(profile: Weakness) {
    val colors = RcTheme.colors
    val progress = profile.progress
    val pct = progress?.pct ?: 0
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("Building your profile", heading = false)
        RcText(
            WeaknessText.computingTitle(profile),
            RcTextRole.SectionSerif,
            Modifier.testTag("weakness-title").semantics { heading() },
            color = colors.text,
        )
        WeaknessText.computingNote(profile)?.let { RcText(it, RcTextRole.Body, color = colors.textSoft) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
        RcProgressBar(pct / 100f, "Profile", height = 8.dp)
        RcText("$pct% · ${WeaknessText.eta(progress?.etaSec)}", RcTextRole.Rating, color = colors.textSoft)
        // Silent on the screen; TalkBack hears it at the quarters.
        val quarter = WeaknessText.announcement(pct)
        Spacer(
            Modifier.size(1.dp).clearAndSetSemantics {
                contentDescription = quarter
                liveRegion = LiveRegionMode.Polite
            },
        )
    }
    if (progress?.stalled == true) {
        RcText("Taking longer than usual. We’ll keep going in the background.", RcTextRole.Ui, color = colors.warn)
    }
    RcText("You can leave this page. We’ll show a dot on Train when it’s ready.", RcTextRole.Body, color = colors.textSoft)
    val steps = progress?.steps.orEmpty()
    if (steps.isNotEmpty()) {
        RcCard(padding = 0.dp) { steps.forEachIndexed { i, step -> StepRow(step, isLast = i == steps.lastIndex) } }
    }
}

@Composable
private fun StepRow(step: WeaknessStep, isLast: Boolean) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSettings)
            .rcEdges(colors.borderSubtle, bottom = !isLast)
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
            when (step.state) {
                WeaknessStepState.Done -> RcIconImage(RcIcon.StatusGood, size = 20.dp, tint = colors.good)
                WeaknessStepState.Run -> RcSpinner(size = 18.dp)
                WeaknessStepState.Wait -> RcIconImage(RcIcon.TimeLeft, size = 20.dp, tint = colors.textMuted)
            }
        }
        RcText(step.label, RcTextRole.Ui, Modifier.weight(1f), color = colors.text)
        RcText(WeaknessText.step(step.state), RcTextRole.Rating, color = colors.textSoft)
    }
}

@Composable
private fun JustReadyView(profile: Weakness, onShow: () -> Unit) {
    RcTag("Ready", tone = RcTone.Good, style = RcTagStyle.Medium, icon = RcIcon.StatusGood)
    RcText("Your profile is ready", RcTextRole.OnboardingTitle, Modifier.semantics { heading() }, color = RcTheme.colors.text)
    profile.headline?.let { RcText(it.short, RcTextRole.Body, color = RcTheme.colors.textSoft) }
    RcButton(
        "See Your Weakness Profile",
        onShow,
        Modifier.fillMaxWidth().testTag("weakness-show"),
        size = RcButtonSize.Large,
    )
}

@Composable
private fun FailedView(profile: Weakness, ui: WeaknessUi, onRetry: () -> Unit) {
    if (profile.failure?.retryable == false) {
        RcEmptyState(
            "Profile updates are paused",
            "We’re not building new profiles for a short while. Your games and Mistake Bank are fine. Check back later today.",
            icon = RcIcon.TimeLeft,
        )
    } else {
        val help = if (ui.failures > 1) "\n\nIf this keeps happening, contact hello@playchess.tech." else ""
        RcEmptyState(
            "We couldn’t build your profile",
            "Something went wrong while comparing your games. Your games and Mistake Bank are fine.$help",
            art = RcArt.Error500,
            action = RcAction("Retry", RcIcon.Retry, onClick = onRetry),
        )
        PauseLine(ui.pause)
    }
}

// Drill

/** How many positions, and whether matched puzzles fill it up (07 section 11.5). */
@Composable
private fun DrillSheet(row: WeaknessRow, rating: Int?, model: WeaknessViewModel, onDismiss: () -> Unit, onStarted: (String) -> Unit) {
    val starter by model.starter.state.collectAsStateWithLifecycle()
    val online by LocalAppServices.current.system.online.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var size by rememberSaveable { mutableStateOf(DrillPreview.Sizes.first()) }
    var mix by rememberSaveable { mutableStateOf(true) }
    val preview = DrillPreview.of(row, size, mix, rating)
    val pause = secondsLeft(starter.pause)
    val colors = RcTheme.colors
    RcSheet(
        onDismiss,
        title = "Drill",
        footer = {
            RcButton(
                if (online) preview.button else "Needs a Connection",
                { scope.launch { model.start(row, size, preview)?.let(onStarted) } },
                Modifier.fillMaxWidth().testTag("drill-start"),
                size = RcButtonSize.Large,
                icon = if (online) null else RcIcon.Offline,
                enabled = online && preview.total > 0 && !starter.isBusy && pause == 0,
                loading = starter.isBusy,
            )
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            RcText(
                "Drill ${row.label.replaceFirstChar(Char::lowercase)}",
                RcTextRole.CardSerif,
                Modifier.semantics { heading() },
                color = colors.text,
            )
            RcSegmented(
                DrillPreview.Sizes.map { RcOption(it, "$it positions") },
                size,
                { size = it },
                "How many positions",
                Modifier.fillMaxWidth(),
            )
            RcCheckbox(
                "Fill with matched Lichess puzzles",
                preview.mixes,
                { mix = !mix },
                Modifier.testTag("drill-mix"),
                note = preview.lock,
                enabled = preview.lock == null,
            )
            RcText(preview.line, RcTextRole.Ui, Modifier.testTag("drill-line"), color = colors.textSoft)
            PauseLine(starter.pause, pause)
        }
    }
}

/** A colour and what it stands for. */
@Composable
internal fun LegendDot(color: Color, text: String) = Row(
    Modifier.clearAndSetSemantics {},
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    verticalAlignment = Alignment.CenterVertically,
) {
    Spacer(Modifier.size(10.dp).background(color))
    RcText(text, RcTextRole.Caption, color = RcTheme.colors.textSoft)
}

/** Tags that wrap. */
@Composable
internal fun TagRow(content: @Composable () -> Unit) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
) { content() }
