package tech.playchess.replaychess.feature.game.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.realtime.game.LiveGameCard
import tech.playchess.replaychess.feature.game.model.GameStage

/** The games that run now, for a spectator. */
@Composable
internal fun LiveGamesSheet(stage: GameStage, leave: (() -> Unit) -> Unit) {
    val navigator = LocalNavigator.current
    val entitlement = stage.services.session.state.collectAsState().value.entitlement
    if (entitlement != null && !entitlement.entitled) {
        return RcEmptyCard(
            "Members only",
            "Watching live games is part of the membership.",
            icon = RcIcon.Spectate,
            action = RcAction("See Membership") { leave { navigator.showPaywall(entitlement.paywallReason) } },
        )
    }
    var games by remember { mutableStateOf<List<LiveGameCard>?>(null) }
    var hasFailed by remember { mutableStateOf(false) }
    var tries by remember { mutableIntStateOf(0) }
    LaunchedEffect(tries) {
        // The list moves on by itself; the server wants no more than four questions a minute.
        while (true) {
            val fresh = stage.services.running.get().load()
            hasFailed = fresh == null
            if (fresh != null) games = fresh
            delay(REFRESH_MILLIS)
        }
    }
    val others = games?.filter { it.ref != stage.ref }
    when {
        others == null && hasFailed -> RcEmptyCard(
            "Couldn’t load the live games",
            "Check your connection and try again.",
            icon = RcIcon.Offline,
            action = RcAction("Try Again", icon = RcIcon.Retry) {
                hasFailed = false
                tries++
            },
        )
        others == null -> Column(Modifier.bleed(RcSpacing.sheetPadding)) { repeat(4) { RcSkeletonRow() } }
        others.isEmpty() -> RcEmptyCard("No live games", "There is nothing to watch right now.", icon = RcIcon.Spectate)
        else -> Column(Modifier.bleed(RcSpacing.sheetPadding)) {
            others.forEachIndexed { index, game ->
                RcHubRow(
                    "${game.white.label} vs ${game.black.label}",
                    { leave { navigator.replace(AppRoute.Game(game.ref)) } },
                    subtitle = "${game.tcLabel} · move ${game.moveNumber} · ${game.spectators} watching",
                    icon = RcIcon.Spectate,
                    last = index == others.lastIndex,
                )
            }
        }
    }
}

private val LiveGameCard.Player.label: String get() = rating?.let { "$name $it" } ?: name

private const val REFRESH_MILLIS = 20_000L
