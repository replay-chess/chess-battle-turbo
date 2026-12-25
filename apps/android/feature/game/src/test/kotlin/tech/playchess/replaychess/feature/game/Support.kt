package tech.playchess.replaychess.feature.game

import androidx.compose.runtime.Composable
import dagger.Lazy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.chess.engine.EngineState
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.api.ServerEvent
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.GameClock
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameHeader
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GamePlayer
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.GameViewer
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.model.ViewerRole
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.DeviceGame
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.feature.game.bot.BotGames
import tech.playchess.replaychess.feature.game.bot.BotJournals
import tech.playchess.replaychess.feature.game.model.GameServices
import java.io.File

const val NOW = 1_798_137_000_000L

/** A blitz game between two people; White is ours unless [me] says otherwise. */
fun liveState(
    moves: List<String> = emptyList(),
    phase: GameTurnPhase = GameTurnPhase.Playing,
    me: Side? = Side.WHITE,
    startFen: String = INITIAL_FEN,
): GameSnapshot {
    val line = GameLine.replay(startFen, moves).lineOrNull!!
    return GameSnapshot(
        ref = "c00000000000000000000001",
        serverNow = NOW,
        mode = GameMode.Online,
        rated = true,
        timeClass = TimeClass.Blitz,
        tc = GameClock(300_000, 3_000, "5+3"),
        header = GameHeader(right = "Blitz 5+3 · rated"),
        startFen = startFen,
        startPly = line.startPly,
        moves = moves.joinToString(" "),
        fen = line.fen,
        turn = line.turn,
        inCheck = line.isCheck,
        phase = phase,
        clocks = GameClocks(200_000, 190_000, line.turn.takeIf { phase == GameTurnPhase.Playing }, NOW),
        players = Sides(
            GamePlayer(ref = "u1", displayName = "knightowl_88", initials = "KN", rating = 1184, online = true),
            GamePlayer(ref = "u2", displayName = "vera_b", initials = "VB", rating = 1206, online = true),
        ),
        you = GameViewer(if (me == null) ViewerRole.Spectator else ViewerRole.Player, me),
    )
}

fun clientGame(state: GameSnapshot, bot: Boolean = false) =
    ClientGame.open(state, joined = true, connection = RealtimeStatus.Live, now = NOW, bot = bot)

private val fixtures = File("../../../../packages/native-fixtures/scenarios")

private fun find(name: String, scenario: String): File? =
    listOf(scenario, "member-default").map { File(fixtures, "$it/$name.json") }.firstOrNull(File::exists)

/** Answers like the server of the fixtures. */
fun fixtures(request: ApiRequest<*>, scenario: String = "member-default"): JsonElement? {
    val name = "${request.method.name.uppercase()}_${request.path.trim('/').replace('/', '_')}"
    val file = find(name, scenario) ?: find(name.replace(Regex("(?<=api_games_)[^_]+"), "{ref}"), scenario) ?: return null
    return RcJson.parseToJsonElement(file.readText()).jsonObject.getValue("body").jsonObject["data"]
}

private fun answer(name: String, scenario: String): JsonElement {
    val file = find(name, scenario) ?: error("no fixture $name")
    return RcJson.parseToJsonElement(file.readText()).jsonObject.getValue("body").jsonObject.getValue("data")
}

/** A game of the fixtures, as the server sends it. */
fun fixture(ref: String): GameDetail = RcJson.decodeFromJsonElement(GameDetail.serializer(), answer("GET_api_games_$ref", "member-default"))

fun me(scenario: String = "member-default"): MeData = RcJson.decodeFromJsonElement(MeData.serializer(), answer("GET_api_me", scenario))

/** Plays the given replies, then the first legal move. */
class ScriptedEngine(vararg replies: String, private val best: String = "g1f3") : EngineHost {
    private val replies = ArrayDeque(replies.toList())
    var isBroken = false
    var searches = 0
    var holds = 0
    override val state = MutableStateFlow<EngineState>(EngineState.Ready)

    override fun hold(): AutoCloseable {
        holds++
        return AutoCloseable { holds-- }
    }

