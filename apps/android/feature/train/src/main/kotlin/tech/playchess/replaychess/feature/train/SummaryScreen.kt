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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.GradeCount
import tech.playchess.replaychess.core.data.model.SessionSummary
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.OutboxEntry
import tech.playchess.replaychess.core.data.service.TrainingOutbox
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.abs

/** The words and numbers of a summary (07 section 10). */
internal object SummaryText {
    const val PERFECT = "perfect"

    fun tiles(summary: SessionSummary): List<Pair<String, String>> {
        val stats = summary.stats
        return listOfNotNull(
            "${stats.solved} / ${stats.total}" to "Solved",
            "${stats.firstTry}" to "First try",
            "${stats.withHint}" to if (summary.variant == PERFECT) "Hints" else "With a hint",
            if (stats.skipped > 0) "${stats.skipped}" to "Skipped" else null,
        )
    }

    /** The length of a grade's bar: a lonely one does not fill the card. */
    fun share(row: GradeCount, rows: List<GradeCount>): Float = row.n.toFloat() / maxOf(3, rows.maxOfOrNull { it.n } ?: 0) * 0.9f

    fun rating(value: Int, delta: Int): String =
        "Puzzle rating $value${if (delta > 0) " · +$delta" else if (delta < 0) " · −${-delta}" else ""}"

    /** Nothing was answered: there is nothing to sum up. */
    fun isNothing(summary: SessionSummary, gradedHere: Int): Boolean = summary.graded == 0 && summary.stats.skipped == 0 && gradedHere == 0
}

@HiltViewModel(assistedFactory = SummaryViewModel.Factory::class)
internal class SummaryViewModel @AssistedInject constructor(
    @Assisted route: AppRoute.SessionSummary,
    private val api: ApiClient,
    private val outbox: Outbox,
    private val analytics: Analytics,
    private val haptics: Haptics,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.SessionSummary): SummaryViewModel
    }

    /** Answers given on this phone. */
    val graded: Int = route.gradedHere ?: 0
    private val ref = route.ref
    private val request = TrainApi.summary(ref)
    private val mutable = MutableStateFlow(LoadState<SessionSummary>())
    val summary: StateFlow<LoadState<SessionSummary>> = mutable.asStateFlow()

    private val saving = MutableStateFlow<String?>(null)

    /** "Saving your results…" until the server has counted every answer. */
    val savingText: StateFlow<String?> = saving.asStateFlow()

    init {
        load()
    }

    fun load() {
        viewModelScope.launch {
            // The runner has just put the answer of the server there.
            val kept = api.cached(request)
            mutable.update { it.copy(response = kept) }
            val isNew = kept?.savedAt?.let { abs(System.currentTimeMillis() - it) < JUST_NOW_MILLIS } == true
            val wasWaiting = isWaiting()
            if (!isNew || wasWaiting || counted < graded) ask()
            val value = mutable.value.value ?: return@launch
            if (value.variant == SummaryText.PERFECT) haptics.perform(HapticCue.Achievement)
            // The number alone says nothing: skipped items count as done when a session is opened again.
            if (!isWaiting()) {
                if (wasWaiting) ask()
                return@launch
            }
            saving.value = "Saving your results…"
            outbox.flush()
            repeat(LOOKS) {
                if (!isWaiting()) {
                    ask()
                    saving.value = null
                    return@launch
                }
                delay(LOOK_MILLIS)
            }
            saving.value = "Some results are still syncing."
            // As long as the page is open: they arrive when the connection is back.
            outbox.waiting.first { !isWaiting() }
            ask()
            saving.value = null
        }
    }

    /** Answers of this session that the server does not have yet. */
    private suspend fun isWaiting(): Boolean =
        outbox.entries(OutboxEntry.STREAM_TRAINING).any { TrainingOutbox.attemptOf(it).sessionRef == ref }

    private val counted: Int get() = mutable.value.value?.graded ?: 0

    private suspend fun ask() {
        mutable.update { it.copy(isLoading = true) }
        try {
            mutable.value = LoadState(api.send(request))
        } catch (e: ApiException) {
            mutable.update { it.copy(error = e.error, failures = it.failures + 1, isLoading = false) }
        }
    }

    fun nextClicked(target: String) = analytics.track("train_summary_next_clicked", mapOf("target" to target))

    private companion object {
        const val JUST_NOW_MILLIS = 60_000L
        const val LOOKS = 5
        const val LOOK_MILLIS = 1_000L
    }
}

