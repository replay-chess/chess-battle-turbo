package tech.playchess.replaychess.feature.settings.connected

import android.content.Context
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Immutable
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.LinkedAccountsApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.AccountChange
import tech.playchess.replaychess.core.data.model.AccountLookup
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AccountStatus
import tech.playchess.replaychess.core.data.model.ImportStatus
import tech.playchess.replaychess.core.data.model.LinkContext
import tech.playchess.replaychess.core.data.model.LinkedAccount
import tech.playchess.replaychess.core.data.model.LinkedAccounts
import tech.playchess.replaychess.core.data.model.LinkedAnswer
import tech.playchess.replaychess.core.data.model.LookupProfile
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LichessReturn
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.ui.Words
import java.time.ZoneId
import javax.inject.Inject

/** A short message over the screen. */
internal data class Said(val text: String, val isGood: Boolean)

/** The form on the card of Chess.com. */
@Immutable
internal data class ChessComState(
    val found: AccountLookup? = null,
    val isLookingUp: Boolean = false,
    val isLinking: Boolean = false,
    val error: String? = null,
    /** Server time from which Chess.com may be asked again. */
    val retryAt: Long? = null,
)

@Immutable
internal data class LichessState(val isWaiting: Boolean = false, val error: String? = null)

@Immutable
internal data class ConnectedState(
    val load: LoadState<LinkedAccounts> = LoadState(),
    /** A sync was asked for and its run is in no answer yet. */
    val starting: Set<AccountProvider> = emptySet(),
    val linkedNow: Set<AccountProvider> = emptySet(),
    val chessCom: ChessComState = ChessComState(),
    val lichess: LichessState = LichessState(),
    val isUnlinking: Boolean = false,
    /** Without one, an import waits for the trial or for the membership. */
    val hasTrial: Boolean = false,
) {
    val accounts: List<LinkedAccount> get() = load.value?.items.orEmpty()

    fun account(provider: AccountProvider): LinkedAccount? = accounts.firstOrNull { it.provider == provider }

    val isImporting: Boolean
        get() = starting.isNotEmpty() ||
            accounts.any { it.run?.isActive == true || it.status == AccountStatus.Queued || it.status == AccountStatus.Syncing }
}