    override suspend fun newGame() {
        if (isBroken) throw EngineException("broken")
    }

    override suspend fun search(request: EngineRequest): List<EngineLine> {
        if (isBroken) throw EngineException("broken")
        searches++
        val line = GameLine.replay(request.startFen, request.moves).lineOrNull ?: return emptyList()
        val legal = line.toChess().legalUciMoves().map { it.uci }
        // Only a hint asks without a limit of nodes.
        val uci = if (request.nodes == null) best else replies.firstOrNull()?.also { replies.removeFirst() }
        return listOf(EngineLine(uci?.takeIf { it in legal } ?: legal.firstOrNull() ?: return emptyList(), null, 0, 1))
    }

    override fun stop() = Unit
}

/** Answers by path. Null: no network. */
class FakeApi(var answer: suspend (ApiRequest<*>) -> JsonElement?) : ApiClient {
    val sent = mutableListOf<ApiRequest<*>>()
    val saved = mutableMapOf<String, JsonElement>()

    fun sentTo(end: String) = sent.filter { it.path.endsWith(end) }

    override suspend fun <T> send(request: ApiRequest<T>): ApiResponse<T> {
        sent += request
        val data = answer(request) ?: throw ApiException(ApiError(ApiErrorCode.NETWORK))
        return ApiResponse(read(request, data))
    }

    override suspend fun <T> cached(request: ApiRequest<T>): ApiResponse<T>? = saved[request.path]?.let { ApiResponse(read(request, it), savedAt = 1) }

    @Suppress("UNCHECKED_CAST")
    private fun <T> read(request: ApiRequest<T>, data: JsonElement): T =
        if (request.response.descriptor == Unit.serializer().descriptor) Unit as T else RcJson.decodeFromJsonElement(request.response, data)

    override fun stream(request: ApiRequest<*>): Flow<ServerEvent> = emptyFlow()
    override suspend fun clearCache() = saved.clear()
}

fun json(text: String): JsonElement = RcJson.parseToJsonElement(text)

/** The end of a bot game, as the server takes it. */
val COMPLETED = json("""{"status":"COMPLETED","outcome":"BLACK","method":"resignation","analysis":{"status":"queued","etaSec":40}}""")

internal class FakeJournals : BotJournals {
    val files = mutableMapOf<String, BotJournal>()
    override suspend fun read(ref: String) = files[ref]
    override suspend fun write(ref: String, journal: BotJournal) {
        files[ref] = journal
    }
    override suspend fun remove(ref: String) {
        files -= ref
    }
    override suspend fun refs() = files.keys.sorted()
}

class FakeDeviceGames : DeviceGames {
    val games = mutableMapOf<String, DeviceGame>()
    override suspend fun start(startFen: String, human: Side, botElo: Int, clock: ClockSeconds?): DeviceGame =
        DeviceGame("device-${games.size + 1}", startFen, human, botElo, clock, NOW).also { games[it.ref] = it }
    override suspend fun game(ref: String) = games[ref]
    override suspend fun save(ref: String, journal: BotJournal) {
        games[ref] = games[ref]?.copy(journal = journal) ?: return
    }
    override suspend fun remove(ref: String) {
        games -= ref
    }
    override suspend fun unfinished() = games.values.firstOrNull { !it.hasEnded }
}

class FakeAuth : AuthProvider {
    override val user = MutableStateFlow<AuthUser>(AuthUser.Known("user_anna"))
    override suspend fun token(forceRefresh: Boolean) = "token"
    override suspend fun signOut() {
        user.value = AuthUser.None
    }
    override fun retry() = Unit
}

class FakeSession(me: MeData?) : SessionStore {
    override val state = MutableStateFlow(if (me == null) SessionState.SignedOut else SessionState.SignedIn(me))
    override suspend fun refresh() = Unit
    override suspend fun signOut() = Unit
}

