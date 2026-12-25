package tech.playchess.replaychess.feature.tournaments

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject

/**
 * This module holds the tournaments list, lobby, arena, join, results.
 *
 * Screens of [AppRoute.Tournaments], [AppRoute.Tournament], [AppRoute.TournamentJoin], [AppRoute.TournamentInvite],
 * [AppRoute.TournamentResults].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class TournamentsScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface TournamentsModule {
    @Binds
    @IntoSet
    fun screens(screens: TournamentsScreens): FeatureScreens
}
