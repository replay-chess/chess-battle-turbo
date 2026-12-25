package tech.playchess.replaychess.core.data.testing

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import org.robolectric.RuntimeEnvironment
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.PhoneState
import tech.playchess.replaychess.core.data.store.TextStore

internal val testConfig = AppConfig(
    siteOrigin = "https://site.test",
    socketOrigin = "wss://socket.test",
    clerkPublishableKey = "",
    environment = "dev",
    versionName = "1.4.0",
    versionCode = 7,
    storePurchases = true,
)

internal val application: Context get() = RuntimeEnvironment.getApplication()

/** Another file for every call, because a file may have only one store in a process. */
internal fun textStore(scope: CoroutineScope): TextStore = TextStore.open(application, "test-${System.nanoTime()}", scope)

internal class FakeAuth(user: AuthUser = AuthUser.Known(ANNA)) : AuthProvider {
    override val user = MutableStateFlow(user)
    val refreshes = mutableListOf<Boolean>()
    var tokens: (Boolean) -> String? = { fresh -> if (fresh) "fresh" else "token-of-${this.user.value.accountId}" }
    var signedOut = 0
    var retries = 0

    override suspend fun token(forceRefresh: Boolean): String? {
        refreshes += forceRefresh
        return if (user.value is AuthUser.Known) tokens(forceRefresh) else null
    }

    override suspend fun signOut() {
        signedOut++
        user.value = AuthUser.None
    }

    override fun retry() {
        retries++
    }

    companion object {
        const val ANNA = "user_anna"
        const val BEN = "user_ben"
    }
}

internal class FakePhone : PhoneState {
    override val online = MutableStateFlow(true)
    override val foreground = MutableStateFlow(true)
}

/** Answers with `data`, or throws. */
internal class FakeApi(var answer: suspend (ApiRequest<*>) -> JsonElement) : ApiClient {
    val sent = mutableListOf<ApiRequest<*>>()
    val saved = mutableMapOf<String, JsonElement>()
    var cleared = 0

    fun sentTo(path: String) = sent.filter { it.path == path }

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        return ApiResponse(read(request, answer(request)))
    }

    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = saved[request.path]?.let { ApiResponse(read(request, it), savedAt = 1) }

    @Suppress("UNCHECKED_CAST")
    private fun <T> read(request: ApiRequest<T>, data: JsonElement): T =
        if (request.response.descriptor == Unit.serializer().descriptor) Unit as T else RcJson.decodeFromJsonElement(request.response, data)

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()

    override suspend fun clearCache() {
        cleared++
        saved.clear()
    }
}

internal fun json(text: String): JsonObject = RcJson.parseToJsonElement(text.trimIndent()) as JsonObject

internal fun failure(status: Int, code: String = "code$status", details: String? = null, retryAfter: Int? = null) =
    ApiException(ApiError(code, status = status, details = details?.let(::json), retryAfterSeconds = retryAfter))

internal fun noNetwork() = ApiException(ApiError(ApiErrorCode.NETWORK))

internal class FakeAnalytics : Analytics {
    val calls = mutableListOf<String>()

    override fun track(name: String, properties: Map<String, Any?>) {
        calls += "track $name"
    }

    override fun screen(path: String) {
        calls += "screen $path"
    }

    override fun identify(userRef: String) {
        calls += "identify $userRef"
    }

    override fun reset() {
        calls += "reset"
    }
}
