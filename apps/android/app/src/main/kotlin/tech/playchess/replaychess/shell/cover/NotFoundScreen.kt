package tech.playchess.replaychess.shell.cover

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcFallenKing
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.shell.LocalRcTopBar
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.Gate

/** A link that leads nowhere. The screen of `AppRoute.NotFound`. */
@Composable
internal fun NotFoundScreen(path: String, navigator: AppNavigator) {
    val bar = LocalRcTopBar.current
    LaunchedEffect(bar) { bar.title = "Not Found" }
    val gate = navigator.gate
    // `replaychess://mistakes` has no slash of its own.
    val address = if (path.isEmpty() || path.startsWith("/")) path else "/$path"
    FailurePage(
        title = "Page Not Found",
        message = "The link may be old or mistyped.",
        overline = listOf("404", shorten(address)).filter(String::isNotEmpty).joinToString(" · "),
        picture = { if (RcArt.Error404.isAvailable) RcArtImage(RcArt.Error404) else RcFallenKing() },
    ) {
        // During the set-up nothing else is open yet.
        if (gate != Gate.Onboarding) {
            RcCard(padding = 0.dp) {
                RcHubRow("Search", { navigator.replace(AppRoute.Search()) }, subtitle = "Positions, legends, players", icon = RcIcon.Search, last = false)
                if (gate == Gate.Open) {
                    RcHubRow(
                        "Play", { navigator.show(AppRoute.Play()) },
                        subtitle = "Legend positions, bots, friends, online", icon = RcIcon.TabPlay,
                    )
                    RcHubRow(
                        "Mistake Bank", { navigator.replace(AppRoute.MistakeBank()) },
                        subtitle = "Positions from your own games", icon = RcIcon.MistakeBank, last = true,
                    )
                } else {
                    RcHubRow(
                        "Legends", { navigator.replace(AppRoute.Learn(LearnSection.Legends())) },
                        subtitle = "Famous games, move by move", icon = RcIcon.TabLearn,
                    )
                    RcHubRow(
                        "Openings", { navigator.replace(AppRoute.Learn(LearnSection.Openings())) },
                        subtitle = "Main lines and their ideas", icon = RcIcon.MoveList, last = true,
                    )
                }
            }
        }
        if (gate == Gate.Open) {
            RcButton("Go Home", { navigator.show(AppRoute.Home) }, size = RcButtonSize.Large, icon = RcIcon.TabHome)
        }
        RcButton("Help Center", { navigator.replace(AppRoute.Help()) }, variant = RcButtonVariant.Text)
    }
}

/** The start and the end of a path that is too long to read. */
private fun shorten(path: String): String = if (path.length <= PATH_SHOWN) path else path.take(PATH_SHOWN / 2) + "…" + path.takeLast(PATH_SHOWN / 2)

private const val PATH_SHOWN = 48
