package tech.playchess.replaychess.core.data.http

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import javax.inject.Inject
import javax.inject.Singleton

/** Failures that concern the whole app and not only the call that failed. */
internal sealed interface ApiSignal {
    /** Refused twice, the second time with a fresh token. */
    data class SessionRefused(val path: String) : ApiSignal

    /** 402: what we know about the membership is old. */
    data class MembershipChanged(val path: String) : ApiSignal

    /** 426. */
    data class UpdateRequired(val error: ApiError) : ApiSignal

    data class Maintenance(val error: ApiError) : ApiSignal
}

@Singleton
internal class ApiSignals @Inject constructor() {
    private val events = MutableSharedFlow<ApiSignal>(extraBufferCapacity = 16, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val all: SharedFlow<ApiSignal> = events.asSharedFlow()

    fun report(path: String, error: ApiError) {
        val signal = when {
            error.status == 401 -> ApiSignal.SessionRefused(path)
            error.status == 402 -> ApiSignal.MembershipChanged(path)
            error.code == ApiErrorCode.CLIENT_UPGRADE_REQUIRED -> ApiSignal.UpdateRequired(error)
            error.code == ApiErrorCode.MAINTENANCE -> ApiSignal.Maintenance(error)
            else -> return
        }
        events.tryEmit(signal)
    }
}
