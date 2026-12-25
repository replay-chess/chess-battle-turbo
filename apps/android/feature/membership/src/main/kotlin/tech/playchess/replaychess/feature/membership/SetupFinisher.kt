package tech.playchess.replaychess.feature.membership

import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.OnboardingChange
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import javax.inject.Inject

/**
 * Somebody who said "Not Now" in the set-up and became a member later has finished it: the server hears of it, so that no
 * other device asks again.
 */
internal class SetupFinisher @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val preferences: PreferencesStore,
) {
    /** Runs while the app is open. */
    suspend fun follow() {
        combine(session.state, preferences.device) { now, device -> now.me?.takeIf { isFinished(it, device) }?.user?.ref }
            .distinctUntilChanged().filterNotNull().collect(::finish)
    }

    private suspend fun finish(ref: String) {
        val saved = try {
            api.send(MeApi.saveOnboarding(OnboardingChange(complete = true))).data.onboarding
        } catch (_: ApiException) {
            // The next start asks again.
            return
        }
        if (saved.done) session.update { if (it.user.ref == ref) it.copy(onboarding = saved, user = it.user.copy(onboarded = true)) else it }
    }

    internal companion object {
        fun isFinished(me: MeData, device: DevicePreferences): Boolean =
            me.entitlement.entitled && !me.user.onboarded && me.onboarding?.done == false &&
                me.onboarding?.step in setOf("plan", "activating") && me.user.ref in device.planDeclinedBy
    }
}
