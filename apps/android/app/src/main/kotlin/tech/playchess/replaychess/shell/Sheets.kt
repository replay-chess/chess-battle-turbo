package tech.playchess.replaychess.shell

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcIconWeight
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The square bottom sheet of the app: a line on top, a grabber, a title in capitals and a close button. */
@Composable
internal fun AppSheet(title: String?, onClose: () -> Unit, content: @Composable () -> Unit) {
    val colors = RcTheme.colors
    val state = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val windowHeight = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = state,
        sheetMaxWidth = RcSize.maxBoardReview,
        shape = RectangleShape,
        containerColor = colors.surface,
        contentColor = colors.text,
        scrimColor = colors.scrim,
        dragHandle = null,
        // The sheet is a window of its own: its bar icons must follow a theme that changes while it is open.
        properties = ModalBottomSheetProperties(
            isAppearanceLightStatusBars = !colors.isDark,
            isAppearanceLightNavigationBars = !colors.isDark,
        ),
    ) {
        Column(Modifier.heightIn(max = windowHeight * MAX_HEIGHT)) {
            Box(Modifier.fillMaxWidth().height(RcStroke.hairline).background(colors.border))
            Box(
                Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(top = RcSpacing.s8)
                    .size(RcSize.grabberWidth, RcSize.grabberHeight)
                    .background(colors.borderStrong, CircleShape),
            )
            if (title != null) {
                Row(
                    Modifier.fillMaxWidth().padding(start = RcSpacing.sheetPadding, end = RcSpacing.s4, top = RcSpacing.s4),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        title.uppercase(),
                        Modifier.weight(1f).semantics {
                            heading()
                            contentDescription = title
                        },
                        color = colors.textSoft,
                        style = RcTheme.type.overline,
                    )
                    CloseButton { scope.launch { state.hide() }.invokeOnCompletion { onClose() } }
                }
            }
            content()
        }
    }
}

@Composable
private fun CloseButton(onClick: () -> Unit) = Box(
    Modifier
        .size(RcSize.touchTarget)
        .clickable(role = Role.Button, onClick = onClick)
        .semantics { contentDescription = "Close" },
    contentAlignment = Alignment.Center,
) {
    Icon(painterResource(RcIcon.Close.res()), null, Modifier.size(RcSize.iconControl), RcTheme.colors.text)
}

/** A route with `RouteChrome.Sheet`. A feature can take one over by registering a screen for it. */
@Composable
internal fun RouteSheet(route: AppRoute, model: ShellViewModel, state: ShellState) {
    val registered = model.screens.contentFor(route)
    AppSheet(title = if (route == AppRoute.AccountMenu) "Account" else null, onClose = model.navigator::closeSheet) {
        when {
            registered != null -> registered(route)
            route == AppRoute.AccountMenu -> AccountMenu(model, state)
            else -> MissingScreen(route)
        }
    }
}

@Composable
private fun AccountMenu(model: ShellViewModel, state: ShellState) {
    val open: (AppRoute) -> Unit = model.navigator::push
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = RcSpacing.sheetPadding)
            .navigationBarsPadding()
            .padding(bottom = RcSpacing.s8),
    ) {
        if (state.user != null) {
            Row(
                Modifier.fillMaxWidth().padding(vertical = RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            ) {
                Avatar(state.user)
                Text(state.user.name, color = RcTheme.colors.text, style = RcTheme.type.button)
            }
            Divider()
        }
        MenuRow(RcIcon.TabProfile, "Profile") { open(AppRoute.Profile()) }
        MenuRow(RcIcon.SettingsMembership, "Membership") { open(AppRoute.SettingsDetail(SettingsSection.Membership)) }
        MenuRow(RcIcon.SettingsConnections, "Connected Accounts") { open(AppRoute.SettingsDetail(SettingsSection.Connected)) }
        MenuRow(RcIcon.Settings, "Settings") { open(AppRoute.Settings) }
        model.services.prefsOrNull?.let { prefs ->
            val dark = RcTheme.colors.isDark
            MenuRow(RcIcon.SettingsAppearance, if (dark) "Switch to Light Theme" else "Switch to Dark Theme") {
                val theme = if (dark) ThemeChoice.Light else ThemeChoice.Dark
                prefs.update { it.copy(appearance = it.appearance.copy(theme = theme)) }
            }
        }
        Divider()
        MenuRow(RcIcon.Help, "Help") { open(AppRoute.Help()) }
        MenuRow(RcIcon.Security, "Privacy and Terms") { open(AppRoute.Legal(LegalDocument.Privacy)) }
        if (state.signedIn) {
            Divider()
            MenuRow(RcIcon.SignOut, "Sign Out") {
                model.navigator.closeSheet()
                model.signOut()
            }
        }
    }
}

@Composable
private fun MenuRow(icon: RcIcon, label: String, onClick: () -> Unit) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.menuItem)
        .clickable(role = Role.Button, onClick = onClick)
        .padding(horizontal = RcSpacing.s4),
    verticalAlignment = Alignment.CenterVertically,
) {
    Icon(
        painterResource(icon.res(RcIconWeight.Row)),
        contentDescription = null,
        modifier = Modifier.size(RcSize.iconControl),
        tint = RcTheme.colors.textSoft,
    )
    Spacer(Modifier.width(RcSpacing.s12))
    Text(label, color = RcTheme.colors.text, style = RcTheme.type.body)
}

@Composable
private fun Divider() = Box(
    Modifier.fillMaxWidth().padding(vertical = RcSpacing.s4).height(RcStroke.hairline).background(RcTheme.colors.borderSubtle),
)

private const val MAX_HEIGHT = 0.9f
