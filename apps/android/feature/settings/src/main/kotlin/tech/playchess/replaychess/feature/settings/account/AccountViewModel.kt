package tech.playchess.replaychess.feature.settings.account

import android.net.Uri
import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.Lazy
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.AccountApi
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.DataExport
import tech.playchess.replaychess.core.data.model.ExportStatus
import tech.playchess.replaychess.core.data.model.MyProfile
import tech.playchess.replaychess.core.data.model.ProfileChange
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.NoStepUp
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpCancelled
import tech.playchess.replaychess.core.data.service.confirmed
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.settings.connected.Said
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.ui.SheetHost
import tech.playchess.replaychess.feature.settings.ui.Words
import java.io.IOException
import java.util.Optional
import javax.inject.Inject

@Immutable
internal data class AccountState(
    val methods: SignInMethods = SignInMethods(),
    val email: String? = null,
    val profile: LoadState<MyProfile> = LoadState(),
    val export: DataExport? = null,
    val isRequesting: Boolean = false,
    val isSaving: Boolean = false,
    val exportProblem: String? = null,
) {
    val isPreparing: Boolean get() = export?.status == ExportStatus.Queued || export?.status == ExportStatus.Running

    fun canRequestExport(now: Long): Boolean {
        val export = export ?: return true
        return !isPreparing && export.status != ExportStatus.Ready && (Words.instant(export.nextAllowedAt)?.toEpochMilli() ?: 0) <= now
    }

    fun exportNote(now: Long): String {
        val nothing = "Games as PGN, reviews and settings as JSON"
        val export = export ?: return nothing
        val next = export.nextAllowedAt?.takeIf { (Words.instant(it)?.toEpochMilli() ?: 0) > now }
            ?.let { "You can request another export on ${Words.day(it)}." }
        return when (export.status) {
            ExportStatus.Queued, ExportStatus.Running -> "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour."
            ExportStatus.Ready -> "Your export is ready. The file stays until ${Words.day(export.expiresAt)}."
            ExportStatus.Failed -> "Your last export didn’t finish. ${next ?: "$nothing."}"
            ExportStatus.Expired -> "Your last export expired. ${next ?: "$nothing."}"
            ExportStatus.None, ExportStatus.Unknown -> next ?: nothing
        }
    }
}

