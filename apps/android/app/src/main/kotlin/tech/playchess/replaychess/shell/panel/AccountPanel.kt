package tech.playchess.replaychess.shell.panel

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.Panel
import tech.playchess.replaychess.shell.ShellState
import tech.playchess.replaychess.shell.ShellViewModel
import tech.playchess.replaychess.shell.accountPicture

/**
 * Behind the picture in the top bar (`05` section 10): the person, the ways to Settings and Help, and sign-out. The navigator
 * closes the sheet before it opens a screen. The rows reach the edges of the sheet, so that a press fills the whole line.
 */
@Composable
internal fun AccountPanel(model: ShellViewModel, state: ShellState) = Panel(gap = RcSpacing.s4, side = 0.dp) {
    val open: (AppRoute) -> Unit = model.navigator::push
    state.user?.let { user ->
        Person(user) { open(AppRoute.Profile()) }
        RcDivider()
    }
    if (state.session != SessionState.SignedOut) {
        Column {
            Row(RcIcon.Settings, "Settings") { open(AppRoute.Settings) }
            Row(RcIcon.SettingsMembership, "Membership") { open(AppRoute.SettingsDetail(SettingsSection.Membership)) }
            Row(RcIcon.SettingsConnections, "Connected Accounts") { open(AppRoute.SettingsDetail(SettingsSection.Connected)) }
            val isDark = RcTheme.colors.isDark
            Row(RcIcon.SettingsAppearance, if (isDark) "Switch to Light Theme" else "Switch to Dark Theme") {
                val theme = if (isDark) ThemeChoice.Light else ThemeChoice.Dark
                model.services.prefs.update { it.copy(appearance = it.appearance.copy(theme = theme)) }
            }
        }
        RcDivider()
    }
    Column {
        Row(RcIcon.Help, "Help") { open(AppRoute.Help()) }
        Row(RcIcon.Security, "Privacy") { open(AppRoute.Legal(LegalDocument.Privacy)) }
        Row(RcIcon.MoveList, "Terms") { open(AppRoute.Legal(LegalDocument.Terms)) }
        Row(RcIcon.ShowPassword, "Analytics") { model.navigator.present(AppRoute.PrivacyChoices) }
    }
    if (state.session != SessionState.SignedOut) {
        RcDivider()
        Row(RcIcon.SignOut, if (model.isSigningOut) "Signing Out…" else "Sign Out", enabled = !model.isSigningOut, onClick = model::signOut)
    }
    RcText(
        "ReplayChess ${model.config.versionName} (${model.config.versionCode})",
        RcTextRole.Caption,
        Modifier.padding(horizontal = RcSpacing.sheetPadding).padding(top = RcSpacing.s4),
        color = RcTheme.colors.textSoft,
    )
}

@Composable
private fun Person(user: MeUser, onClick: () -> Unit) = RcHubRow(
    user.name,
    onClick,
    Modifier.testTag("account-profile"),
    subtitle = user.ratingLabel,
    last = true,
    leading = {
        RcAvatarView(user.name, size = RcSize.touchTarget, seed = user.ref, style = RcAvatarStyle.Neutral, picture = accountPicture(user.avatarUrl))
    },
)

@Composable
private fun Row(icon: RcIcon, label: String, enabled: Boolean = true, onClick: () -> Unit) =
    RcSettingsRow(label, onClick, icon = icon, chevron = false, enabled = enabled, last = true)
