package tech.playchess.replaychess.shell

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.label
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.shell.RcBrandLockup
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarState
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Without the inset of the system's navigation bar (ruling R19). */
internal val TabBarHeight: Dp = 56.dp

private val AppTab.icon: RcIcon
    get() = when (this) {
        AppTab.Home -> RcIcon.TabHome
        AppTab.Play -> RcIcon.TabPlay
        AppTab.Train -> RcIcon.TabTrain
        AppTab.Learn -> RcIcon.TabLearn
        AppTab.Review -> RcIcon.TabReview
    }

private val AppTab.title: String
    get() = when (this) {
        AppTab.Learn -> "Learn"
        AppTab.Review -> "Review"
        else -> root.label
    }

/** Five tabs with a line above them. The current one is darker and bolder: no pill and no tint. */
@Composable
internal fun AppTabBar(
    current: AppTab,
    trainDot: Boolean,
    visible: Boolean,
    onSelect: (AppTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    val reduce = RcTheme.reduceMotion
    AnimatedVisibility(
        visible = visible,
        modifier = modifier,
        enter = slideInVertically(RcMotion.sheet.spec(reduce)) { it },
        exit = slideOutVertically(RcMotion.sheet.spec(reduce)) { it },
    ) {
        val colors = RcTheme.colors
        RcChromeFontScale {
            Column(Modifier.fillMaxWidth().background(colors.bg).navigationBarsPadding()) {
                Box(Modifier.fillMaxWidth().height(RcStroke.hairline).background(colors.border))
                Row(Modifier.fillMaxWidth().height(TabBarHeight - RcStroke.hairline).selectableGroup()) {
                    for (tab in AppTab.entries) {
                        TabItem(
                            tab = tab,
                            selected = tab == current,
                            dot = trainDot && tab == AppTab.Train,
                            onClick = { onSelect(tab) },
                            modifier = Modifier.weight(1f).fillMaxHeight(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TabItem(tab: AppTab, selected: Boolean, dot: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    val tint = if (selected) colors.text else colors.textSoft
    Column(
        modifier
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .semantics { if (dot) stateDescription = "New weakness profile" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSize.tabBarGap, Alignment.CenterVertically),
    ) {
        Box {
            Icon(
                painterResource(tab.icon.res(RcIconWeight.Row)),
                contentDescription = null,
                modifier = Modifier.size(RcSize.iconTab),
                tint = tint,
            )
            if (dot) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = RcSize.tabDot / 2, y = -RcSize.tabDot / 4)
                        .size(RcSize.tabDot)
                        .background(colors.accent, CircleShape),
                )
            }
        }
        Text(
            tab.title,
            color = tint,
            style = if (selected) RcTheme.type.tabLabelCurrent else RcTheme.type.tabLabel,
            maxLines = 1,
        )
    }
}

/** Brand mark on the first screen of a tab, back button and title on the others, avatar or the screen's buttons right. */
@Composable
internal fun AppTopBar(
    bar: RcTopBarState,
    /** Name of the screen below; null on the first screen of a stack. */
    backTo: String?,
    user: MeUser?,
    onBack: () -> Unit,
    onAvatar: () -> Unit,
    modifier: Modifier = Modifier,
) = RcChromeFontScale {
    Box(modifier.fillMaxWidth().background(RcTheme.colors.bg).statusBarsPadding().height(RcSize.topBar)) {
        if (backTo == null) {
            RcBrandLockup(Modifier.align(Alignment.CenterStart).padding(start = RcSpacing.screenMargin).semantics { heading() })
        } else {
            BackButton(bar.backLabel ?: backTo, bar.onBack ?: onBack, Modifier.align(Alignment.CenterStart))
        }
        bar.title?.let { title ->
            Text(
                title,
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = TitleMargin)
                    .semantics { heading() },
                color = RcTheme.colors.text,
                style = RcTheme.type.navTitle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            Modifier.align(Alignment.CenterEnd).padding(end = RcSpacing.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val actions = bar.actions
            if (actions != null) actions() else AvatarButton(user, onAvatar)
        }
    }
}

@Composable
private fun BackButton(label: String, onBack: () -> Unit, modifier: Modifier = Modifier) = Row(
    modifier
        .height(RcSize.touchTarget)
        .clickable(role = Role.Button, onClick = onBack)
        .clearAndSetSemantics {
            contentDescription = "Back to $label"
            role = Role.Button
        }
        .padding(start = RcSpacing.s12, end = RcSpacing.s12),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
) {
    Icon(
        painterResource(RcIcon.Back.res()),
        contentDescription = null,
        modifier = Modifier.size(RcSize.iconTab),
        tint = RcTheme.colors.text,
    )
    Text(
        label,
        modifier = Modifier.widthIn(max = BackLabelMaxWidth),
        color = RcTheme.colors.textSoft,
        style = RcTheme.type.ui,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
private fun AvatarButton(user: MeUser?, onClick: () -> Unit, modifier: Modifier = Modifier) = Box(
    modifier
        .size(RcSize.touchTarget)
        .clip(CircleShape)
        .clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = "Account" },
    contentAlignment = Alignment.Center,
) {
    Avatar(user)
}

/** Photo, else initials, else a person: 32 in the bars. */
@Composable
internal fun Avatar(user: MeUser?, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Box(
        modifier
            .size(RcSize.avatarS)
            .clip(CircleShape)
            .background(colors.surfaceElevated)
            .border(RcStroke.hairline, colors.borderStrong, CircleShape)
            .clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        val initials = initialsOf(user?.name.orEmpty())
        when {
            initials.isNotEmpty() -> Text(initials, color = colors.textSoft, style = RcTheme.type.tagMedium)
            else -> Icon(
                painterResource(RcIcon.TabProfile.res()),
                contentDescription = null,
                modifier = Modifier.size(RcSize.iconControl),
                tint = colors.textSoft,
            )
        }
        if (user?.avatarUrl != null) {
            AsyncImage(user.avatarUrl, contentDescription = null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

/** First letter or digit of the first two words: "Mikhail Tal" gives "MT", "knightowl_88" gives "K". */
internal fun initialsOf(name: String): String =
    name.split(' ').mapNotNull { word -> word.firstOrNull(Char::isLetterOrDigit) }.take(2).joinToString("").uppercase()

private val BackLabelMaxWidth = 112.dp

/** Keeps a long title clear of the back button and the avatar. */
private val TitleMargin = 128.dp
