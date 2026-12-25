package tech.playchess.replaychess.feature.profile.edit

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcRadioCard
import tech.playchess.replaychess.core.designsystem.component.RcRadioGroup
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ui.PlayerAvatar
import tech.playchess.replaychess.feature.profile.ui.isLargeText
import tech.playchess.replaychess.feature.profile.ui.onPage

private val FormWidth: Dp = 600.dp
private val PhotoSize: Dp = 84.dp

@Composable
internal fun EditProfileScreen() {
    val model = hiltViewModel<EditProfileViewModel>()
    val state by model.state.collectAsStateWithLifecycle()
    val session by LocalAppServices.current.session.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    val navigator = LocalNavigator.current
    // The picker is the system's: it needs no permission and gives only the chosen photo (compliance D11).
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { uri -> if (uri != null) model.pick(uri) }
    LifecycleEventEffect(Lifecycle.Event.ON_START) { model.onShown() }

    val photo = state.photo
    if (photo != null) {
        RcTopBarContent(title = "Your Photo", backLabel = "Edit Profile", onBack = model::dropPhoto)
        BackHandler(onBack = model::dropPhoto)
        PhotoCropper(photo, onUse = model::usePhoto, onCancel = model::dropPhoto)
        return
    }
    val draft = state.draft(model.name.text, model.bio.text)
    val leave: (() -> Unit)? = if (state.isDirty(draft)) {
        {
            overlays.dialog(
                RcDialog(
                    title = "Leave Without Saving?",
                    text = "Your changes will be lost.",
                    confirmLabel = "Leave",
                    onConfirm = navigator::pop,
                    dismissLabel = "Keep Editing",
                    destructive = true,
                ),
            )
        }
    } else {
        null
    }
    RcTopBarContent(title = "Edit Profile", onBack = leave)
    BackHandler(enabled = leave != null) { leave?.invoke() }
    EditProfileContent(
        state, model.name, model.bio, session.me?.user?.ref.orEmpty(),
        EditActions(
            retry = model::load,
            choosePhoto = { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) },
            useInitials = model::useInitials,
            chooseCountry = {
                overlays.sheet("Country") {
                    CountryList(state.country) {
                        model.choose(country = it)
                        overlays.closeSheet()
                    }
                }
            },
            chooseVisibility = model::choose,
            save = { model.save { overlays.toast(RcToast("Profile saved", RcToastKind.Success)) } },
        ),
    )
}

internal class EditActions(
    val retry: () -> Unit = {},
    val choosePhoto: () -> Unit = {},
    val useInitials: () -> Unit = {},
    val chooseCountry: () -> Unit = {},
    val chooseVisibility: (ProfileVisibility) -> Unit = {},
    val save: () -> Unit = {},
)

@Composable
internal fun EditProfileContent(state: EditState, name: TextFieldState, bio: TextFieldState, seed: String, actions: EditActions) {
    val draft = state.draft(name.text, bio.text)
    Column(Modifier.fillMaxSize().background(RcTheme.colors.bg).imePadding()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Column(Modifier.onPage(FormWidth).padding(vertical = RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s24)) {
                when {
                    state.saved != null -> Form(state, draft, name, bio, seed, actions)
                    state.failure != null -> RcLoadFailure(
                        state.failure.title, state.failure.message,
                        isOffline = state.failure.isOffline, waitSeconds = state.failure.waitSeconds, onRetry = actions.retry,
                    )
                    else -> Loading()
                }
            }
        }
        if (state.saved != null) {
            RcBottomActions(insets = false, maxWidth = FormWidth) {
                RcText(
                    state.status(draft),
                    RcTextRole.Ui,
                    Modifier.testTag("edit-status").semantics { liveRegion = LiveRegionMode.Polite },
                    color = if (state.unsaved == draft) RcTheme.colors.bad else RcTheme.colors.textSoft,
                )
                RcButton(
                    "Save Changes", actions.save, Modifier.fillMaxWidth().testTag("edit-save"), size = RcButtonSize.Large,
                    enabled = state.canSave(draft) || state.saving, loading = state.saving, loadingLabel = "Saving…",
                )
            }
        }
    }
}