/** Linked accounts, their imports, and linking and unlinking them. */
@HiltViewModel
internal class ConnectedViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    private val config: AppConfig,
    private val page: LichessPage,
    private val returns: LichessReturns,
    private val saved: SavedStateHandle,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    private data class Mine(
        val starting: Set<AccountProvider> = emptySet(),
        val linkedNow: Set<AccountProvider> = emptySet(),
        val chessCom: ChessComState = ChessComState(),
        val lichess: LichessState = LichessState(),
        val isUnlinking: Boolean = false,
    )

    val accounts = ScreenLoad(api, viewModelScope) { LinkedAccountsApi.list() }
    private val mine = MutableStateFlow(Mine())
    private val said = Channel<Said>(Channel.BUFFERED)
    val messages: Flow<Said> = said.receiveAsFlow()

    val state: StateFlow<ConnectedState> = combine(accounts.state, mine, session.state) { load, mine, person ->
        val hasTrial = person.entitlement?.trial?.eligible == true
        ConnectedState(load, mine.starting, mine.linkedNow, mine.chessCom, mine.lichess, mine.isUnlinking, hasTrial)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ConnectedState())

    /** What is typed into the form of Chess.com. */
    val name = TextFieldState()

    init {
        viewModelScope.launch { returns.pending.filterNotNull().collect(::lichessCameBack) }
    }

    fun now(): Long = clock.nowMillis()

    private fun say(text: String, isGood: Boolean) {
        val _ = said.trySend(Said(text, isGood))
    }

    // Imports

    /** While games come in: fast at first, then every ten seconds, for ten minutes at most. */
    suspend fun follow() {
        val waits = listOf(3_000L, 3_000L, 5_000L).iterator()
        var waited = 0L
        while (state.value.isImporting && waited < FOLLOW_MILLIS) {
            val wait = if (waits.hasNext()) waits.next() else 10_000L
            delay(wait)
            waited += wait
            poll()
        }
    }

    suspend fun poll() {
        // This request also makes the server go on with an import that waits.
        val runs = try {
            api.send(LinkedAccountsApi.imports()).data.runs
        } catch (_: ApiException) {
            null
        }
        val before = state.value.accounts
        accounts.load(fresh = true)
        if (accounts.state.value.error != null) return
        mine.update { now -> now.copy(starting = now.starting.filter { site -> runs?.any { it.provider == site && it.isActive } == true }.toSet()) }
        for (old in before) {
            if (old.run?.isActive != true) continue
            val new = accounts.state.value.value?.items?.firstOrNull { it.provider == old.provider } ?: continue
            if (new.run?.status != ImportStatus.Done) continue
            val count = (new.importedCount - old.importedCount + (old.run?.imported ?: 0)).coerceAtLeast(0)
            say("Sync finished · ${Words.count(count, "new game")}", true)
            session.refresh()
        }
    }

    fun sync(provider: AccountProvider) {
        if (provider in mine.value.starting) return
        mine.update { it.copy(starting = it.starting + provider) }
        app.lasting().launch {
            try {
                // After a failure the same run goes on where it stopped.
                val failed = state.value.account(provider)?.run?.takeIf { it.status == ImportStatus.Failed }?.ref
                val run = api.send(if (failed == null) LinkedAccountsApi.sync(provider) else LinkedAccountsApi.retryImport(failed)).data.run
                change(provider) { it.copy(run = run, status = AccountStatus.Syncing, lastError = null) }
            } catch (e: ApiException) {
                when (e.error.code) {
                    ApiErrorCode.CONFLICT, ApiErrorCode.RATE_LIMITED -> accounts.load(fresh = true)
                    ApiErrorCode.SUBSCRIPTION_REQUIRED -> say(ConnectedCard.waiting(state.value.hasTrial), false)
                    else -> say("Couldn’t start the sync. Try again.", false)
                }
            } finally {
                mine.update { it.copy(starting = it.starting - provider) }
            }
        }
    }

    fun setAutoImport(provider: AccountProvider, on: Boolean) {
        change(provider) { it.copy(autoImport = on) }
        app.lasting().launch {
            try {
                val fresh = api.send(LinkedAccountsApi.change(provider, AccountChange(on, ZoneId.systemDefault().id))).data
                change(provider) { it.copy(autoImport = fresh.autoImport, nextAutoSyncAt = fresh.nextAutoSyncAt) }
            } catch (_: ApiException) {
                change(provider) { it.copy(autoImport = !on) }
                say("Couldn’t save that. Try again.", false)
            }
        }
    }

    /** [then] when it is gone. */
    fun unlink(provider: AccountProvider, deleteGames: Boolean, then: () -> Unit) {
        if (mine.value.isUnlinking) return
        mine.update { it.copy(isUnlinking = true) }
        app.lasting().launch {
            val isGone = unlinked(provider, deleteGames)
            mine.update { it.copy(isUnlinking = false) }
            if (!isGone) return@launch
            then()
            session.refresh()
        }
    }

    private suspend fun unlinked(provider: AccountProvider, deleteGames: Boolean): Boolean = try {
        val _ = api.send(LinkedAccountsApi.unlink(provider, deleteGames))
        accounts.edit { list -> list.copy(items = list.items.filter { it.provider != provider }) }
        mine.update { it.copy(linkedNow = it.linkedNow - provider) }
        say("${provider.title} disconnected. ${if (deleteGames) "Imported games are being removed." else "Imported games kept."}", true)
        true
    } catch (e: ApiException) {
        if (e.error.code == ApiErrorCode.NOT_FOUND) {
            accounts.load(fresh = true)
            true
        } else {
            say("Couldn’t disconnect ${provider.title}. Try again.", false)
            false
        }
    }

    private fun change(provider: AccountProvider, change: (LinkedAccount) -> LinkedAccount) =
        accounts.edit { list -> list.copy(items = list.items.map { if (it.provider == provider) change(it) else it }) }

    private fun take(answer: LinkedAnswer) {
        val account = answer.account.copy(run = answer.run ?: answer.account.run)
        accounts.edit { list -> list.copy(items = list.items.filter { it.provider != account.provider } + account) }
        mine.update { it.copy(linkedNow = it.linkedNow + account.provider) }
        val site = account.provider.title
        say(account.totalRatedGames?.let { "$site linked · importing ${Words.count(it, "game")}" } ?: "$site linked", true)
        app.launch { session.refresh() }
    }

    // Chess.com

    private fun form(change: (ChessComState) -> ChessComState) = mine.update { it.copy(chessCom = change(it.chessCom)) }

    /** Something else was typed. */
    fun typed() = form { it.copy(error = null) }

    fun forgetFound() = form { it.copy(found = null) }

    fun lookUp() {
        val now = mine.value.chessCom
        if (now.isLookingUp || now.isLinking || (now.retryAt ?: 0) > now()) return
        val name = ChessComName.of(name.text.toString())
        if (!ChessComName.isValid(name)) return form { it.copy(error = WRONG_NAME) }
        form { it.copy(isLookingUp = true, error = null, retryAt = null) }
        viewModelScope.launch {
            try {
                val found = api.send(LinkedAccountsApi.lookupChessCom(name)).data
                form { it.copy(found = found, isLookingUp = false) }
            } catch (e: ApiException) {
                formFailed(e.error, name)
            }
        }
    }

    fun link() {
        val found = mine.value.chessCom.found ?: return
        if (mine.value.chessCom.isLinking) return
        form { it.copy(isLinking = true) }
        app.lasting().launch {
            try {
                val answer = api.send(LinkedAccountsApi.linkChessCom(found.profile.username, LinkContext.Settings, newIdempotencyKey())).data
                name.clearText()
                mine.update { it.copy(chessCom = ChessComState()) }
                take(answer)
            } catch (e: ApiException) {
                formFailed(e.error, found.profile.shownName)
            }
        }
    }

    private fun formFailed(error: ApiError, name: String) = form {
        val base = ChessComState()
        when {
            error.code == ApiErrorCode.NOT_FOUND ->
                base.copy(error = "No Chess.com player called “$name”. Check the spelling; it is the name in your Chess.com profile link.")
            error.code == ApiErrorCode.VALIDATION_FAILED -> base.copy(error = WRONG_NAME)
            error.code == ApiErrorCode.RATE_LIMITED -> base.copy(retryAt = now() + (error.retryAfterSeconds ?: 60) * 1_000L)
            error.reason == "profile_closed" -> base.copy(error = "This Chess.com account is closed, so its games can’t be imported.")
            error.reason == "linked_elsewhere" -> base.copy(error = "This Chess.com account is linked to another ReplayChess account.")
            error.reason == "already_linked" ->
                base.copy(error = "You already linked a different Chess.com account. Disconnect it first.")
            error.isConnectionProblem -> base.copy(error = "You are offline. Try again when you have a connection.")
            else -> base.copy(error = "Chess.com didn’t respond. Try again.")
        }
    }

    // Lichess: the browser has the person now, and a link brings them back, even when the system stopped the app meanwhile.

    fun connectLichess(context: Context) {
        if (mine.value.lichess.isWaiting) return
        val link = LichessLink.random()
        saved[KEY_VERIFIER] = link.verifier
        saved[KEY_STATE] = link.state
        mine.update { it.copy(lichess = LichessState(isWaiting = true)) }
        returns.consume()
        if (!page.open(context, link.address(config.environment == "production"))) endLichess("This phone has no browser to open Lichess with.")
    }

    /** The app is on the screen again. Without an answer from Lichess the person closed the page. */
    fun resumed() {
        if (!mine.value.lichess.isWaiting) return
        viewModelScope.launch {
            // The link may arrive a moment after the activity.
            delay(RETURN_MILLIS)
            if (saved.get<String>(KEY_VERIFIER) != null && returns.pending.value == null) endLichess(CANCELLED)
        }
    }

    private fun endLichess(error: String?) {
        val _ = saved.remove<String>(KEY_VERIFIER)
        val _ = saved.remove<String>(KEY_STATE)
        mine.update { it.copy(lichess = LichessState(error = error)) }
    }

    private suspend fun lichessCameBack(answer: LichessReturn) {
        val link = LichessLink(saved[KEY_VERIFIER] ?: return, saved[KEY_STATE] ?: return)
        returns.consume()
        val exchange = link.exchange(answer)
            ?: return endLichess(if (link.belongs(answer)) CANCELLED else "The Lichess sign-in expired, so nothing was linked. Try again.")
        mine.update { it.copy(lichess = LichessState(isWaiting = true)) }
        try {
            val linked = api.send(LinkedAccountsApi.linkLichess(exchange, newIdempotencyKey())).data
            endLichess(null)
            take(linked)
        } catch (e: ApiException) {
            endLichess(
                when {
                    e.error.reason == "linked_elsewhere" -> "This Lichess account is linked to another ReplayChess account."
                    e.error.reason == "already_linked" -> "You already linked a different Lichess account. Disconnect it first."
                    e.error.code == ApiErrorCode.RATE_LIMITED -> "Too many attempts. Wait a minute, then try again."
                    e.error.isConnectionProblem -> "You are offline, so nothing was linked. Try again when you have a connection."
                    else -> "Lichess didn’t respond, so nothing was linked. Try again."
                },
            )
        }
    }

    private companion object {
        const val WRONG_NAME = "Chess.com usernames are 3–25 letters, digits, - or _."
        const val CANCELLED = "Lichess sign-in was cancelled, so nothing was linked. You can try again."
        const val KEY_VERIFIER = "lichess.verifier"
        const val KEY_STATE = "lichess.state"
        const val RETURN_MILLIS = 700L
        const val FOLLOW_MILLIS = 600_000L
    }
}

internal val LookupProfile.shownName: String get() = displayUsername.ifEmpty { username }
