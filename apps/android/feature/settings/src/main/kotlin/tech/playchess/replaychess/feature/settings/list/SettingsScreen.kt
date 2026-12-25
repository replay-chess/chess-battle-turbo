package tech.playchess.replaychess.feature.settings.list

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.SettingsSectionPage
import tech.playchess.replaychess.feature.settings.ui.ListWidth
import tech.playchess.replaychess.feature.settings.ui.LocalSettingsSplit
import tech.playchess.replaychess.feature.settings.ui.PageTitle
import tech.playchess.replaychess.feature.settings.ui.SettingsWidth
import tech.playchess.replaychess.feature.settings.ui.SplitWidth

/** The list of the settings; on a wide tablet with the open page beside it. */
@Composable
internal fun SettingsScreen() {
    val model = hiltViewModel<SettingsViewModel>()
    val state by model.state.collectAsStateWithLifecycle()
    if (state.hasTraining) FollowLoad(model.training)
    val overlays = LocalRcOverlays.current
    val signOut = {
        overlays.dialog(
            RcDialog(
                "Sign Out?",
                "Your games and progress stay in your account. This phone forgets them until you sign in again.",
                "Sign Out",
                onConfirm = model::signOut,
            ),
        )
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        if (maxWidth >= SplitWidth) SplitSettings(state, signOut) else SettingsList(state, null, null, signOut)
    }
}

@Composable
private fun SplitSettings(state: SettingsState, onSignOut: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(SettingsSection.Board) }
    Row(Modifier.fillMaxSize()) {
        Box(Modifier.width(ListWidth).fillMaxHeight().rcEdges(RcTheme.colors.border, right = true)) {
            SettingsList(state, open, { open = it }, onSignOut)
        }
        CompositionLocalProvider(LocalSettingsSplit provides true) {
            Box(Modifier.weight(1f).fillMaxHeight()) { key(open) { SettingsSectionPage(open) } }
        }
    }
}

/**
 * @param selected the page that is open beside the list
 * @param select null: a row opens its page as a screen of its own
 */
@Composable
internal fun SettingsList(state: SettingsState, selected: SettingsSection?, select: ((SettingsSection) -> Unit)?, onSignOut: () -> Unit) {
    val navigator = LocalNavigator.current
    val prefs = state.preferences
    // The name of the page stands in the serif below the bar.
    RcTopBarContent(title = if (selected == null) "" else "Settings")

    @Composable
    fun page(section: SettingsSection, note: String) = SettingsLink(
        section.title, section.icon, note = note, selected = section == selected,
        modifier = Modifier.testTag("settings-${section.key}"),
    ) {
        if (select != null && section != SettingsSection.Membership) select(section) else navigator.push(AppRoute.SettingsDetail(section))
    }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag("settings"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            Modifier
                .widthIn(max = SettingsWidth)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin)
                .padding(top = RcSpacing.s4, bottom = RcSpacing.s32),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            if (selected == null) PageTitle("Settings")
            state.me?.let { MemberCard(it) { navigator.push(AppRoute.Profile()) } }
            Group("Play") {
                page(SettingsSection.Board, SettingsSummary.board(prefs.board))
                page(SettingsSection.Pieces, SettingsSummary.pieces(prefs.pieces))
                page(SettingsSection.Sounds, SettingsSummary.sounds(prefs.sound))
                if (state.hasTraining) {
                    page(SettingsSection.Training, state.training?.let(SettingsSummary::training) ?: "Daily plan and reminders")
                }
            }
            Group("App") {
                page(SettingsSection.Appearance, SettingsSummary.appearance(prefs.appearance))
                page(SettingsSection.Notifications, SettingsSummary.notifications(prefs.notifications))
            }
            Group("Account") {
                page(SettingsSection.Account, SettingsSummary.account(state.me?.user?.email))
                page(SettingsSection.Connected, SettingsSummary.connected(state.me?.accounts))
                page(SettingsSection.Membership, SettingsSummary.membership(state.me?.entitlement))
            }
            Group("Support") {
                SettingsLink("Help", RcIcon.Help) { navigator.push(AppRoute.Help()) }
                SettingsLink("Contact", RcIcon.Mail) { navigator.push(AppRoute.Contact()) }
                SettingsLink("Blocked Players", RcIcon.Security) { navigator.push(AppRoute.BlockedPlayers) }
                SettingsLink("How We Grade", RcIcon.EngineLineOnly) { navigator.push(AppRoute.HowWeGrade) }
            }
            Group("Legal") {
                for (document in listOf(LegalDocument.Privacy, LegalDocument.Terms, LegalDocument.Cookies, LegalDocument.Licenses)) {
                    SettingsLink(document.title, null) { navigator.push(AppRoute.Legal(document)) }
                }
            }
            RcButton(
                "Sign Out", onSignOut, Modifier.fillMaxWidth().testTag("settings-sign-out"), RcButtonVariant.Secondary, RcButtonSize.Large,
                RcIcon.SignOut, loading = state.isSigningOut, loadingLabel = "Signing Out…",
            )
            RcText(
                "ReplayChess ${state.version}", RcTextRole.Axis, Modifier.align(Alignment.CenterHorizontally).padding(top = RcSpacing.s4),
                color = RcTheme.colors.textSoft,
            )
        }
    }
}

