package tech.playchess.replaychess.feature.learn.guides

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.model.LegendCard
import tech.playchess.replaychess.core.data.model.LessonBrief
import tech.playchess.replaychess.core.data.model.LessonsData
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.learnRow
import tech.playchess.replaychess.feature.learn.support.readAsOne
import tech.playchess.replaychess.feature.learn.support.viewer
import javax.inject.Inject

/** The guide "Learning from the legends" (docs/native/analysis/09 section 5.5). It reads well without the server too. */
@Immutable
internal data class LegendsGuideState(
    val legends: Page<List<LegendCard>> = Page(),
    val lessons: Page<LessonsData> = Page(),
    val viewer: Viewer,
) {
    data class Step(val number: String, val title: String, val text: String)

    /** [names]: the legends of the catalogue. Null while it loads, or did not. */
    data class Era(val key: EraKey, val period: String, val idea: String, val names: List<String>?)

    /** The lessons to start with. Without them the guide does not speak of lessons at all. */
    val path: List<LessonBrief> get() = if (viewer.showsPractice) lessons.value?.path.orEmpty() else emptyList()

    val eras: List<Era>
        get() = IDEAS.map { era -> era.copy(names = legends.value?.filter { it.eraKey == era.key }?.map { LearnText.shortName(it.name) }) }

    val isRefreshing: Boolean get() = legends.isRefreshing || lessons.isRefreshing

    /** The guide itself is in the app. Only what it leads to needs a connection. */
    val isOffline: Boolean get() = legends.isUnreachable || lessons.isUnreachable

    companion object {
        val STEPS = listOf(
            Step("01", "Watch", "The coach narrates the game move by move."),
            Step("02", "Guess", "At the key moments the lesson stops and you find the move."),
            Step("03", "Play it out", "Continue from the legend’s position against the engine."),
        )

        private val IDEAS = listOf(
            Era(EraKey.Romantic, "1850s", "Attack first, count later", null),
            Era(EraKey.Classical, "1920s", "Simplify into won endgames", null),
            Era(EraKey.Soviet, "1950s", "Preparation and the initiative", null),
            Era(EraKey.Modern, "1970s–", "Precision and dynamic play", null),
        )

        private val NUMBERS = listOf("no", "one", "two", "three", "four", "five")

        /** "Start with these five games" */
        fun heading(count: Int): String =
            if (count == 1) "Start with this game" else "Start with these ${NUMBERS.getOrNull(count) ?: count} games"

        /** "Start with the Opera Game" */
        fun start(lesson: LessonBrief): String =
            if (lesson.title.startsWith("The ")) "Start with the ${lesson.title.drop(4)}" else "Start with ${lesson.title}"

        /** "Morphy · The Opera Game, 1858" */
        fun row(lesson: LessonBrief): String = "${lesson.legendShort} · ${lesson.title}" + if (lesson.year > 0) ", ${lesson.year}" else ""
    }
}

/** LN5: the guide about learning from the legends. */
@HiltViewModel
internal class LegendsGuideViewModel @Inject constructor(
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    val analytics: Analytics,
) : ViewModel() {
    private val viewer = session.viewer(viewModelScope)
    private val legends = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.legends(it) }
    private val lessons = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.lessons(it) }

    val state: StateFlow<LegendsGuideState> = combine(legends.state, lessons.state, viewer, ::LegendsGuideState)
        .stateIn(viewModelScope, SharingStarted.Eagerly, LegendsGuideState(viewer = viewer.value))

    init {
        analytics.track("guide_viewed", mapOf("guide" to "legends"))
    }

    fun refresh() {
        legends.refresh()
        lessons.refresh()
    }
}

@Composable
internal fun LegendsGuideSection(openLegends: () -> Unit) {
    val model = hiltViewModel<LegendsGuideViewModel>()
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    fun clicked(target: String) = model.analytics.track("guide_cta_clicked", mapOf("guide" to "legends", "target" to target))
    LegendsGuidePage(
        state,
        onRefresh = model::refresh,
        // A member plays the lesson. Everyone else meets its legend first.
        openLesson = { lesson ->
            clicked("lesson")
            navigator.push(
                if (state.viewer.isMember) AppRoute.Lesson(lesson.slug, LessonSource.Guide) else AppRoute.Legend(lesson.legendSlug),
            )
        },
        openLegends = {
            clicked("catalogue")
            openLegends()
        },
    )
}

