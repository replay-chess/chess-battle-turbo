package tech.playchess.replaychess.feature.settings.account

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.ConsentMethod
import tech.playchess.replaychess.core.data.model.ExportStatus
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.HostedSheet
import tech.playchess.replaychess.feature.settings.ui.PreferencesBanner
import tech.playchess.replaychess.feature.settings.ui.PreferencesMark
import tech.playchess.replaychess.feature.settings.ui.SettingsChoice
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsLinkRow
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch
import tech.playchess.replaychess.feature.settings.ui.Words

/** `11` section 8: sign-in, identity, privacy, the person's data and the end of the account. */
@Composable
internal fun AccountSettings(model: AccountViewModel = hiltViewModel()) {
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    val owner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val chooseFile = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { target ->
        if (target != null) model.saveExport(target)
    }
    FollowLoad(model.profile)
    FollowLoad(model.export)
    LaunchedEffect(model) {
        model.messages.collect { overlays.toast(RcToast(it.text, if (it.isGood) RcToastKind.Success else RcToastKind.Error)) }
    }
    LaunchedEffect(model, state.isPreparing, owner) {
        if (state.isPreparing) owner.repeatOnLifecycle(Lifecycle.State.STARTED) { model.followExport() }
    }
    val refresh: suspend () -> Unit = {
        coroutineScope { listOf(model.profile, model.export).map { async { it.load(fresh = true) } }.awaitAll() }
    }
    Column {
        RcPullToRefresh(refresh, Modifier.weight(1f)) {
            SettingsPage("Account", Modifier.testTag("account"), actions = { PreferencesMark() }) {
                SignIn(state, model::changeEmail, model::changePassword)
                Identity(state, model::changeUsername, model::setVisibility) { scope.launch { model.profile.load() } }
                Privacy()
                YourData(
                    state, model.now(), onRequest = model::requestExport, onSave = { chooseFile.launch("ReplayChess-data.zip") },
                    onDelete = model::deleteAccount,
                )
            }
        }
        PreferencesBanner()
    }
    val open = model.sheet.item
    HostedSheet(model.sheet, { it.title }, locked = open?.isBusy == true, onGone = { model.sheetGone(open) }) { sheet ->
        when (sheet) {
            is EmailForm -> EmailSheet(sheet)
            is PasswordForm -> PasswordSheet(sheet)
            is UsernameForm -> UsernameSheet(sheet)
            is DeleteAccount -> DeleteSheet(sheet, onKeep = model.sheet::close, onExport = model::exportInstead, onUsername = model::usernameInstead)
        }
    }
}

private val AccountSheet.title: String
    get() = when (this) {
        is EmailForm -> "Email"
        is PasswordForm -> "Password"
        is UsernameForm -> "Username"
        is DeleteAccount -> "Can’t be undone"
    }

@Composable
private fun Change(label: String, what: String, onClick: () -> Unit) = RcButton(
    label, onClick, Modifier.testTag("change-${what.lowercase()}"), RcButtonVariant.Secondary, RcButtonSize.Small, description = "$label, $what",
)

@Composable
internal fun ColumnScope.SignIn(state: AccountState, onEmail: () -> Unit, onPassword: () -> Unit) = SettingsGroup("Sign-in") {
    SettingsRow("Email", note = state.email?.let(Words::masked)) { Change("Change", "Email", onEmail) }
    SettingsRow("Password", note = AccountText.password(state.methods), last = state.methods.providers.isEmpty()) {
        Change(if (state.methods.hasPassword) "Change" else "Set a Password", "Password", onPassword)
    }
    state.methods.providers.forEachIndexed { index, provider ->
        SettingsRow(
            provider.name, note = "Signed in with ${Words.masked(provider.email)}", last = index == state.methods.providers.lastIndex,
        ) { RcTag("Connected", tone = RcTone.Good) }
    }
}

