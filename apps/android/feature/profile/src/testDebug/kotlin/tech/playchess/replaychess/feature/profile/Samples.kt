package tech.playchess.replaychess.feature.profile

import kotlinx.coroutines.runBlocking
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.profile.page.GamesList
import tech.playchess.replaychess.feature.profile.page.Page
import tech.playchess.replaychess.feature.profile.page.Part
import tech.playchess.replaychess.feature.profile.page.ProfileState
import tech.playchess.replaychess.feature.profile.page.Who

/** Pages filled from the scenario `member-default`. */
internal object Samples {
    private val api = FixtureApi()
    private val member = FakeSession.of(api).state.value.me
    val ownProfile = runBlocking { api.send(ProfileApi.overview()).data }
    val otherProfile = runBlocking { api.send(PlayersApi.profile("martin_k")).data }
    val form = runBlocking { api.send(ProfileApi.profile()).data }

    fun own(): ProfileState = runBlocking {
        val pool = ownProfile.overview!!.defaultPool
        val games = api.send(GamesApi.mine())
        ProfileState(
            Who.Me,
            Page.Loaded(ownProfile),
            signedIn = true,
            me = member,
            ratings = mapOf(pool to Part.Loaded(ownProfile.overview!!.ratingHistory!!)),
            stats = TimeClass.entries.associateWith { Part.Loaded(api.send(ProfileApi.stats(pool)).data) },
            milestones = Part.Loaded(api.send(ProfileApi.milestones()).data),
            games = GamesList(rows = games.data, total = games.total ?: 52, cursor = null),
        )
    }

    fun other(): ProfileState = runBlocking {
        val overview = otherProfile.overview!!
        ProfileState(
            Who.Named("martin_k"),
            Page.Loaded(otherProfile),
            signedIn = true,
            me = member,
            viewer = api.send(PlayersApi.viewer("martin_k")).data,
            ratings = listOfNotNull(overview.ratingHistory?.let { it.pool to Part.Loaded(it) }).toMap(),
        )
    }
}
