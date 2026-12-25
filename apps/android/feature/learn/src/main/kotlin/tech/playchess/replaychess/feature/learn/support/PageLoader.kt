package tech.playchess.replaychess.feature.learn.support

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse

/** One thing of the catalogue on a screen. */
internal data class Page<T>(
    val value: T? = null,
    /** The extra fields of a list. */
    val meta: JsonObject? = null,
    /** Why the last try failed. With a [value] it is only a note, without one it is the screen. */
    val error: ApiError? = null,
    /** The person asked for it again. */
    val isRefreshing: Boolean = false,
    /** The phone has no network. An answer that never changes comes from the phone then, and no request fails. */
    val isCutOff: Boolean = false,
) {
    val isUnreachable: Boolean get() = isCutOff || error?.isConnectionProblem == true

    /** The page is on the screen from the phone's memory, and the server cannot be reached. */
    val isOffline: Boolean get() = value != null && isUnreachable

    val isMissing: Boolean get() = value == null && error?.code == ApiErrorCode.NOT_FOUND
}

/**
 * Loads a page: the copy on the phone at once, then the server's answer. A refresh that fails leaves what is shown. It loads
 * again when the catalogue has a new version and when the network comes back.
 */
internal class PageLoader<T>(
    private val scope: CoroutineScope,
    private val api: ApiClient,
    viewer: StateFlow<Viewer>,
    online: StateFlow<Boolean>,
    private val request: (version: String?) -> ApiRequest<T>,
) {
    private val page = MutableStateFlow(Page<T>())
    val state: StateFlow<Page<T>> = page.asStateFlow()

    private var version: String? = null
    private var asked: Job? = null

    init {
        scope.launch {
            viewer.filter { it.isKnown }.map { it.catalogVersion }.distinctUntilChanged().collectLatest {
                version = it
                load()
            }
        }
        scope.launch {
            online.collect { isOnline ->
                page.update { it.copy(isCutOff = !isOnline) }
                if (isOnline && page.value.error?.isConnectionProblem == true) refresh()
            }
        }
    }

    /** Pull to refresh, and "Try Again". */
    fun refresh() {
        if (asked?.isActive == true) return
        asked = scope.launch {
            page.update { it.copy(isRefreshing = true) }
            load()
            page.update { it.copy(isRefreshing = false) }
        }
    }

    private suspend fun load() {
        val request = request(version)
        if (page.value.value == null) api.cached(request)?.let(::show)
        try {
            show(api.send(request))
        } catch (problem: ApiException) {
            page.update { it.copy(error = problem.error) }
        }
    }

    private fun show(answer: ApiResponse<T>) = page.update { it.copy(value = answer.data, meta = answer.meta, error = null) }
}
