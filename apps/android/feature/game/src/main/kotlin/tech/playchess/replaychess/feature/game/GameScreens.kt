package tech.playchess.replaychess.feature.game

import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.feature.game.bot.BotGames
import tech.playchess.replaychess.feature.game.bot.BotJournalFiles
import tech.playchess.replaychess.feature.game.bot.BotJournals
import tech.playchess.replaychess.feature.game.ui.GameScreen
import javax.inject.Inject
import javax.inject.Provider

/**
 * Every game: against people, against the engine, from a legend's position, and those of others to watch, while they run and
 * when they are over.
 */
internal class GameScreens @Inject constructor(private val bots: BotGames) : FeatureScreens {
    override fun register(registry: ScreenRegistry) {
        registry.screen<AppRoute.Game> { route -> GameScreen(route.ref) }
        // The ends of games that were finished without a connection go out from the start of the app on.
        bots.start()
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface GameModule {
    @Binds
    @IntoSet
    fun screens(screens: GameScreens): FeatureScreens

    @Binds
    fun journals(files: BotJournalFiles): BotJournals

    @Binds
    @IntoSet
    fun signOut(files: BotJournalFiles): SignOutStep

    companion object {
        /** A provider: the bot games need the session, and the session needs its sign-out steps. */
        @Provides
        @IntoSet
        fun forget(bots: Provider<BotGames>): SignOutStep = SignOutStep { bots.get().forget() }
    }
}
