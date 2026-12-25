package tech.playchess.replaychess.feature.learn.legends

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.LearnApi
import tech.playchess.replaychess.core.data.model.LegendDetail
import tech.playchess.replaychess.core.data.model.LegendLesson
import tech.playchess.replaychess.core.data.model.LegendProgress
import tech.playchess.replaychess.core.data.model.LessonProgressSummary
import tech.playchess.replaychess.core.data.model.PositionCard
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.viewer

/** What the page of one legend decides (docs/native/analysis/09 section 5.2). */
@Immutable
internal data class LegendState(
    val page: Page<LegendDetail> = Page(),
    val viewer: Viewer,
    /** What this member has done of the legend's lessons. Null: not a member, or not known. */
    val progress: LegendProgress? = null,
) {
    /** Lessons are not mentioned while they are switched off for this member. */
    val lessons: List<LegendLesson> get() = page.value?.lessons.orEmpty().takeIf { viewer.showsPractice }.orEmpty()

    /** The position "Play" starts with. Null: no button. */
    val playSlug: String? get() = page.value?.card?.playSlug?.takeIf { viewer.showsPractice }

    /** A living person is never named in a call to action. */
    val playLabel: String
        get() {
            val legend = page.value ?: return ""
            return viewer.visitor.label(if (legend.card.living) "Play This Position" else "Play as ${short(legend)}", "Play")
        }

    /** The lesson the button opens: the next one of a member, else the first. */
    val nextLesson: String? get() = lessons.firstOrNull()?.let { first -> progress?.nextSlug ?: first.slug }

    /** "Lessons with Morphy · 2 of 5" */
    val lessonsLabel: String
        get() = "Lessons with ${page.value?.let(::short).orEmpty()}" + progress?.let { " · ${it.done} of ${it.total}" }.orEmpty().let(LearnText::breaking)

    /** The best result of a member in a lesson. */
    fun stars(lesson: String): Int? = progress?.lessons?.firstOrNull { it.slug == lesson }?.bestStars?.takeIf { it > 0 }

    companion object {
        fun short(legend: LegendDetail): String = legend.short.ifBlank { LearnText.shortName(legend.card.name) }

        /** The server's row of this legend; nothing when the numbers make no sense. */
        fun progress(all: LessonProgressSummary, slug: String): LegendProgress? =
            all.legends.firstOrNull { it.legendSlug == slug && it.total > 0 && it.done in 0..it.total }

        /** "White to move · 5+3" */
        fun positionLine(position: PositionCard): String =
            LearnText.line(LearnText.toMove(position.sideToMove), LearnText.clock(position.tc).label)
    }
}

/** LN2: one legend. */
@HiltViewModel(assistedFactory = LegendViewModel.Factory::class)
internal class LegendViewModel @AssistedInject constructor(
    @Assisted val slug: String,
    private val api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    val analytics: Analytics,
) : ViewModel() {
    private val viewer = session.viewer(viewModelScope)
    private val loader = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.legend(slug, it) }
    private val progress = MutableStateFlow<LegendProgress?>(null)
    private var asked: Job? = null

    val state: StateFlow<LegendState> = combine(loader.state, viewer, progress, ::LegendState)
        .stateIn(viewModelScope, SharingStarted.Eagerly, LegendState(viewer = viewer.value))

    init {
        analytics.track("legend_viewed", mapOf("legend" to slug))
        viewModelScope.launch {
            combine(loader.state, viewer) { page, who -> hasProgress(page, who) }
                .distinctUntilChanged()
                .filter { it }
                .collect { loadProgress() }
        }
    }

    fun refresh() {
        loader.refresh()
        loadProgress()
    }

    /** Also when the person comes back from a lesson. It is only a note on two buttons: when it fails, they show nothing. */
    fun loadProgress() {
        if (!hasProgress(loader.state.value, viewer.value)) {
            progress.value = null
            return
        }
        asked?.cancel()
        asked = viewModelScope.launch {
            try {
                progress.value = LegendState.progress(api.send(LearnApi.progressOf(slug)).data, slug)
            } catch (_: ApiException) {
                // What was shown stays.
            }
        }
    }

    private fun hasProgress(page: Page<LegendDetail>, who: Viewer): Boolean =
        who.isKnown && who.isMember && who.showsPractice && !page.value?.lessons.isNullOrEmpty()

    @AssistedFactory
    interface Factory {
        fun create(slug: String): LegendViewModel
    }
}
