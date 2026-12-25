package tech.playchess.replaychess.feature.profile.page

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.PlayerProfile
import tech.playchess.replaychess.core.data.model.PlayerRelation
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.PaywallWords
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.ProfileText
import tech.playchess.replaychess.feature.profile.title
import tech.playchess.replaychess.feature.profile.ui.ButtonRow
import tech.playchess.replaychess.feature.profile.ui.PlayerAvatar
import tech.playchess.replaychess.feature.profile.ui.isLargeText
import java.util.Locale

@Composable
internal fun ProfileHeader(
    state: ProfileState,
    profile: PlayerProfile,
    online: PlayerPresence?,
    onUnblock: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = RcTheme.colors
    val navigator = LocalNavigator.current
    val player = profile.player
    val bio = player.bio
    val linked = player.linked.filter { it.provider != AccountProvider.Unknown }
    Column(
        modifier.padding(top = RcSpacing.s8, bottom = RcSpacing.s12),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        if (online != null) Online(online)
        Identity(state, profile)
        if (!bio.isNullOrEmpty() && !state.isLimited) RcText(bio, RcTextRole.ButtonSecondary, color = colors.text)
        if (state.isOwn && profile.states.notLinked) {
            RcButton(
                "Link Chess.com or Lichess",
                { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) },
                variant = RcButtonVariant.Secondary,
                icon = RcIcon.SettingsConnections,
            )
        } else if (!state.isLimited && linked.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                linked.forEach { RcText("${it.provider.title} ${it.username}", RcTextRole.Axis, color = colors.textSoft) }
            }
        }
        if (!state.isOwn) Actions(state, player.username, online, onUnblock)
    }
}

@Composable
private fun Online(online: PlayerPresence) = Row(
    Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    Box(Modifier.size(8.dp).background(RcTheme.colors.good))
    val playing = online.activity?.let { "playing ${it.label}" }
    RcText(listOfNotNull("Online now", playing).joinToString(" · "), RcTextRole.Overline, color = RcTheme.colors.good)
}

@Composable
private fun Identity(state: ProfileState, profile: PlayerProfile) {
    val navigator = LocalNavigator.current
    val player = profile.player
    val avatar: @Composable () -> Unit = {
        PlayerAvatar(state.name, player.ref, player.avatarUrl, RcSize.avatarL, Modifier.clearAndSetSemantics {})
    }
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier.semantics(mergeDescendants = true) { heading() }, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText(state.name, RcTextRole.Result, color = RcTheme.colors.text)
            ProfileText.meta(player, state.isOwn).ifEmpty { null }?.let { RcText(it, RcTextRole.Overline, color = RcTheme.colors.textSoft) }
            if (!state.isOwn) {
                RcText(
                    listOfNotNull("@${player.username}", ProfileText.joined(player.joinedAt)).joinToString(" · "),
                    RcTextRole.Axis,
                    color = RcTheme.colors.textSoft,
                )
            }
        }
    }
    val edit: @Composable () -> Unit = {
        if (state.isOwn) {
            RcButton(
                "Edit",
                { navigator.push(AppRoute.ProfileEdit) },
                Modifier.testTag("profile-edit"),
                variant = RcButtonVariant.Secondary,
                size = RcButtonSize.Small,
                description = "Edit profile",
            )
        }
    }
    if (isLargeText) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            avatar()
            words(Modifier.fillMaxWidth())
            edit()
        }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            avatar()
            words(Modifier.weight(1f))
            edit()
        }
    }
}

@Composable
private fun Actions(state: ProfileState, username: String, online: PlayerPresence?, onUnblock: () -> Unit) {
    val navigator = LocalNavigator.current
    val watched = online?.activity?.takeIf { it.spectatable }?.gameRef
    when {
        !state.signedIn -> GuestCard(state.name)
        state.isBlocked -> RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s12) {
            RcText(
                "You blocked ${state.name}. They can't challenge you or be paired with you.",
                RcTextRole.ButtonSecondary,
                color = RcTheme.colors.text,
            )
            RcButton(
                "Unblock", onUnblock,
                variant = RcButtonVariant.Secondary, loading = state.blocking, loadingLabel = "Unblocking…",
            )
        }
        state.isSelf -> RcText("This is how others see your profile.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
        state.canChallenge || watched != null -> {
            val challenge: @Composable (Modifier) -> Unit = { modifier ->
                RcButton(
                    "Challenge",
                    { navigator.push(AppRoute.Play(PlaySetup(PlayTab.Friend, opponent = username.lowercase(Locale.ROOT)))) },
                    modifier.testTag("profile-challenge"),
                    icon = RcIcon.TabPlay,
                )
            }
            val watch: @Composable (Modifier) -> Unit = { modifier ->
                RcButton("Watch Live", { watched?.let { navigator.push(AppRoute.Game(it)) } }, modifier, RcButtonVariant.Secondary, icon = RcIcon.Spectate)
            }
            ButtonRow(buttons = listOfNotNull(challenge.takeIf { state.canChallenge }, watch.takeIf { watched != null }).toTypedArray())
        }
        state.viewer?.relation == PlayerRelation.NonMember -> RcButton(
            PaywallWords.of(PaywallReason.Required).button,
            { navigator.showPaywall() },
            Modifier.fillMaxWidth(),
        )
    }
}

/** Without an account the page can be read; playing needs one. */
@Composable
private fun GuestCard(name: String) = RcCard(gap = RcSpacing.s12) {
    val navigator = LocalNavigator.current
    RcText("Play $name From a Legend Position", RcTextRole.NavTitle, Modifier.semantics { heading() }, color = RcTheme.colors.text)
    RcText(
        "ReplayChess coaches you from your own games. Create an account to challenge $name and keep your history.",
        RcTextRole.ButtonSecondary,
        color = RcTheme.colors.textSoft,
    )
    RcButton("Start Coaching", { navigator.present(AppRoute.SignUp()) }, Modifier.fillMaxWidth())
    RcButton("I Have an Account", { navigator.present(AppRoute.SignIn()) }, Modifier.fillMaxWidth(), RcButtonVariant.Secondary)
}

@Composable
internal fun PrivateProfile(name: String, modifier: Modifier = Modifier) = RcEmptyCard(
    "This Profile Is Private",
    "$name shares only their name and rating. Games, stats and milestones are hidden.",
    modifier,
    icon = RcIcon.PrivateTournament,
)

/** The identity row, the tabs and the rating card, in grey. */
@Composable
internal fun ProfileSkeleton(modifier: Modifier = Modifier) = RcSkeletonRegion(modifier, "Loading profile") {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcSkeleton(Modifier.size(RcSize.avatarL), circle = true)
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                RcSkeleton(Modifier.width(160.dp).height(24.dp))
                RcSkeleton(Modifier.width(220.dp).height(12.dp))
            }
        }
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
        RcSkeleton(Modifier.fillMaxWidth().height(210.dp))
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.buttonLarge))
        SkeletonRows()
    }
}

@Composable
internal fun SkeletonRows(rows: Int = 5) = Column { repeat(rows) { RcSkeletonRow() } }