/** What a session did, and what comes next. */
@Composable
internal fun SummaryScreen(
    route: AppRoute.SessionSummary,
    model: SummaryViewModel = hiltViewModel<SummaryViewModel, SummaryViewModel.Factory> { it.create(route) },
) {
    val state by model.summary.collectAsStateWithLifecycle()
    val saving by model.savingText.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    RcTopBarContent("Session Summary")
    val toTrain = {
        navigator.pop()
        navigator.switchTab(AppTab.Train)
    }
    val summary = state.value
    val isNothing = summary != null && !state.isLoading && SummaryText.isNothing(summary, model.graded)
    LaunchedEffect(isNothing) { if (isNothing) navigator.pop() }
    // In place of the summary, so that Back leads to where the session began.
    val open: (String, String) -> Unit = { href, target ->
        model.nextClicked(target)
        navigator.pop()
        navigator.open(href)
    }
    val next: @Composable (SessionSummary) -> Unit = {
        NextSteps(it, open) {
            model.nextClicked("train")
            toTrain()
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // A phone on its side, or half of one: three buttons at the bottom would leave no room to read.
        val isLow = maxHeight < LowWindow
        val wide = maxWidth >= (if (isLow) LowTwoColumnsFrom else TwoColumnsFrom)
        val pinsNext = !wide && !isLow
        Column(Modifier.fillMaxSize()) {
            TrainPage(Modifier.weight(1f).testTag("summary"), wide = wide) {
                val failure = LoadFailure.of(state, "this summary")
                when {
                    // On its way back.
                    isNothing -> SummarySkeleton()
                    summary != null && wide -> Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s32)) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
                            SummaryHead(summary, saving)
                            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { next(summary) }
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
                            GradeCard(summary)
                            Themes(summary)
                        }
                    }
                    summary != null -> {
                        SummaryHead(summary, saving)
                        GradeCard(summary)
                        Themes(summary)
                        if (!pinsNext) next(summary)
                    }
                    failure != null -> {
                        RcLoadFailure(
                            failure.title,
                            failure.message,
                            isOffline = failure.isOffline,
                            waitSeconds = failure.waitSeconds,
                            loading = state.isLoading,
                            onRetry = model::load,
                        )
                        RcButton("Back to Train", toTrain, Modifier.align(Alignment.CenterHorizontally), RcButtonVariant.Text)
                    }
                    else -> SummarySkeleton()
                }
            }
            if (summary != null && !isNothing && pinsNext) BottomBar { next(summary) }
        }
    }
}

private val LowWindow = 480.dp
private val LowTwoColumnsFrom = 600.dp

@Composable
private fun SummaryHead(summary: SessionSummary, saving: String?) = Column(
    Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
) {
    val colors = RcTheme.colors
    RcArtImage(
        if (summary.variant == SummaryText.PERFECT) RcArt.SessionPerfect else RcArt.SessionDone,
        Modifier.align(Alignment.CenterHorizontally),
    )
    RcOverline(summary.eyebrow, heading = false)
    RcText(
        summary.title,
        RcTextRole.OnboardingTitle,
        Modifier.testTag("summary-title").semantics { heading() },
        color = colors.text,
    )
    RcText(summary.subtitle, RcTextRole.Body, color = colors.textSoft)
    if (saving != null) RcText(saving, RcTextRole.Ui, color = colors.textSoft)
    summary.milestone?.let { RcTag(it.label, tone = RcTone.Good, style = RcTagStyle.Tint, icon = RcIcon.Star) }
    val tiles = SummaryText.tiles(summary)
    FlowRow(
        Modifier.padding(top = RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s32),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        tiles.forEach { (value, label) -> Tile(value, label) }
    }
    summary.rating?.let {
        RcText(SummaryText.rating(it.value, it.delta), RcTextRole.Rating, Modifier.padding(top = RcSpacing.s4), color = colors.textSoft)
    }
}

