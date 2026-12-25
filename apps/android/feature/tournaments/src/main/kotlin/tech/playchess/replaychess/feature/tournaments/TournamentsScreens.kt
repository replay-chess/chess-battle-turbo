package tech.playchess.replaychess.feature.tournaments

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.feature.tournaments.arena.ArenaScreen
import tech.playchess.replaychess.feature.tournaments.join.JoinEntry
import tech.playchess.replaychess.feature.tournaments.join.TournamentJoinScreen
import tech.playchess.replaychess.feature.tournaments.list.TournamentListScreen
import tech.playchess.replaychess.feature.tournaments.results.TournamentResultsScreen
import tech.playchess.replaychess.feature.tournaments.support.JoinIntent
import javax.inject.Inject

/** Tournaments: the list, the card of an invitation, the lobby and the running arena, the results (docs/native/analysis/10 §8). */
internal class TournamentsScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Tournaments> { TournamentListScreen(it) }
        screen<AppRoute.TournamentInvite> { TournamentJoinScreen(JoinEntry.Invite(it.code, it.inviter)) }
        screen<AppRoute.TournamentJoin> { TournamentJoinScreen(JoinEntry.Arena(it.slug, it.inviteCode, it.inviter)) }
        screen<AppRoute.Tournament> { ArenaScreen(it) }
        screen<AppRoute.TournamentResults> { TournamentResultsScreen(it) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface TournamentsModule {
    @Binds
    @IntoSet
    fun screens(screens: TournamentsScreens): FeatureScreens

    @Binds
    @IntoSet
    fun joinIntent(intent: JoinIntent): SignOutStep
}
