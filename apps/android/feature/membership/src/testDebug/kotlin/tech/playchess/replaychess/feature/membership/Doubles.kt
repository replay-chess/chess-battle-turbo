package tech.playchess.replaychess.feature.membership

import androidx.compose.runtime.Composable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import java.io.File

/** Answers each path with the `data` that a test gave it, or throws. */
internal class FakeApi : ApiClient {
    val sent = mutableListOf<ApiRequest<*>>()
    private val answers = mutableMapOf<String, suspend (ApiRequest<*>) -> JsonElement>()

    fun on(path: String, answer: suspend (ApiRequest<*>) -> JsonElement) {
        answers[path] = answer
    }

    fun on(path: String, data: String) = on(path) { json(data) }

    /** Answers [path] as `packages/native-fixtures` does. */
    fun on(path: String, scenario: String, file: String) = on(path) { fixture(scenario, file) }

    fun sentTo(path: String): List<ApiRequest<*>> = sent.filter { it.path == path }

    @Suppress("UNCHECKED_CAST")
    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        val answer = answers[request.path] ?: throw failure(ApiErrorCode.NOT_FOUND, 404)
        val data = answer(request)
        val value = if (request.response.descriptor == Unit.serializer().descriptor) Unit as T else RcJson.decodeFromJsonElement(request.response, data)
        return ApiResponse(value)
    }

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()

    override suspend fun clearCache() = Unit
}

internal fun json(text: String): JsonObject = RcJson.parseToJsonElement(text.trimIndent()) as JsonObject

/** The `data` of an answer in `packages/native-fixtures`: `fixture("trial", "GET_api_me")`. */
internal fun fixture(scenario: String, file: String): JsonObject =
    json(File(fixtures, "$scenario/$file.json").readText()).getValue("body").jsonObject.getValue("data").jsonObject

internal inline fun <reified T> fixtureOf(scenario: String, file: String): T = RcJson.decodeFromJsonElement(fixture(scenario, file))

/** Tests run in the folder of their module. */
private val fixtures: File = generateSequence(File("").absoluteFile) { it.parentFile }
    .map { File(it, "packages/native-fixtures/scenarios") }.first(File::isDirectory)

internal fun failure(code: String, status: Int = 409, reason: String? = null, message: String = code, retryAfter: Int? = null) = ApiException(
    ApiError(code, message, status, details = reason?.let { json("""{"reason":"$it"}""") }, retryAfterSeconds = retryAfter),
)

internal fun noNetwork() = ApiException(ApiError(ApiErrorCode.NETWORK))

/** What `/api/me` would say is [server]; an update of the phone's copy does not reach it. */
internal class FakeSession(var server: MeData?) : SessionStore {
    override val state = MutableStateFlow(view())
    var refreshes = 0

    val me: MeData get() = (state.value as SessionState.SignedIn).me

    private fun view() = server?.let { SessionState.SignedIn(it) } ?: SessionState.SignedOut

    override suspend fun refresh() {
        refreshes++
        state.value = view()
    }

    override suspend fun signOut() {
        server = null
        refresh()
    }

    override fun update(change: (MeData) -> MeData) {
        (state.value as? SessionState.SignedIn)?.let { state.value = it.copy(me = change(it.me)) }
    }
}

internal class FakePreferences : PreferencesStore {
    override val preferences = MutableStateFlow(Preferences())
    override val sync = MutableStateFlow(PreferencesSync.Idle)
    override val device = MutableStateFlow(DevicePreferences())

    override fun update(change: (Preferences) -> Preferences) {
        preferences.value = change(preferences.value)
    }

    override fun updateDevice(change: (DevicePreferences) -> DevicePreferences) {
        device.value = change(device.value)
    }

    override suspend fun refresh() = Unit

    override suspend fun flush() = Unit
}

internal class FakeClock(var now: Long) : ServerClock {
    override val offsetMillis: StateFlow<Long> = MutableStateFlow(0L)

    override fun nowMillis(): Long = now

    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun deviceMillis(): Long = now
}

internal class FakeAnalytics : Analytics {
    val events = mutableListOf<String>()

    override fun track(name: String, properties: Map<String, Any?>) {
        events += name
    }

    override fun screen(path: String) = Unit

    override fun identify(userRef: String) = Unit

    override fun reset() = Unit
}

/** Writes down where the screens wanted to go. */
internal class FakeNavigator(override val routeAfterSignIn: AppRoute? = null) : Navigator {
    val calls = mutableListOf<Any>()

    override fun push(route: AppRoute) {
        calls += route
    }

    override fun present(route: AppRoute) {
        calls += route
    }

    override fun replace(route: AppRoute) {
        calls += route
    }

    override fun pop() {
        calls += "pop"
    }

    override fun switchTab(tab: AppTab) {
        calls += tab
    }

    override fun showPaywall(reason: PaywallReason) {
        calls += reason
    }

    override fun open(link: String): Boolean = calls.add(link)

    override fun openSystemURL(url: String) {
        calls += url
    }
}

internal object NoOverlays : RcOverlays {
    override fun toast(toast: RcToast) = Unit

    override fun dialog(dialog: RcDialog) = Unit

    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit

    override fun closeSheet() = Unit

    override fun clear() = Unit
}
