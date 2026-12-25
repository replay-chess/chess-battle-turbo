package tech.playchess.replaychess.feature.train

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject

/** The Train tab: the hub, the Mistake Bank, the runner, the summaries and the weakness profile. */
internal class TrainScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Train> { MembersOnly(TrainPlace.Hub) { HubScreen() } }
        screen<AppRoute.TrainSession> { route -> MembersOnly(TrainPlace.Session) { SessionScreen(route.start) } }
        screen<AppRoute.MistakeBank> { route -> MembersOnly(TrainPlace.Bank) { BankScreen(route) } }
        screen<AppRoute.SessionSummary> { route -> MembersOnly(TrainPlace.Hub) { SummaryScreen(route) } }
        screen<AppRoute.WeaknessProfile> { route -> MembersOnly(TrainPlace.Weakness) { WeaknessScreen(route) } }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface TrainModule {
    @Binds
    @IntoSet
    fun screens(screens: TrainScreens): FeatureScreens
}
