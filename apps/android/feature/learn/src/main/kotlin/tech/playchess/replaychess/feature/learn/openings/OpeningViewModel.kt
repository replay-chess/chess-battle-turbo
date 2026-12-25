package tech.playchess.replaychess.feature.learn.openings

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.train.OpeningLine
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.MoveCues
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.viewer

/** Where a person is in an opening line (docs/native/analysis/09 section 5.10). */
@Immutable
internal data class OpeningState(
    val page: Page<OpeningDetail> = Page(),
    /** Moves on the board. */
    val ply: Int = 0,
    val isPlaying: Boolean = false,
    val orientation: Side = Side.WHITE,
) {
    private val plies get() = page.value?.plies

    /** Moves that have all their parts. */
    val count: Int get() = plies?.let { minOf(it.san.size, it.uci.size, it.fens.size) } ?: 0
    val canGoBack: Boolean get() = ply > 0
    val canGoOn: Boolean get() = ply < count
    val label: String get() = "Move $ply of $count"

    /** A line of three moves teaches nothing. */
    val canDrill: Boolean get() = count >= OpeningLine.MIN_DRILL_PLIES

    val fen: String get() = plies?.fens?.getOrNull(ply - 1) ?: INITIAL_FEN
    val lastMove: UciMove? get() = plies?.uci?.getOrNull(ply - 1)?.let(UciMove::parse)
    val san: String? get() = plies?.san?.getOrNull(ply - 1)

    /** The family at the start, then what the last move is for. */
    val idea: String
        get() {
            val opening = page.value ?: return ""
            return if (ply == 0) intro(opening) else opening.ideas.getOrNull(ply - 1)?.trim().orEmpty().curly()
        }

    val boardLabel: String
        get() = "Board. " + (san?.let { "After ${MoveText.numbered(ply, it)}." } ?: "Start position.")

    companion object {
        fun intro(opening: OpeningDetail): String = (EcoFamily.of(opening.family) ?: EcoFamily.of(opening.eco))?.intro.orEmpty()
    }
}

/** LN9: one opening. */
@HiltViewModel(assistedFactory = OpeningViewModel.Factory::class)
internal class OpeningViewModel @AssistedInject constructor(
    @Assisted val slug: String,
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    sounds: SoundPlayer,
    haptics: Haptics,
    val analytics: Analytics,
) : ViewModel() {
    private data class Place(val ply: Int = 0, val isPlaying: Boolean = false, val orientation: Side = Side.WHITE)

    private val cues = MoveCues(sounds, haptics)
    private val loader = PageLoader(viewModelScope, api, session.viewer(viewModelScope), status.online) { CatalogApi.opening(slug, it) }
    private val place = MutableStateFlow(Place())
    private var player: Job? = null

    val state: StateFlow<OpeningState> =
        combine(loader.state, place) { page, at -> stateOf(page, at) }
            .stateIn(viewModelScope, SharingStarted.Eagerly, OpeningState())

    init {
        analytics.track("opening_viewed", mapOf("opening" to slug))
        cues.prepare()
    }

    private fun stateOf(page: Page<OpeningDetail>, at: Place) =
        OpeningState(page, at.ply, at.isPlaying, at.orientation).let { it.copy(ply = it.ply.coerceIn(0, it.count)) }

    private val now get() = stateOf(loader.state.value, place.value)

    fun refresh() = loader.refresh()

    fun flip() = place.update { it.copy(orientation = it.orientation.opposite) }

    /** Steps by hand; that stops the line. */
    fun goTo(ply: Int) {
        pause()
        val before = now
        place.update { it.copy(ply = ply.coerceIn(0, before.count)) }
        if (now.ply == before.ply + 1) cue()
    }

    /** Plays from here, from the start when the line is over. */
    fun togglePlay() {
        if (place.value.isPlaying) return pause()
        val before = now
        if (before.count == 0) return
        analytics.track("opening_line_played", mapOf("opening" to slug))
        place.update { it.copy(ply = if (before.canGoOn) before.ply else 0, isPlaying = true) }
        player = viewModelScope.launch {
            while (now.canGoOn) {
                delay(MOVE_MILLIS)
                place.update { it.copy(ply = it.ply + 1) }
                cue()
            }
            place.update { it.copy(isPlaying = false) }
        }
    }

    /** Also when the screen goes away. */
    fun pause() {
        player?.cancel()
        place.update { it.copy(isPlaying = false) }
    }

    private fun cue() {
        now.san?.let(cues::moved)
    }

    @AssistedFactory
    interface Factory {
        fun create(slug: String): OpeningViewModel
    }

    companion object {
        const val MOVE_MILLIS = 900L
    }
}
