package tech.playchess.replaychess.feature.profile.report

import androidx.compose.foundation.text.input.TextFieldState
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.HeadToHeadGame
import tech.playchess.replaychess.core.data.model.Report
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.feature.profile.lasting

internal data class ReportState(
    val form: ReportForm,
    val signedIn: Boolean = true,
    /** The last games against a reported player, to name one. */
    val games: List<HeadToHeadGame> = emptyList(),
    val sending: Boolean = false,
    val sent: Boolean = false,
    val problem: String? = null,
    /** Null while it is not known; then no "Block" is offered. */
    val blocked: Boolean? = null,
    val blocking: Boolean = false,
)

@HiltViewModel(assistedFactory = ReportViewModel.Factory::class)
internal class ReportViewModel @AssistedInject constructor(
    @Assisted target: ReportTarget,
    private val api: ApiClient,
    private val session: SessionStore,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(target: ReportTarget): ReportViewModel
    }

    private val mutable = MutableStateFlow(ReportState(ReportForm(target), signedIn = session.state.value != SessionState.SignedOut))
    val state: StateFlow<ReportState> = mutable.asStateFlow()
    val note = TextFieldState()

    /** Sending the same report twice counts once. A changed one is another report. */
    private var last: Pair<Report, String>? = null

    init {
        val player = mutable.value.form.player
        if (player != null && mutable.value.signedIn) viewModelScope.launch { load(player.username, target) }
    }

    private suspend fun load(username: String, target: ReportTarget) {
        session.state.first { it is SessionState.SignedIn }
        val viewer = try {
            api.send(PlayersApi.viewer(username)).data
        } catch (_: ApiException) {
            return
        }
        val games = if (target is ReportTarget.Player) viewer.h2h?.recent.orEmpty().take(MOST_GAMES) else emptyList()
        mutable.update { it.copy(blocked = viewer.blocked, games = games) }
    }

    fun change(change: (ReportForm) -> ReportForm) = mutable.update { it.copy(form = change(it.form)) }

    fun send() {
        if (mutable.value.sending) return
        val report = mutable.value.form.report(note.text.toString())
        val key = last?.takeIf { it.first == report }?.second ?: newIdempotencyKey()
        last = report to key
        mutable.update { it.copy(sending = true, problem = null) }
        app.lasting().launch {
            try {
                api.send(SupportApi.report(report, key))
                mutable.update { it.copy(sending = false, sent = true) }
            } catch (e: ApiException) {
                mutable.update { it.copy(sending = false, problem = ReportForm.problem(e.error)) }
            }
        }
    }

    fun block(then: (Boolean) -> Unit) {
        val player = mutable.value.form.player ?: return
        if (mutable.value.blocking) return
        mutable.update { it.copy(blocking = true) }
        app.lasting().launch {
            val worked = try {
                api.send(PlayersApi.block(player.username))
                true
            } catch (_: ApiException) {
                false
            }
            mutable.update { it.copy(blocking = false, blocked = if (worked) true else it.blocked) }
            then(worked)
        }
    }

    private companion object {
        const val MOST_GAMES = 10
    }
}