@Composable
internal fun ColumnScope.Identity(state: AccountState, onUsername: () -> Unit, onVisibility: (ProfileVisibility) -> Unit, onRetry: () -> Unit) =
    SettingsGroup("Identity") {
        val navigator = LocalNavigator.current
        val profile = state.profile.value
        val failure = LoadFailure.of(state.profile, "your profile")
        when {
            profile != null -> {
                SettingsRow("Username", note = AccountText.username(profile.username)) {
                    Change(if (profile.username == null) "Choose" else "Change", "Username", onUsername)
                }
                SettingsRow("Display name and photo", note = profile.displayName) {
                    RcButton("Edit Profile", { navigator.push(AppRoute.ProfileEdit) }, variant = RcButtonVariant.Secondary, size = RcButtonSize.Small)
                }
                SettingsChoice(
                    "Who can see your games", listOf(ProfileVisibility.Public to "Everyone", ProfileVisibility.Private to "Only Me"),
                    profile.visibility, onVisibility, note = "Private keeps your name and rating visible", last = true,
                )
            }
            failure != null -> RcLoadFailure(
                failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds,
                loading = state.profile.isLoading, onRetry = onRetry,
            )
            else -> RcSkeletonRegion(Modifier.padding(vertical = RcSpacing.s12)) {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    repeat(3) { RcSkeleton(Modifier.fillMaxWidth().height(44.dp)) }
                }
            }
        }
    }

@Composable
internal fun ColumnScope.Privacy() = SettingsGroup("Privacy") {
    val services = LocalAppServices.current
    val navigator = LocalNavigator.current
    val device by services.prefs.device.collectAsStateWithLifecycle()
    val preferences by services.prefs.preferences.collectAsStateWithLifecycle()
    SettingsSwitch(
        "Usage statistics", device.analyticsAllowed, { services.consent.choose(it, ConsentMethod.Save) }, Modifier.testTag("usage-statistics"),
        note = "PostHog: which screens are used, so we fix the right things. Without your games or messages.",
    )
    SettingsSwitch(
        "AI coach", preferences.ai.allowed,
        { on ->
            services.prefs.update {
                it.copy(ai = AiPreferences(if (on) AiPermission.Allowed else AiPermission.Declined, AiPreferences.CURRENT_VERSION))
            }
        },
        Modifier.testTag("ai-coach"),
        note = "The coach may send your questions and game facts to OpenRouter, which passes them to an AI model.",
    )
    SettingsLinkRow("Privacy Policy", last = true) { navigator.push(AppRoute.Legal(LegalDocument.Privacy)) }
}

@Composable
internal fun ColumnScope.YourData(state: AccountState, now: Long, onRequest: () -> Unit, onSave: () -> Unit, onDelete: () -> Unit) =
    SettingsGroup("Your data") {
        SettingsRow("Download your data", note = state.exportNote(now), last = state.exportProblem != null) {
            if (state.export?.status == ExportStatus.Ready) {
                RcButton(
                    "Download", onSave, Modifier.testTag("export-download"), RcButtonVariant.Secondary, RcButtonSize.Small, RcIcon.Download,
                    loading = state.isSaving, loadingLabel = "Downloading…",
                )
            } else {
                RcButton(
                    "Request Export", onRequest, Modifier.testTag("export-request"), RcButtonVariant.Secondary, RcButtonSize.Small,
                    enabled = state.canRequestExport(now) || state.isPreparing, loading = state.isRequesting || state.isPreparing,
                    loadingLabel = "Preparing…",
                )
            }
        }
        if (state.exportProblem != null) {
            RcText(
                state.exportProblem, RcTextRole.Ui,
                Modifier.padding(bottom = RcSpacing.s12).semantics { liveRegion = LiveRegionMode.Polite }, color = RcTheme.colors.bad,
            )
        }
        SettingsRow("Delete account", note = "Removes your games, Mistake Bank and linked accounts", danger = true, last = true) {
            RcButton(
                "Delete Account", onDelete, Modifier.testTag("delete-account"), RcButtonVariant.DangerOutline, RcButtonSize.Small, RcIcon.Remove,
            )
        }
    }
