package tech.playchess.replaychess.feature.profile

import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.realtime.user.Presence
import tech.playchess.replaychess.feature.profile.edit.EditProfileScreen
import tech.playchess.replaychess.feature.profile.page.PresenceSource
import tech.playchess.replaychess.feature.profile.page.ProfileScreen
import tech.playchess.replaychess.feature.profile.page.Who
import tech.playchess.replaychess.feature.profile.report.ReportSheet
import javax.inject.Inject

/** The own profile, other players, the form of the own profile, and the one report sheet of the app. */
internal class ProfileScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Profile> { route -> ProfileScreen(Who.Me, route.tab, route.pool) }
        screen<AppRoute.Player> { route -> ProfileScreen(Who.Named(route.username), route.tab, route.pool) }
        screen<AppRoute.PlayerByRef> { route -> ProfileScreen(Who.ByRef(route.ref)) }
        screen<AppRoute.ProfileEdit> { EditProfileScreen() }
        screen<AppRoute.Report> { route -> ReportSheet(route.target) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface ProfileModule {
    @Binds
    @IntoSet
    fun screens(screens: ProfileScreens): FeatureScreens

    companion object {
        @Provides
        fun presence(presence: Presence): PresenceSource = PresenceSource(presence::watch)
    }
}