@Composable
private fun MemberCard(me: MeData, onClick: () -> Unit) = RcCard(
    Modifier.fillMaxWidth(), padding = RcSpacing.s12, description = "${me.user.name}, ${SettingsSummary.membership(me.entitlement)}. Open your profile",
    onClick = onClick,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
        Portrait(me.user.name, me.user.ref, me.user.avatarUrl)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(me.user.name, RcTextRole.Button, color = RcTheme.colors.text)
            RcText(SettingsSummary.membership(me.entitlement), RcTextRole.Axis, color = RcTheme.colors.textSoft)
        }
        RcIconImage(RcIcon.RowChevron, tint = RcTheme.colors.textSoft)
    }
}

/** The person's picture, or the initials until it is there. */
@Composable
internal fun Portrait(name: String, seed: String, url: String?, modifier: Modifier = Modifier) {
    if (url == null) return RcAvatarView(name, modifier, RcSize.touchTarget, seed)
    val painter = rememberAsyncImagePainter(url)
    val state by painter.state.collectAsStateWithLifecycle()
    RcAvatarView(name, modifier, RcSize.touchTarget, seed, picture = painter.takeIf { state is AsyncImagePainter.State.Success })
}

@Composable
private fun Group(title: String, rows: @Composable ColumnScope.() -> Unit) = Column(
    Modifier
        .fillMaxWidth()
        .background(RcTheme.colors.surface)
        .border(RcStroke.hairline, RcTheme.colors.border)
        .padding(RcStroke.hairline)
        .padding(bottom = RcSpacing.s4),
) {
    RcOverline(title, Modifier.padding(start = RcSpacing.s16, end = RcSpacing.s16, top = RcSpacing.s16, bottom = RcSpacing.s4))
    rows()
}

/** A row of the list: icon, name, what is set now, an arrow. */
@Composable
internal fun SettingsLink(
    title: String,
    icon: RcIcon?,
    modifier: Modifier = Modifier,
    note: String? = null,
    selected: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = if (note == null) RcSize.touchTarget else RcSize.rowSettings)
            .background(if (selected) colors.fill else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { if (selected) this.selected = true }
            .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s6),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) RcIconImage(icon, size = RcSize.iconTab, weight = RcIconWeight.Row, tint = colors.text)
        Column(Modifier.weight(1f)) {
            RcText(title, RcTextRole.Body, color = colors.text)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        }
        RcIconImage(RcIcon.RowChevron, size = 14.dp, tint = colors.textSoft)
    }
}

/** The name of a page in the bar and in the list. */
internal val SettingsSection.title: String
    get() = when (this) {
        SettingsSection.Board -> "Board"
        SettingsSection.Pieces -> "Pieces"
        SettingsSection.Sounds -> "Sounds and Voice"
        SettingsSection.Training -> "Training"
        SettingsSection.Appearance -> "Appearance"
        SettingsSection.Notifications -> "Notifications"
        SettingsSection.Account -> "Account"
        SettingsSection.Connected -> "Connected Accounts"
        SettingsSection.Membership -> "Membership"
    }

internal val SettingsSection.icon: RcIcon
    get() = when (this) {
        SettingsSection.Board -> RcIcon.SettingsBoard
        SettingsSection.Pieces -> RcIcon.SettingsPieces
        SettingsSection.Sounds -> RcIcon.SettingsSounds
        SettingsSection.Training -> RcIcon.SettingsTraining
        SettingsSection.Appearance -> RcIcon.SettingsAppearance
        SettingsSection.Notifications -> RcIcon.SettingsNotifications
        SettingsSection.Account -> RcIcon.SettingsAccount
        SettingsSection.Connected -> RcIcon.SettingsConnections
        SettingsSection.Membership -> RcIcon.SettingsMembership
    }

internal val LegalDocument.title: String
    get() = when (this) {
        LegalDocument.Privacy -> "Privacy Policy"
        LegalDocument.Terms -> "Terms of Service"
        LegalDocument.Cookies -> "Cookies and Analytics"
        LegalDocument.Licenses -> "Licences"
    }