/** Settings, Account: the way to sign in, the profile's name and visibility, the export and the end of the account. */
@HiltViewModel
internal class AccountViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val security: AccountSecurity,
    private val clock: ServerClock,
    private val saver: ExportSaver,
    confirmation: Optional<Lazy<StepUp>>,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    private data class Mine(val isRequesting: Boolean = false, val isSaving: Boolean = false, val exportProblem: String? = null)

    private val stepUp: StepUp by lazy { confirmation.map { it.get() }.orElse(NoStepUp) }
    val profile = ScreenLoad(api, viewModelScope) { ProfileApi.profile() }
    val export = ScreenLoad(api, viewModelScope) { AccountApi.export() }
    private val mine = MutableStateFlow(Mine())
    private val said = Channel<Said>(Channel.BUFFERED)
    val messages: Flow<Said> = said.receiveAsFlow()

    val state: StateFlow<AccountState> =
        combine(security.methods, session.state, profile.state, export.state, mine) { methods, session, profile, export, mine ->
            AccountState(
                methods, methods.email ?: session.me?.user?.email?.ifEmpty { null }, profile, export.value,
                mine.isRequesting, mine.isSaving, mine.exportProblem,
            )
        }.stateIn(viewModelScope, SharingStarted.Eagerly, AccountState())

    fun now(): Long = clock.nowMillis()

    private fun say(text: String, isGood: Boolean = true) {
        val _ = said.trySend(Said(text, isGood))
    }

    // What is open above the page. It outlives a turned phone.

    val sheet = SheetHost<AccountSheet>()

    /** Two sheets cannot be open at the same time: this one waits until the first is gone. */
    private var next: (() -> Unit)? = null

    fun changeEmail() = sheet.show(
        EmailForm(viewModelScope, security, stepUp, { state.value.email }) { email ->
            sheet.close()
            say("Email changed to ${Words.masked(email)}")
            app.launch {
                // The server hears of it from Clerk a moment later.
                delay(HEARSAY_MILLIS)
                session.refresh()
            }
        },
    )

    fun changePassword() = sheet.show(
        PasswordForm(viewModelScope, security, stepUp) {
            sheet.close()
            say("Password saved")
        },
    )

    fun changeUsername() = sheet.show(
        UsernameForm(viewModelScope, api, profile.state.value.value?.username) { answer ->
            profile.edit { it.copy(username = answer.username, usernameChangeableAt = answer.nextChangeAt) }
            sheet.close()
            say("Username changed to @${answer.username}")
            app.launch { session.refresh() }
        },
    )

    fun deleteAccount() = sheet.show(DeleteAccount(app.lasting(), api, session, stepUp))

    /** From the sheet that deletes the account: the data first. */
    fun exportInstead() {
        next = { if (state.value.canRequestExport(now())) requestExport() }
        sheet.close()
    }

    fun usernameInstead() {
        next = ::changeUsername
        sheet.close()
    }

    fun sheetGone(gone: AccountSheet?) {
        gone?.close()
        next?.invoke()
        next = null
    }

    // Who can see

    fun setVisibility(visibility: ProfileVisibility) {
        val before = profile.state.value.value?.visibility ?: return
        if (before == visibility) return
        profile.edit { it.copy(visibility = visibility) }
        app.lasting().launch {
            try {
                val fresh = api.send(ProfileApi.saveProfile(ProfileChange(visibility = visibility))).data
                profile.edit { fresh }
            } catch (_: ApiException) {
                profile.edit { it.copy(visibility = before) }
                say("Couldn’t change who can see your games. Try again.", false)
            }
        }
    }

    // Export

    fun requestExport() {
        if (mine.value.isRequesting) return
        mine.update { it.copy(isRequesting = true, exportProblem = null) }
        viewModelScope.launch {
            var problem: String? = null
            try {
                val answer = stepUp.confirmed("download your data") { api.send(AccountApi.requestExport()) }.data
                if (export.state.value.response == null) export.load(fresh = true) else export.edit { answer }
            } catch (e: StepUpCancelled) {
                problem = e.message
            } catch (e: ApiException) {
                // One is running already, or the last one was made today: the page says so.
                if (e.error.code == ApiErrorCode.CONFLICT || e.error.code == ApiErrorCode.RATE_LIMITED) {
                    export.load(fresh = true)
                } else {
                    problem = if (e.error.isConnectionProblem) "You are offline. Try again when you have a connection."
                    else "Couldn’t request the export. Try again."
                }
            }
            mine.update { it.copy(isRequesting = false, exportProblem = problem) }
        }
    }

    /** Asks every ten seconds, later every thirty, for half an hour. */
    suspend fun followExport() {
        var count = 0
        while (state.value.isPreparing && count < 65) {
            delay(if (count < 6) 10_000 else 30_000)
            count++
            export.load(fresh = true)
        }
    }

    /** Downloads the ZIP into the file that the person chose. */
    fun saveExport(target: Uri) {
        if (mine.value.isSaving) return
        mine.update { it.copy(isSaving = true, exportProblem = null) }
        viewModelScope.launch {
            val problem = try {
                saver.save(api.send(AccountApi.exportFile()).data, target)
                say("Your data is saved.")
                null
            } catch (_: ApiException) {
                DOWNLOAD_FAILED
            } catch (_: IOException) {
                DOWNLOAD_FAILED
            }
            mine.update { it.copy(isSaving = false, exportProblem = problem) }
        }
    }

    override fun onCleared() {
        sheet.item?.close()
    }

    private companion object {
        const val HEARSAY_MILLIS = 3_000L
        const val DOWNLOAD_FAILED = "Couldn’t download the file. Try again."
    }
}