@Composable
internal fun LegendsGuidePage(
    state: LegendsGuideState,
    onRefresh: () -> Unit = {},
    openLesson: (LessonBrief) -> Unit = {},
    openLegends: () -> Unit = {},
) {
    val path = state.path
    LearnPage(isRefreshing = state.isRefreshing, onRefresh = onRefresh) { window ->
        LearnColumn {
            Centred(960.dp) {
                Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s24)) {
                    if (state.isOffline) OfflineNote(onRefresh)
                    RcPageHeader(
                        "How to learn from the games that shaped chess",
                        overline = "Guide · Learning from the legends",
                        padding = PaddingValues(),
                    )
                    if (path.isNotEmpty()) Steps()
                    Eras(state, columns = if (window.isWide(700.dp)) 2 else 1)
                    if (path.isNotEmpty()) FirstLessons(path, openLesson)
                    Actions(path.firstOrNull(), openLesson, openLegends)
                }
            }
        }
    }
}

@Composable
private fun Steps() {
    val soft = RcTheme.colors.textSoft
    RcCard(padding = 0.dp) {
        LegendsGuideState.STEPS.forEachIndexed { index, step ->
            if (index > 0) RcDivider()
            Row(Modifier.fillMaxWidth().padding(RcSpacing.cardPadding).readAsOne(), Arrangement.spacedBy(RcSpacing.s16)) {
                RcText(step.number, RcTextRole.Rating, Modifier.padding(top = RcSpacing.s2).clearAndSetSemantics { }, color = soft)
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                    RcText(step.title, RcTextRole.Button)
                    RcText(step.text, RcTextRole.Ui, color = soft)
                }
            }
        }
    }
}

@Composable
private fun Eras(state: LegendsGuideState, columns: Int) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    RcText("Four eras, four ideas", RcTextRole.SectionSerif, Modifier.semantics { heading() })
    state.eras.chunked(columns).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            row.forEach { era -> EraCard(era, isLoading = state.legends.error == null, Modifier.weight(1f)) }
        }
    }
}

@Composable
private fun EraCard(era: LegendsGuideState.Era, isLoading: Boolean, modifier: Modifier) {
    RcCard(modifier.readAsOne()) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcOverline(LearnText.line(LearnText.era(era.key), era.period), heading = false)
            RcText(era.idea, RcTextRole.CardSerif)
            when {
                era.names != null -> RcText(
                    if (era.names.isEmpty()) "No legends in the catalogue yet" else era.names.joinToString(", "),
                    RcTextRole.Ui,
                    color = RcTheme.colors.textSoft,
                )
                isLoading -> RcSkeleton(Modifier.padding(vertical = RcSpacing.s4).width(140.dp).height(12.dp))
            }
        }
    }
}

@Composable
private fun FirstLessons(path: List<LessonBrief>, onOpen: (LessonBrief) -> Unit) {
    val soft = RcTheme.colors.textSoft
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText(LegendsGuideState.heading(path.size), RcTextRole.SectionSerif, Modifier.semantics { heading() })
            RcText("Each one teaches one idea you can use in your next game. Play them in order.", RcTextRole.Body, color = soft)
        }
        RcCard(padding = 0.dp) {
            path.forEachIndexed { index, lesson ->
                if (index > 0) RcDivider()
                Row(
                    Modifier
                        .fillMaxWidth()
                        .testTag("guide-lesson-${lesson.slug}")
                        .learnRow { onOpen(lesson) }
                        .heightIn(min = 68.dp)
                        .padding(horizontal = RcSpacing.cardPadding, vertical = RcSpacing.s12),
                    Arrangement.spacedBy(RcSpacing.s12),
                    Alignment.CenterVertically,
                ) {
                    RcAvatarView(lesson.legendName, size = 40.dp, style = RcAvatarStyle.Ink)
                    Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
                        RcText(LegendsGuideState.row(lesson), RcTextRole.Button)
                        RcText(lesson.idea.curly(), RcTextRole.Ui, color = soft)
                    }
                    RcIconImage(RcIcon.Forward, tint = soft)
                }
            }
        }
    }
}

@Composable
private fun Actions(first: LessonBrief?, openLesson: (LessonBrief) -> Unit, openLegends: () -> Unit) {
    if (first == null) {
        RcButton("Browse All Legends", openLegends, Modifier.fillMaxWidth().testTag("guide-legends"), size = RcButtonSize.Large)
        return
    }
    LearnButtons(
        second = {
            RcButton("Browse All Legends", openLegends, it.testTag("guide-legends"), RcButtonVariant.Secondary, RcButtonSize.Large)
        },
        equal = true,
    ) {
        RcButton(LegendsGuideState.start(first), { openLesson(first) }, it.testTag("guide-start"), size = RcButtonSize.Large)
    }
}
