package tech.playchess.replaychess.feature.review.complete

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.model.ReviewComplete
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.feature.review.shared.has
import tech.playchess.replaychess.feature.review.shared.isMember
import tech.playchess.replaychess.feature.review.shared.lockedReason

/** RV5: the end of a review. */
@HiltViewModel(assistedFactory = CompleteModel.Factory::class)
internal class CompleteModel @AssistedInject constructor(
    @Assisted val ref: String,
    private val api: ApiClient,
    private val session: SessionStore,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data class Ready(val page: ReviewComplete, val text: CompleteText) : Phase

        /** The analysis has to finish first: the review shows how far it is. */
        data object NotDone : Phase

        data object Missing : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    private var loading: Job? = null

    val lockedReason: PaywallReason? get() = session.state.value.lockedReason
    val hasCoach: Boolean get() = session.state.value.run { has("coach") && isMember }
    val canShare: Boolean get() = session.state.value.isMember

    /** Also when the screen comes back: the drill and the bank change it. */
    fun load() {
        if (loading?.isActive == true) return
        loading = viewModelScope.launch {
            val request = ReviewApi.complete(ref).copy(keep = true)
            if (phase == Phase.Loading) api.cached(request)?.let { show(it.data) }
            try {
                show(api.send(request).data)
            } catch (e: ApiException) {
                failed(e.error)
            }
        }
    }

    fun retry() {
        phase = Phase.Loading
        load()
    }

    private fun show(page: ReviewComplete) {
        phase = Phase.Ready(page, CompleteText.of(page))
    }

    private fun failed(error: ApiError) {
        if (phase is Phase.Ready) return
        val reason = error.paywallReason
        phase = when {
            reason != null -> Phase.Locked(reason)
            error.code == ApiErrorCode.CONFLICT -> Phase.NotDone
            error.code == ApiErrorCode.NOT_FOUND || error.code == ApiErrorCode.FORBIDDEN -> Phase.Missing
            else -> Phase.Failed(error)
        }
    }

    @AssistedFactory
    interface Factory {
        fun create(ref: String): CompleteModel
    }
}
