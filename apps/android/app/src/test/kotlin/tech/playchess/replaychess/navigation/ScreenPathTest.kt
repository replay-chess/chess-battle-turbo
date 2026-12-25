package tech.playchess.replaychess.navigation

import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.SettingsSection
import kotlin.test.Test
import kotlin.test.assertEquals

class ScreenPathTest {
    @Test
    fun `nothing that names a person, a game or a search`() {
        val paths = mapOf(
            AppRoute.Home to "/home",
            AppRoute.MistakeBank() to "/train/bank",
            AppRoute.Review("cmdh0abc", ply = 12) to "/review/[ref]",
            AppRoute.ReviewComplete("cmdh0abc") to "/review/[ref]/complete",
            AppRoute.Player("knightowl") to "/[ref]",
            AppRoute.PlayerByRef("cmdh0abc") to "/profile/[ref]",
            AppRoute.ChallengeInvite("ABCD23") to "/join/[ref]",
            AppRoute.Coach(question = "my secret") to "/coach",
            AppRoute.SettingsDetail(SettingsSection.Board) to "/settings/board",
            AppRoute.Legal(LegalDocument.Privacy) to "/privacy",
            AppRoute.Legend("mikhail-tal") to "/legends/[ref]",
            AppRoute.Search(query = "my secret") to "/app/search",
            AppRoute.NotFound("/my/secret") to "/app/not-found",
        )
        for ((route, path) in paths) assertEquals(path, route.screenPath, "$route")
    }
}
