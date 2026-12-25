package tech.playchess.replaychess.feature.learn

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.feature.learn.drill.DrillScreen
import tech.playchess.replaychess.feature.learn.legends.LegendScreen
import tech.playchess.replaychess.feature.learn.lesson.LessonScreen
import tech.playchess.replaychess.feature.learn.openings.OpeningScreen
import tech.playchess.replaychess.feature.learn.positions.PositionScreen
import tech.playchess.replaychess.feature.learn.search.SearchScreen
import javax.inject.Inject

/**
 * This module holds legends, positions, openings, drills, lessons, guides and the search.
 *
 * Everything here but the lessons works without an account (ruling R24).
 */
internal class LearnScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) {
        registry.screen<AppRoute.Learn> { LearnHome(it.section) }
        registry.screen<AppRoute.Legend> { LegendScreen(it.slug) }
        registry.screen<AppRoute.LegendPosition> { PositionScreen(it.slug) }
        registry.screen<AppRoute.Opening> { OpeningScreen(it.slug) }
        registry.screen<AppRoute.OpeningDrill> { DrillScreen(it.slug) }
        registry.screen<AppRoute.Lesson> { LessonScreen(it.slug, it.source) }
        registry.screen<AppRoute.Search> { SearchScreen(it.query) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface LearnModule {
    @Binds
    @IntoSet
    fun screens(screens: LearnScreens): FeatureScreens
}
