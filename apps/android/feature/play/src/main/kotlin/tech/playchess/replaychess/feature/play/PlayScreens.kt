package tech.playchess.replaychess.feature.play

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.feature.play.accept.ChallengeAcceptScreen
import tech.playchess.replaychess.feature.play.challenge.ChallengeLinks
import tech.playchess.replaychess.feature.play.challenge.ChallengeShareScreen
import tech.playchess.replaychess.feature.play.hub.PlayHubScreen
import tech.playchess.replaychess.feature.play.legend.LegendStartScreen
import tech.playchess.replaychess.feature.play.queue.QueueScreen
import tech.playchess.replaychess.feature.play.shared.SharedPositionScreen
import javax.inject.Inject

/** The Play hub, matchmaking, invitations of friends, shared positions, the start of a legend practice game. */
internal class PlayScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Play> { PlayHubScreen(it.setup) }
        screen<AppRoute.Queue> { QueueScreen(it) }
        screen<AppRoute.ChallengeShare> { ChallengeShareScreen(it.code) }
        screen<AppRoute.ChallengeInvite> { ChallengeAcceptScreen(it.code) }
        screen<AppRoute.LegendGame> { LegendStartScreen(it) }
        screen<AppRoute.SharedPosition> { SharedPositionScreen(it.code) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface PlayModule {
    @Binds
    @IntoSet
    fun screens(screens: PlayScreens): FeatureScreens

    @Binds
    @IntoSet
    fun links(links: ChallengeLinks): SignOutStep
}
