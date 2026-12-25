package tech.playchess.replaychess.shell

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.produceState
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.generated.RcIcon

/** What this phone has of somebody's own things. */
@Immutable
internal data class SavedThings(
    /** Cards that are due. */
    val due: Int = 0,
    val games: Int = 0,
) {
    companion object {
        suspend fun read(services: AppServices): SavedThings {
            val me = services.session.state.value.me ?: return SavedThings()
            val due = if (me.entitlement.entitled) services.api.cached(TrainApi.bank())?.data?.counts?.due else null
            return SavedThings(due ?: 0, services.api.cached(GamesApi.mine())?.data?.size ?: 0)
        }
    }
}

@Composable
internal fun rememberSavedThings(): SavedThings {
    val services = LocalAppServices.current
    return produceState(SavedThings(), services) { value = SavedThings.read(services) }.value
}

/** The ways to what works without the server: on the maintenance page and in the offline sheet. */
@Composable
internal fun SavedRows(saved: SavedThings, onOpen: (AppRoute) -> Unit) = RcCard(padding = 0.dp) {
    if (saved.due > 0) {
        RcHubRow(
            "Mistake Bank", { onOpen(AppRoute.MistakeBank()) },
            subtitle = "${saved.due} due, saved on this device", icon = RcIcon.MistakeBank,
        )
    }
    RcHubRow(
        "Play vs Bot", { onOpen(AppRoute.Play(PlaySetup(tab = PlayTab.Bot))) },
        subtitle = "The engine runs on this device", icon = RcIcon.TabPlay, last = saved.games == 0,
    )
    if (saved.games > 0) {
        RcHubRow("Your Games", { onOpen(AppRoute.Games()) }, subtitle = "Saved on this device", icon = RcIcon.TabReview, last = true)
    }
}