@Composable
private fun Loading() = RcSkeletonRegion(label = "Loading your profile") {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        RcSkeleton(Modifier.size(PhotoSize), circle = true)
        repeat(4) { RcSkeleton(Modifier.fillMaxWidth().height(72.dp)) }
    }
}

@Composable
private fun Form(state: EditState, draft: ProfileDraft, name: TextFieldState, bio: TextFieldState, seed: String, actions: EditActions) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    val username = state.saved?.username
    fun openAccount() = navigator.push(AppRoute.SettingsDetail(SettingsSection.Account))
    if (username == null) {
        RcBanner(
            "Pick your profile link first. Friends find you by it.",
            actionLabel = "Choose a Username", onAction = ::openAccount,
        )
    }
    PhotoRow(state, draft, seed, actions)
    RcField(
        "Display name",
        hint = "Shown on your profile and next to your clock. ${ProfileRules.name(draft.name).length} / ${ProfileRules.NAME_MAX}",
        error = state.nameProblem(draft),
    ) {
        RcTextField(name, "Display name", Modifier.testTag("edit-name"), error = state.nameProblem(draft), enabled = !state.saving)
    }
    if (username != null) {
        Column {
            RcText("Username", RcTextRole.UiStrong, color = colors.text)
            RcText("@$username", RcTextRole.Input, Modifier.padding(top = RcSpacing.s4), color = colors.text)
            RcButton(
                "Change in Account Settings", ::openAccount,
                variant = RcButtonVariant.Text, trailingIcon = RcIcon.RowChevron,
            )
        }
    }
    RcField("Bio", hint = "A line about how you play. No links.", error = state.bioProblem(draft)) {
        RcTextArea(
            bio, "Bio", Modifier.testTag("edit-bio"), "I like quiet positions and loud endgames.",
            limit = ProfileRules.BIO_MAX, error = state.bioProblem(draft), enabled = !state.saving,
        )
    }
    RcField("Country") { CountryBox(draft.country, enabled = !state.saving, actions.chooseCountry) }
    RcField("Who can see your games") {
        RcRadioGroup("Who can see your games") {
            RcRadioCard(
                "Everyone", draft.visibility == ProfileVisibility.Public, { actions.chooseVisibility(ProfileVisibility.Public) },
                note = "Your games, stats and milestones are on your page.", enabled = !state.saving,
            )
            RcRadioCard(
                "Only Me", draft.visibility == ProfileVisibility.Private, { actions.chooseVisibility(ProfileVisibility.Private) },
                note = "Others see your name and rating.", enabled = !state.saving,
            )
        }
    }
    Preview(state, draft, seed)
}

@Composable
private fun PhotoRow(state: EditState, draft: ProfileDraft, seed: String, actions: EditActions) =
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        val buttons: @Composable () -> Unit = {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcButton(
                    "Choose Photo", actions.choosePhoto, variant = RcButtonVariant.Secondary,
                    enabled = !state.saving, loading = state.uploading, loadingLabel = "Uploading…",
                )
                if (state.hasPicture()) RcButton("Use Initials", actions.useInitials, variant = RcButtonVariant.Text, enabled = !state.uploading && !state.saving)
            }
        }
        if (isLargeText) {
            Avatar(state, draft, seed, PhotoSize)
            buttons()
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalAlignment = Alignment.CenterVertically) {
                Avatar(state, draft, seed, PhotoSize)
                buttons()
            }
        }
        state.uploadProblem?.let { RcBanner(it, tone = RcBannerTone.Bad) }
    }

