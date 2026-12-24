package tech.playchess.replaychess.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisProgress
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ContinueKind
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import javax.inject.Inject

/** Home's data: one answer, kept up to date by what the server tells this member (07 section 13). */
@HiltViewModel
internal class HomeViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val analytics: Analytics,
    events: UserEvents,
) : ViewModel() {
    val home = ScreenLoad(api, viewModelScope) { MeApi.home() }

    init {
        viewModelScope.launch { events.events.collect(::received) }
        viewModelScope.launch { events.resync.collect { home.changed() } }
        viewModelScope.launch {
            home.state.mapNotNull { it.value }.distinctUntilChangedBy { it.state }.collect { home ->
                track("home_viewed", "state" to home.state.key, "due" to home.bank.due, "has_continue" to (home.`continue` != null))
            }
        }
    }

    /** Pull to refresh: Home and the counts of the shell. */
    suspend fun refresh() {
        home.load(fresh = true)
        try {
            val badges = api.send(MeApi.badges()).data
            session.editBadges { badges }
        } catch (_: ApiException) {
            // The counts of before stay. Home itself says when something is wrong.
        }
    }

    fun track(name: String, vararg properties: Pair<String, Any?>) = analytics.track(name, mapOf(*properties))

    private fun received(event: UserEvent) {
        when (event) {
            is UserEvent.AnalysisProgress -> home.edit { it.withProgress(event) }
            is UserEvent.ImportProgress -> if (home.state.value.value?.import == null) home.changed() else home.edit { it.withImport(event) }
            is UserEvent.ImportFinished -> importEnded(event.provider)
            is UserEvent.ImportFailed -> importEnded(event.provider)
            is UserEvent.BankDueChanged -> due(event.bankDue)
            is UserEvent.MistakesAdded -> due(event.bankDue)
            is UserEvent.AnalysisDone, is UserEvent.AnalysisBatch, is UserEvent.GamesChanged -> home.changed()
            else -> Unit
        }
    }

    private fun importEnded(provider: AccountProvider) {
        home.edit { if (it.import?.provider == provider) it.copy(import = null) else it }
        home.changed()
    }

    private fun due(count: Int) {
        home.edit { it.copy(bank = it.bank.copy(due = count)) }
        home.changed()
    }
}

/** Only for the game on the card, and never backwards. */
internal fun HomeData.withProgress(event: UserEvent.AnalysisProgress): HomeData {
    val next = `continue` ?: return this
    if (next.kind != ContinueKind.Analysing || next.gameRef != event.gameRef) return this
    if (event.gradedPlies <= next.analysis.done && next.analysis.status != AnalysisStatus.Queued) return this
    val progress = AnalysisProgress(AnalysisStatus.Running, maxOf(event.gradedPlies, next.analysis.done), event.totalPlies)
    return copy(`continue` = next.copy(analysis = progress))
}

/** Of the import that is shown, and never backwards. */
internal fun HomeData.withImport(event: UserEvent.ImportProgress): HomeData {
    val row = import?.takeIf { it.provider == event.provider } ?: return this
    return copy(import = row.copy(imported = maxOf(row.imported, event.imported), total = event.total ?: row.total))
}