@Composable
private fun Tile(value: String, label: String) = Column(
    Modifier.semantics(mergeDescendants = true) {},
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s2),
) {
    RcText(value, RcTextRole.StatNumber, color = RcTheme.colors.text, maxLines = 1)
    RcText(label, RcTextRole.Caption, color = RcTheme.colors.textSoft)
}

@Composable
private fun GradeCard(summary: SessionSummary) = RcCard(padding = 0.dp) {
    val colors = RcTheme.colors
    RcCardHeader("How you graded them · next review")
    Column(Modifier.padding(RcSpacing.cardPadding), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        summary.grades.forEach { row ->
            val spoken = "${row.grade.name}: ${row.n}${if (row.n == 0) "" else ", next review ${row.intervalLabel.replace("< ", "under ")}"}"
            Row(
                Modifier.clearAndSetSemantics { contentDescription = spoken },
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcText(row.grade.name, RcTextRole.UiStrong, Modifier.widthIn(min = 48.dp), color = colors.text)
                Box(Modifier.weight(1f).height(10.dp)) {
                    Spacer(
                        Modifier
                            .fillMaxWidth(SummaryText.share(row, summary.grades))
                            .height(10.dp)
                            .background(if (row.grade == Grade.Again) colors.warn else colors.accent),
                    )
                }
                RcText("${row.n}", RcTextRole.Rating, color = colors.text)
                RcText(
                    if (row.n == 0) "—" else row.intervalLabel,
                    RcTextRole.Rating,
                    Modifier.widthIn(min = 72.dp),
                    color = colors.textSoft,
                    textAlign = TextAlign.End,
                )
            }
        }
        RcText(
            "Again brings a position back today; Easy pushes it out more than a week.",
            RcTextRole.Caption,
            color = colors.textSoft,
        )
    }
}

@Composable
private fun Themes(summary: SessionSummary) {
    if (summary.themes.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("Themes covered")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            summary.themes.forEach { RcTag("${it.label} · ${it.n}", style = RcTagStyle.Metric) }
        }
    }
}

@Composable
private fun NextSteps(summary: SessionSummary, onOpen: (String, String) -> Unit, onTrain: () -> Unit) {
    val lesson = summary.next.lesson
    val puzzles = summary.next.puzzles
    if (lesson != null) {
        RcButton(
            "${lesson.title} · ${lesson.minutes} min",
            { onOpen(lesson.href, "lesson") },
            Modifier.fillMaxWidth(),
            size = RcButtonSize.Large,
            icon = RcIcon.TabLearn,
        )
    }
    if (puzzles.href.isNotEmpty()) {
        RcButton(
            "Continue With Puzzles",
            { onOpen(puzzles.href, "puzzles") },
            Modifier.fillMaxWidth(),
            if (lesson == null) RcButtonVariant.Primary else RcButtonVariant.Secondary,
            RcButtonSize.Large,
            icon = RcIcon.Puzzles,
        )
    }
    RcButton("Back to Train", onTrain, Modifier.testTag("summary-back"), RcButtonVariant.Text)
}

@Composable
private fun SummarySkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
        RcSkeleton(Modifier.size(200.dp, 10.dp))
        RcSkeleton(Modifier.size(240.dp, 32.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { repeat(3) { RcSkeleton(Modifier.weight(1f).height(56.dp)) } }
        RcSkeleton(Modifier.fillMaxWidth().height(180.dp))
    }
}
