package tech.playchess.replaychess.feature.review.share

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.ShareFrom
import tech.playchess.replaychess.core.data.model.ShareLink
import tech.playchess.replaychess.core.data.model.ShareRequest
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.feature.review.shared.reviewLine

/** RV6: a public link to a review. Nothing is public before the person makes the link. */
@HiltViewModel(assistedFactory = ShareReviewModel.Factory::class)
internal class ShareReviewModel @AssistedInject constructor(
    @Assisted private val ref: String,
    private val api: ApiClient,
    private val analytics: Analytics,
    private val config: AppConfig,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data object Ready : Phase

        /** The analysis has no picture and no grades to show yet. */
        data object NotDone : Phase

        data object Missing : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    sealed interface Link {
        data object None : Link

        data object Creating : Link

        data class Live(val link: ShareLink) : Link

        data class Failed(val message: String) : Link

        data object Revoked : Link
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    var link: Link by mutableStateOf(Link.None)
        private set
    var showsUsername: Boolean by mutableStateOf(true)
        private set

    /** Under the buttons: what went wrong with the last change. */
    var problem: String? by mutableStateOf(null)
        private set
    var isChanging: Boolean by mutableStateOf(false)
        private set
    private var review: Review? by mutableStateOf(null)
    private var line: ReviewLine? = null

    /** One key until a link is made or turned off: a second try after a lost answer gives the same link. */
    private var key = newIdempotencyKey()

    val live: ShareLink? get() = (link as? Link.Live)?.link

    val preview: SharePreview?
        get() {
            val review = review ?: return null
            return line?.let { SharePreview.of(review, it, showsUsername) }
        }

    init {
        load()
    }

    fun retry() {
        phase = Phase.Loading
        load()
    }

    private fun load() {
        viewModelScope.launch {
            try {
                val fresh = api.send(ReviewApi.review(ref).copy(keep = true)).data
                line = reviewLine(fresh.game.startFen, fresh.game.startPly, fresh.moves)
                if (fresh.status != AnalysisStatus.Done || line == null) {
                    phase = Phase.NotDone
                    return@launch
                }
                review = fresh
                fresh.share?.let {
                    link = Link.Live(it)
                    showsUsername = it.showUsername
                }
                phase = Phase.Ready
            } catch (e: ApiException) {
                val reason = e.error.paywallReason
                phase = when {
                    reason != null -> Phase.Locked(reason)
                    e.error.code == ApiErrorCode.NOT_FOUND || e.error.code == ApiErrorCode.FORBIDDEN -> Phase.Missing
                    else -> Phase.Failed(e.error)
                }
            }
        }
    }

    fun create(from: ShareFrom = ShareFrom.ReviewMenu) {
        if (link == Link.Creating) return
        link = Link.Creating
        problem = null
        viewModelScope.launch {
            try {
                val request = ShareRequest(showsUsername, review?.let(SharePreview::moment)?.ply, from)
                val made = api.send(ReviewApi.share(ref, request, key)).data
                key = newIdempotencyKey()
                showsUsername = made.showUsername
                link = Link.Live(made)
                analytics.track("review_shared", mapOf("source" to "review"))
            } catch (e: ApiException) {
                link = Link.Failed(ShareText.failed(e.error))
            }
        }
    }

    fun showUsername(next: Boolean) {
        if (isChanging || next == showsUsername) return
        showsUsername = next
        problem = null
        val live = live ?: return
        change {
            try {
                link = Link.Live(api.send(ReviewApi.showUsername(live.code, next)).data)
            } catch (e: ApiException) {
                showsUsername = !next
                if (e.error.isOver) link = Link.Revoked else problem = "Couldn’t update the link. Try again."
            }
        }
    }

    fun stop() {
        val live = live ?: return
        if (isChanging) return
        problem = null
        change {
            try {
                api.send(ReviewApi.unshare(live.code))
            } catch (e: ApiException) {
                if (!e.error.isOver) {
                    problem = "Couldn’t turn the link off. Try again."
                    return@change
                }
            }
            key = newIdempotencyKey()
            link = Link.Revoked
        }
    }

    private fun change(action: suspend () -> Unit) {
        isChanging = true
        viewModelScope.launch {
            action()
            isChanging = false
        }
    }

    private val ApiError.isOver: Boolean get() = code == ApiErrorCode.GONE || code == ApiErrorCode.NOT_FOUND

    /** The address of the picture on our own server, never another host. The first picture of a link is drawn when it is asked for. */
    val imageAddress: String?
        get() {
            val path = live?.imageUrl?.substringAfter("://")?.let { "/" + it.substringAfter('/', "") } ?: return null
            return (config.apiOrigin + path).takeIf { path.startsWith("/r/") }
        }

    /** @throws ApiException */
    suspend fun pgn(): String = api.send(ReviewApi.pgn(ref)).data

    @AssistedFactory
    interface Factory {
        fun create(ref: String): ShareReviewModel
    }
}