class FakeSystem : SystemStatus {
    override val notice = MutableStateFlow<SystemNotice?>(null)
    override val updateRequired = MutableStateFlow<UpdateRequired?>(null)
    override val newVersion = MutableStateFlow<UpdateRequired?>(null)
    override val online = MutableStateFlow(true)
    override suspend fun refresh() = Unit
}

class FakePrefs(preferences: Preferences = Preferences()) : PreferencesStore {
    override val preferences = MutableStateFlow(preferences)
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

class FakeRealtime : Realtime {
    override val status = MutableStateFlow(RealtimeStatus.Live)
    override val auth = MutableStateFlow<RealtimeAuth>(RealtimeAuth.Ok)
    override fun hold(reason: RealtimeHold) = AutoCloseable {}
    override fun events(name: String): Flow<JsonObject> = emptyFlow()
    override suspend fun command(name: String, payload: JsonObject, timeoutMillis: Long): CommandResult = CommandResult.Failed("offline")
    override fun onEveryConnect(join: suspend () -> Unit) = AutoCloseable {}
}

class FakeClock(var now: Long = NOW) : ServerClock {
    override val offsetMillis = MutableStateFlow(0L)
    override fun nowMillis() = now
    override fun deviceMillis() = now
    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
}

class FakeFeedback : SoundPlayer, Haptics {
    val sounds = mutableListOf<SoundCue>()
    val haptics = mutableListOf<HapticCue>()
    override fun prepare() = Unit
    override fun play(cue: SoundCue, byOpponent: Boolean) {
        sounds += cue
    }
    override fun perform(cue: HapticCue) {
        haptics += cue
    }
}

class FakeNavigator : Navigator {
    val calls = mutableListOf<String>()
    override fun push(route: AppRoute) {
        calls += "push $route"
    }
    override fun present(route: AppRoute) {
        calls += "present $route"
    }
    override fun replace(route: AppRoute) {
        calls += "replace $route"
    }
    override fun pop() {
        calls += "pop"
    }
    override fun switchTab(tab: AppTab) = Unit
    override fun showPaywall(reason: PaywallReason) {
        calls += "paywall $reason"
    }
    override fun open(link: String) = calls.add("open $link")
    override fun openSystemURL(url: String) = Unit
}

class FakeOverlays : RcOverlays {
    val toasts = mutableListOf<String>()
    override fun toast(toast: RcToast) {
        toasts += toast.text
    }
    override fun dialog(dialog: RcDialog) = Unit
    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit
    override fun closeSheet() = Unit
    override fun clear() = Unit
}

/** The services of a game screen without a phone and without a server. */
internal class World(
    scope: CoroutineScope,
    val engine: ScriptedEngine = ScriptedEngine(),
    scenario: String = "member-default",
    answer: suspend (ApiRequest<*>) -> JsonElement? = { null },
) {
    val api = FakeApi(answer)
    val journals = FakeJournals()
    val deviceGames = FakeDeviceGames()
    val auth = FakeAuth()
    val session = FakeSession(me(scenario))
    val system = FakeSystem()
    val clock = FakeClock()
    val prefs = FakePrefs()
    val feedback = FakeFeedback()
    val realtime = FakeRealtime()
    val bots = BotGames(api, engine, journals, deviceGames, auth, session, system, clock, scope)
    val services = GameServices(
        api = api,
        session = session,
        prefs = prefs,
        realtime = realtime,
        clock = clock,
        sounds = feedback,
        haptics = feedback,
        live = Lazy { error("no live games here") },
        bots = bots,
        deviceGames = deviceGames,
        running = Lazy { error("no live games here") },
        config = AppConfig("https://site.test", "wss://socket.test", "", "dev", "1.0", 1, storePurchases = true),
    )
}

/** Waits until [isTrue], at most [millis] of the time of the test. */
suspend fun until(millis: Long = 10_000, isTrue: () -> Boolean): Boolean {
    repeat((millis / 20).toInt()) {
        if (isTrue()) return true
        delay(20)
    }
    return isTrue()
}

/** The position after these moves. */
fun fenAfter(vararg moves: String): String = Chess(INITIAL_FEN).apply { moves.forEach { play(it) } }.fen