@Composable
private fun Avatar(state: EditState, draft: ProfileDraft, seed: String, size: Dp) {
    val name = ProfileRules.name(draft.name)
    val silent = Modifier.clearAndSetSemantics {}
    when (val picture = draft.picture) {
        Picture.Keep -> PlayerAvatar(name, seed, state.saved?.avatarUrl, size, silent)
        Picture.Initials -> RcAvatarView(name, silent, size, seed)
        is Picture.Uploaded -> Image(remember(picture) { picture.bitmap.asImageBitmap() }, null, Modifier.size(size).clip(CircleShape))
    }
}

@Composable
private fun CountryBox(code: String?, enabled: Boolean, onClick: () -> Unit) {
    val name = code?.let(Countries::name) ?: "Not shown"
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.input)
            .background(RcTheme.colors.surface)
            .border(RcStroke.hairline, RcTheme.colors.borderInput)
            .clickable(enabled, role = Role.DropdownList, onClick = onClick)
            .clearAndSetSemantics { contentDescription = "Country, $name" }
            .testTag("edit-country")
            .padding(horizontal = RcSpacing.inputPadding, vertical = RcSpacing.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RcText(name, RcTextRole.Input, Modifier.weight(1f), color = RcTheme.colors.text)
        RcIconImage(RcIcon.Disclosure, size = RcSize.iconControl, tint = RcTheme.colors.text)
    }
}

/** The person's page, in short, with what is typed so far. */
@Composable
private fun Preview(state: EditState, draft: ProfileDraft, seed: String) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    val colors = RcTheme.colors
    RcOverline("How others see you")
    RcCard(Modifier.semantics(mergeDescendants = true) {}, gap = RcSpacing.s12) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            Avatar(state, draft, seed, RcSize.avatarL)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(ProfileRules.name(draft.name), RcTextRole.CardSerif, color = colors.text)
                val facts = listOfNotNull(state.saved?.headlineRating, draft.country?.let(Countries::name))
                if (facts.isNotEmpty()) RcText(facts.joinToString(" · "), RcTextRole.Overline, color = colors.textSoft)
            }
        }
        val bio = ProfileRules.bio(draft.bio)
        if (bio.isNotEmpty() && draft.visibility == ProfileVisibility.Public) RcText(bio, RcTextRole.ButtonSecondary, color = colors.text)
    }
}

@Composable
internal fun CountryList(selected: String?, onChoose: (String?) -> Unit) {
    val query = rememberTextFieldState()
    val typed = query.text.toString()
    val found = remember(typed) { Countries.search(typed) }
    Column(Modifier.imePadding(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcSearchField(query, "Search countries", Modifier.padding(horizontal = RcSpacing.sheetPadding))
        LazyColumn(
            Modifier.fillMaxWidth().selectableGroup().navigationBarsPadding(),
            contentPadding = PaddingValues(horizontal = RcSpacing.sheetPadding, vertical = RcSpacing.s8),
        ) {
            if (typed.isBlank()) item("none") { CountryRow("Not Shown", selected == null) { onChoose(null) } }
            items(found, { it.code }) { country -> CountryRow(country.name, country.code == selected) { onChoose(country.code) } }
            if (found.isEmpty()) {
                item("empty") {
                    RcText(
                        "No country matches “${typed.trim()}”.", RcTextRole.Body,
                        Modifier.padding(vertical = RcSpacing.s12), color = RcTheme.colors.textSoft,
                    )
                }
            }
        }
    }
}

@Composable
private fun CountryRow(name: String, selected: Boolean, onClick: () -> Unit) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.menuItem)
        .rcEdges(RcTheme.colors.borderSubtle, bottom = true)
        .selectable(selected, role = Role.RadioButton, onClick = onClick)
        .padding(vertical = RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    RcText(name, if (selected) RcTextRole.Button else RcTextRole.ButtonSecondary, Modifier.weight(1f), color = RcTheme.colors.text)
    if (selected) RcIconImage(RcIcon.Selected, size = RcSize.iconControl, tint = RcTheme.colors.text)
}
