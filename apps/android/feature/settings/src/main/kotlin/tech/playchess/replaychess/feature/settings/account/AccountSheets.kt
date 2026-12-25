package tech.playchess.replaychess.feature.settings.account

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.drop
import tech.playchess.replaychess.core.data.model.DeletionPreview
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.playSubscriptionPage
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCodeField
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcPasswordField
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.support.SupportMailLink
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.Words

@Composable
private fun Text(text: String) = RcText(text, RcTextRole.Body, color = RcTheme.colors.textSoft)

@Composable
private fun MainButton(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean,
    busy: Boolean,
    busyLabel: String,
    tag: String,
    variant: RcButtonVariant = RcButtonVariant.Primary,
) = RcButton(
    label, onClick, Modifier.fillMaxWidth().testTag(tag), variant, RcButtonSize.Large, enabled = enabled, loading = busy, loadingLabel = busyLabel,
)

@Composable
internal fun ColumnScope.EmailSheet(form: EmailForm) {
    PartTitle("Change Your Email", role = RcTextRole.SectionSerif)
    val sentTo = form.sentTo
    if (sentTo == null) {
        LaunchedEffect(form) { snapshotFlow { form.address.text.toString() }.drop(1).collect { form.typed() } }
        Text("Your address now: ${form.current?.let(Words::masked) ?: "none"}")
        RcField("New email address", error = form.problem) {
            RcTextField(
                form.address, "New email address", Modifier.testTag("new-email"), placeholder = "name@example.com", kind = RcInputKind.Email,
                imeAction = ImeAction.Send, error = form.problem, onSubmit = form::send,
            )
        }
        MainButton("Send Code", form::send, form.address.text.isNotBlank(), form.isBusy, "Sending…", "send-code")
    } else {
        Text("We sent a 6-digit code to $sentTo. Your old address keeps working until you confirm.")
        RcField("Verification code", error = form.problem) {
            RcCodeField(form.code, "Verification code", Modifier.testTag("email-code"), error = form.problem, onComplete = { form.confirm() })
        }
        MainButton("Confirm", form::confirm, form.code.text.length == 6, form.isBusy, "Checking…", "confirm-code")
        RcButton(
            if (form.resendIn > 0) "Resend in ${Words.clock(form.resendIn.toLong())}" else "Resend", form::resend,
            variant = RcButtonVariant.Text, enabled = form.resendIn == 0 && !form.isBusy,
        )
    }
}

@Composable
internal fun ColumnScope.PasswordSheet(form: PasswordForm) {
    PartTitle(if (form.hasPassword) "Change Password" else "Set a Password", role = RcTextRole.SectionSerif)
    if (form.hasPassword) {
        val error = form.error(PasswordForm.Field.Current)
        RcField("Current password", error = error) {
            RcPasswordField(form.current, "Current password", Modifier.testTag("current-password"), imeAction = ImeAction.Next, error = error)
        }
    }
    val error = form.error(PasswordForm.Field.New)
    RcField("New password", hint = "At least 8 characters. Your other devices are signed out.", error = error) {
        RcPasswordField(form.new, "New password", Modifier.testTag("new-password"), newPassword = true, imeAction = ImeAction.Next, error = error)
    }
    RcField("Repeat the new password") {
        RcPasswordField(form.repeated, "Repeat the new password", Modifier.testTag("repeat-password"), newPassword = true, onSubmit = form::save)
    }
    form.error(PasswordForm.Field.Form)?.let { RcBanner(it, tone = RcBannerTone.Bad) }
    MainButton("Save Password", form::save, form.canSave, form.isBusy, "Saving…", "save-password")
}

@Composable
internal fun ColumnScope.UsernameSheet(form: UsernameForm) {
    val hint = form.hint
    val error = form.problem ?: hint.words.takeIf { hint.isError }
    PartTitle(if (form.isFirst) "Choose Your Username" else "Change Your Username", role = RcTextRole.SectionSerif)
    Text(
        "Your profile link is ${AccountText.HOST}/@${form.name.ifEmpty { "you" }}. You can change it once every 30 days; the old link keeps " +
            "working for 90 days.",
    )
    RcField("New username", error = error) {
        RcTextField(
            form.typed, "New username", Modifier.testTag("username-field"), placeholder = "username", kind = RcInputKind.Username, error = error,
            onSubmit = form::save,
        )
    }
    if (error == null) {
        Row(
            Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically,
        ) {
            if (hint == UsernameHint.Checking) RcSpinner(size = 14.dp)
            RcText(hint.words, RcTextRole.Ui, color = if (hint == UsernameHint.Free) RcTheme.colors.good else RcTheme.colors.textSoft)
        }
    }
    (hint as? UsernameHint.Taken)?.other?.let { other -> RcButton("Use $other", { form.use(other) }, variant = RcButtonVariant.Secondary) }
    MainButton("Save", form::save, hint == UsernameHint.Free, form.isBusy, "Saving…", "save-username")
}

