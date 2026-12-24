package tech.playchess.replaychess.core.realtime.connection

import dagger.Lazy
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.apiGet
import tech.playchess.replaychess.core.data.model.SocketToken
import java.util.Optional
import javax.inject.Inject

/** The pass for the socket (`03` section 2.2). It is opaque; never write it to a log or to the disk. */
internal fun interface SocketTokens {
    suspend fun fetch(): Answer

    sealed interface Answer {
        data class Token(val value: SocketToken) : Answer

        /** The server does not accept the sign-in: try again, the session may recover. */
        data object Refused : Answer

        /** The server refuses this version of the app. */
        data object UpgradeRequired : Answer

        /** No network, or the server cannot answer now. */
        data object Unavailable : Answer
    }
}

internal class ApiSocketTokens @Inject constructor(private val api: Optional<Lazy<ApiClient>>) : SocketTokens {
    override suspend fun fetch(): SocketTokens.Answer {
        val client = api.map { it.get() }.orElse(null) ?: return SocketTokens.Answer.Unavailable
        return try {
            SocketTokens.Answer.Token(client.send(apiGet<SocketToken>("/api/socket-token")).data)
        } catch (e: ApiException) {
            when (e.error.code) {
                ApiErrorCode.UNAUTHORIZED -> SocketTokens.Answer.Refused
                ApiErrorCode.CLIENT_UPGRADE_REQUIRED -> SocketTokens.Answer.UpgradeRequired
                else -> SocketTokens.Answer.Unavailable
            }
        }
    }
}
