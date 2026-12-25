package tech.playchess.replaychess.feature.membership

import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.StoreClient
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.membership.manage.MembershipScreen
import tech.playchess.replaychess.feature.membership.paywall.PaywallScreen
import tech.playchess.replaychess.feature.membership.store.PlayStore
import javax.inject.Inject

/** The paywall and the membership screen (docs/native/analysis/02, sections 8 and 9), and the banner of a failed payment. */
internal class MembershipScreens @Inject constructor(
    private val memory: PaymentNoticeMemory,
    private val finisher: SetupFinisher,
    private val purchases: PurchaseCenter,
    private val session: SessionStore,
) : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        settings(SettingsSection.Membership) {
            MembershipScreen()
            LifecycleStartEffect(Unit) {
                memory.isMembershipOpen = true
                onStopOrDispose { memory.isMembershipOpen = false }
            }
        }
        screen<AppRoute.Paywall> { PaywallScreen(it.reason, it.returnTo) }
        notice { PaymentNotice(memory) }
        layer {
            LaunchedEffect(Unit) { finisher.follow() }
            // Google Play says itself that a payment failed, once a day at most, and has the button that repairs it.
            val activity = LocalActivity.current
            val session by session.state.collectAsStateWithLifecycle()
            val who = session.me?.user?.ref
            LaunchedEffect(activity, who) { if (who != null) activity?.let { purchases.showMessages(it) } }
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface MembershipModule {
    @Binds
    @IntoSet
    fun screens(screens: MembershipScreens): FeatureScreens

    @Binds
    fun store(store: PlayStore): StoreClient
}
