package tech.playchess.replaychess.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import coil3.request.ImageRequest
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.designsystem.component.RcAccountButton
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcNavRail
import tech.playchess.replaychess.core.designsystem.component.RcTabItem
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcBrandLockup
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarState
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

private val AppTab.icon: RcIcon
    get() = when (this) {
        AppTab.Home -> RcIcon.TabHome
        AppTab.Play -> RcIcon.TabPlay
        AppTab.Train -> RcIcon.TabTrain
        AppTab.Learn -> RcIcon.TabLearn
        AppTab.Review -> RcIcon.TabReview
    }

internal val AppTab.title: String
    get() = when (this) {
        AppTab.Learn -> "Learn"
        AppTab.Review -> "Review"
        else -> root.label
    }

/** The five tabs, for the bar at the bottom and for the rail at the side. */
internal fun tabItems(trainDot: Boolean): List<RcTabItem<AppTab>> = AppTab.entries.map { tab ->
    RcTabItem(tab, tab.title, tab.icon, dot = trainDot && tab == AppTab.Train, dotLabel = "New weakness profile")
}

/** Instead of the tab bar and the bar with the logo, in a window that is wide and lies on its side. */
@Composable
internal fun AppRail(model: ShellViewModel, state: ShellState) = RcNavRail(
    items = tabItems(state.trainDot),
    selected = model.navigator.tab,
    onLogo = { model.selectTab(AppTab.Home) },
    onSelect = model::selectTab,
) { hasRoom ->
    AccountButton(state.user, model.navigator)
    // The sheet behind the picture leads there too.
    if (hasRoom) {
        RcIconButton(RcIcon.Settings, "Settings", Modifier.border(RcStroke.hairline, RcTheme.colors.borderStrong)) {
            model.navigator.push(AppRoute.Settings)
        }
    }
}

/** The logo on the first screen of a tab; a back button, a title and the buttons of the screen on the others. */
@Composable
internal fun AppTopBar(
    bar: RcTopBarState,
    /** Name of the screen below; null on the first screen of a stack. */
    backTo: String?,
    onBack: () -> Unit,
    /** Name of the tab, beside a rail that has the logo already. */
    besideRail: String?,
    account: @Composable () -> Unit,
) = RcTopBar(
    Modifier.background(RcTheme.colors.bg).statusBarsPadding(),
    title = bar.title,
    leading = {
        val margin = Modifier.padding(start = RcSpacing.screenMargin)
        when {
            backTo != null -> RcBackButton(bar.backLabel ?: backTo, bar.onBack ?: onBack)
            besideRail == null -> RcBrandLockup(margin.semantics { heading() })
            bar.title == null -> RcText(besideRail, RcTextRole.NavTitle, margin.semantics { heading() }, color = RcTheme.colors.text)
        }
    },
) {
    bar.actions?.invoke(this)
    if (backTo == null && besideRail == null) account()
}

@Composable
internal fun AccountButton(user: MeUser?, navigator: Navigator) = RcAccountButton(
    user?.name.orEmpty(),
    onClick = { navigator.present(AppRoute.AccountMenu) },
    picture = accountPicture(user?.avatarUrl),
)

/** The photo of an account once it is loaded. Null: there is none, or not yet. */
@Composable
internal fun accountPicture(url: String?): Painter? {
    if (url == null) return null
    val context = LocalContext.current
    val size = with(LocalDensity.current) { RcSize.avatarL.roundToPx() }
    // With a size of its own: otherwise it waits until something draws it, and nothing does before it is loaded.
    val request = remember(context, url, size) { ImageRequest.Builder(context).data(url).size(size).build() }
    val painter = rememberAsyncImagePainter(request)
    val state by painter.state.collectAsState()
    return painter.takeIf { state is AsyncImagePainter.State.Success }
}
