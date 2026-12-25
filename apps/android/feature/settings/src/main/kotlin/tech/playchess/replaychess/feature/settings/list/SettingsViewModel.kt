package tech.playchess.replaychess.feature.settings.list

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.TrainPrefs
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import javax.inject.Inject

@Immutable
internal data class SettingsState(
    val me: MeData? = null,
    val preferences: Preferences = Preferences(),
    val training: TrainPrefs? = null,
    /** "1.0.0 (12)" */
    val version: String = "",
    val isSigningOut: Boolean = false,
) {
    /** Plans are for members, and only while the server has them. */
    val hasTraining: Boolean get() = me != null && me.entitlement.member && me.flag("train")
}

@HiltViewModel
internal class SettingsViewModel @Inject constructor(
    api: ApiClient,
    private val session: SessionStore,
    preferences: PreferencesStore,
    config: AppConfig,
) : ViewModel() {
    val training = ScreenLoad(api, viewModelScope) { TrainApi.prefs() }
    private val signingOut = MutableStateFlow(false)
    private val version = "${config.versionName} (${config.versionCode})"

    val state: StateFlow<SettingsState> =
        combine(session.state, preferences.preferences, training.state, signingOut) { session, prefs, training, leaving ->
            SettingsState(session.me, prefs, training.value, version, leaving)
        }.stateIn(
            viewModelScope, SharingStarted.WhileSubscribed(STOP_MILLIS),
            SettingsState(session.state.value.me, preferences.preferences.value, version = version),
        )

    fun signOut() {
        if (signingOut.value) return
        signingOut.value = true
        viewModelScope.launch {
            session.signOut()
            signingOut.update { false }
        }
    }

    private companion object {
        const val STOP_MILLIS = 5_000L
    }
}