@Composable
internal fun ColumnScope.DeleteSheet(model: DeleteAccount, onKeep: () -> Unit, onExport: () -> Unit, onUsername: () -> Unit) {
    when (val state = model.state) {
        DeleteAccount.State.Loading -> {
            PartTitle("Delete Your Account?", role = RcTextRole.SectionSerif)
            RcSkeletonRegion {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    repeat(4) { RcSkeleton(Modifier.fillMaxWidth().height(20.dp)) }
                }
            }
        }
        DeleteAccount.State.Unavailable -> {
            PartTitle("Delete Your Account?", role = RcTextRole.SectionSerif)
            RcEmptyCard(
                "Couldn’t load what your account holds", "Nothing was deleted. Try again.", icon = RcIcon.StatusWarn,
                action = RcAction("Try Again", RcIcon.Retry, onClick = model::load),
            )
            SupportMailLink(subject = "Delete my account")
        }
        is DeleteAccount.State.Deleted -> {
            PartTitle("Account Deleted", role = RcTextRole.SectionSerif)
            val sent = if (state.email.isEmpty()) "We have emailed you a confirmation." else "We have emailed a confirmation to ${state.email}."
            RcText(
                "Your account is deleted. $sent Backups clear within 30 days.", RcTextRole.Body,
                Modifier.semantics { liveRegion = LiveRegionMode.Assertive }, color = RcTheme.colors.text,
            )
        }
        is DeleteAccount.State.Ready -> DeleteForm(model, state.preview, onKeep, onExport, onUsername)
    }
}

@Composable
private fun ColumnScope.DeleteForm(
    model: DeleteAccount,
    preview: DeletionPreview,
    onKeep: () -> Unit,
    onExport: () -> Unit,
    onUsername: () -> Unit,
) {
    val colors = RcTheme.colors
    PartTitle("Delete Your Account?", role = RcTextRole.SectionSerif)
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcText(
            "This deletes ${if (model.needsUsername) "your account" else preview.username} and everything in it:", RcTextRole.Body, color = colors.text,
        )
        DeleteAccount.losses(preview).forEach { line ->
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                RcText("•", RcTextRole.ButtonSecondary, Modifier.clearAndSetSemantics {}, color = colors.text)
                RcText(line, RcTextRole.ButtonSecondary, color = colors.text)
            }
        }
    }
    DeleteAccount.membership(preview.membership)?.let { MembershipNote(it, onKeep) }
    when {
        preview.blockers.isNotEmpty() -> preview.blockers.forEach { RcNote(DeleteAccount.blocker(it), tone = RcBannerTone.Bad) }
        model.needsUsername -> RcNote(
            "You type your username to confirm that you mean this account. Pick one, then come back here.",
            title = "Your account has no username yet.",
            action = { RcButton("Choose a Username", onUsername, variant = RcButtonVariant.Text) },
        )
        else -> {
            RcButton("Download Your Data First", onExport, variant = RcButtonVariant.Text, enabled = !model.isBusy)
            RcField(
                "Type ${preview.username} to confirm",
                hint = when {
                    model.typed.text.isEmpty() -> "Case-sensitive, exactly as shown."
                    model.matches -> "Matches. The button is now active."
                    else -> "Doesn’t match yet. It is case-sensitive."
                },
            ) {
                RcTextField(
                    model.typed, "Type ${preview.username} to confirm", Modifier.testTag("delete-confirm"), kind = RcInputKind.Username,
                    enabled = !model.isBusy,
                )
            }
        }
    }
    model.problem?.let {
        RcNote(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, tone = RcBannerTone.Bad)
        SupportMailLink(subject = "Delete my account")
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
        if (preview.blockers.isEmpty() && !model.needsUsername) {
            MainButton(
                if (model.problem == null) "Delete Account" else "Try Again", model::delete, model.matches, model.isBusy, "Deleting…", "delete-final",
                RcButtonVariant.Danger,
            )
        }
        RcButton("Keep My Account", onKeep, Modifier.fillMaxWidth(), RcButtonVariant.Secondary, RcButtonSize.Large, enabled = !model.isBusy)
    }
}

/** Compliance S7: with a membership of a store the billing goes on, so the way to end it stands right here. */
@Composable
private fun MembershipNote(note: DeleteAccount.MembershipNote, onKeep: () -> Unit) {
    val navigator = LocalNavigator.current
    val context = LocalContext.current
    RcNote(
        note.text, tone = RcBannerTone.Warn, title = note.title,
        action = when (note.store) {
            // Only an Apple device can open it.
            MembershipManager.AppStore -> null
            MembershipManager.GooglePlay -> {
                { RcButton("Manage Subscription", { navigator.openSystemURL(playSubscriptionPage(context.packageName)) }, variant = RcButtonVariant.Text) }
            }
            else -> {
                {
                    RcButton(
                        "Membership",
                        {
                            onKeep()
                            navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership))
                        },
                        variant = RcButtonVariant.Text,
                    )
                }
            }
        },
    )
}
