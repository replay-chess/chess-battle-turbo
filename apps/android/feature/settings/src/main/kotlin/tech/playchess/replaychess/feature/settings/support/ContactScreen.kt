package tech.playchess.replaychess.feature.settings.support

import android.os.Build
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.ContactContext
import tech.playchess.replaychess.core.data.model.ContactMessage
import tech.playchess.replaychess.core.data.model.ContactReceipt
import tech.playchess.replaychess.core.data.model.ContactTopic
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.account.AccountText
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.ui.PageTitle
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.isLargeText

@Immutable
internal data class ContactState(
    val topic: ContactTopic = ContactTopic.Other,
    /** Only for a bug. */
    val addsDevice: Boolean = true,
    val isSending: Boolean = false,
    /** The person tried to send: say what is missing. */
    val showsMissing: Boolean = false,
    val problem: String? = null,
    val sent: ContactReceipt? = null,
    /** Where the answer will go. */
    val sentTo: String = "",
)

/** A message with the person's name and address filled in. */
@HiltViewModel(assistedFactory = ContactViewModel.Factory::class)
internal class ContactViewModel @AssistedInject constructor(
    private val api: ApiClient,
    session: SessionStore,
    config: AppConfig,
    @AppScope private val app: CoroutineScope,
    @Assisted private val route: AppRoute.Contact,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Contact): ContactViewModel
    }

    val name = TextFieldState()
    val email = TextFieldState()
    val message = TextFieldState()
    private val mutable = MutableStateFlow(
        ContactState(topic = ContactTopic.entries.firstOrNull { it.key == route.topic?.key } ?: ContactTopic.Other),
    )
    val state: StateFlow<ContactState> = mutable.asStateFlow()

    /** "ReplayChess 1.0 (12), Android 16, Google Pixel 9" */
    val device = "ReplayChess ${config.versionName} (${config.versionCode}), Android ${Build.VERSION.RELEASE}, ${Build.MANUFACTURER} ${Build.MODEL}"

    /** One key for one message: a second tap after a lost answer does not send it twice. */
    private var lastSent: ContactMessage? = null
    private var key = newIdempotencyKey()

    init {
        viewModelScope.launch {
            val user = session.state.mapNotNull { it.me?.user }.first()
            if (name.text.isEmpty()) name.setTextAndPlaceCursorAtEnd(user.name)
            if (email.text.isEmpty()) email.setTextAndPlaceCursorAtEnd(user.email)
        }
    }

    val hasName: Boolean get() = name.text.isNotBlank()
    val hasEmail: Boolean get() = AccountText.looksLikeEmail(email.text.trim().toString())
    val hasMessage: Boolean get() = message.text.trim().length >= SHORTEST

    fun setTopic(topic: ContactTopic) = mutable.update { it.copy(topic = topic) }

    fun setAddsDevice(on: Boolean) = mutable.update { it.copy(addsDevice = on) }

    fun another() {
        message.clearText()
        mutable.update { it.copy(sent = null, showsMissing = false) }
    }

    fun send() {
        if (mutable.value.isSending) return
        if (!hasName || !hasEmail || !hasMessage) return mutable.update { it.copy(showsMissing = true) }
        val message = content()
        if (message != lastSent) key = newIdempotencyKey()
        lastSent = message
        mutable.update { it.copy(isSending = true, problem = null) }
        app.lasting().launch {
            try {
                val receipt = api.send(SupportApi.contact(message, key)).data
                mutable.update { it.copy(isSending = false, sent = receipt, sentTo = message.email) }
            } catch (e: ApiException) {
                val problem = when (e.error.code) {
                    ApiErrorCode.RATE_LIMITED ->
                        "You’ve sent a few messages already. We’ll get back to you; if it’s urgent email $SUPPORT_EMAIL."
                    ApiErrorCode.VALIDATION_FAILED -> e.error.fields.values.firstOrNull() ?: "Check the form and try again."
                    else -> "Your message didn’t send. Check your connection and try again; nothing was lost."
                }
                mutable.update { it.copy(isSending = false, problem = problem) }
            }
        }
    }

    private fun content(): ContactMessage {
        val facts = if (state.value.topic == ContactTopic.Bug && state.value.addsDevice) "\n\n$device" else ""
        return ContactMessage(
            name.text.trim().take(LONGEST_NAME).toString(), email.text.trim().toString(), state.value.topic,
            message.text.trim().take(LONGEST - facts.length).toString() + facts, ContactContext("/app/contact", route.reference),
        )
    }

    companion object {
        const val LONGEST = 5_000
        private const val LONGEST_NAME = 120
        private const val SHORTEST = 10
    }
}

@Composable
internal fun ContactScreen(
    route: AppRoute.Contact,
    model: ContactViewModel = hiltViewModel<ContactViewModel, ContactViewModel.Factory> { it.create(route) },
) {
    val signedIn = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value.me != null
    val navigator = LocalNavigator.current
    SettingsPage("Contact", Modifier.testTag("contact"), gap = RcSpacing.s16) {
        PageTitle("Contact")
        RcText("Questions about your games, billing or the coach. We reply within one working day.", RcTextRole.Body, color = RcTheme.colors.textSoft)
        Column {
            Fact("Email") { SupportMailLink() }
            if (signedIn) Fact("Billing") { PageLink("Membership") { navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership)) } }
            Fact("Answers") { PageLink("Help") { navigator.push(AppRoute.Help()) } }
        }
        if (signedIn) {
            val state by model.state.collectAsStateWithLifecycle()
            if (state.sent == null) RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s16) { Form(model, state) } else Thanks(state, model::another)
        } else {
            RcText(
                "Write to us from any mail app. Signed-in players can also send a message from this page.", RcTextRole.ButtonSecondary,
                color = RcTheme.colors.textSoft,
            )
            RcButton(
                "Write an Email", { navigator.openSystemURL("mailto:$SUPPORT_EMAIL") }, Modifier.fillMaxWidth(), size = RcButtonSize.Large,
                icon = RcIcon.Mail,
            )
        }
    }
}

@Composable
private fun Fact(name: String, value: @Composable () -> Unit) {
    if (isLargeText) {
        Column {
            RcOverline(name)
            value()
        }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcOverline(name, Modifier.widthIn(min = 72.dp))
            value()
        }
    }
}

@Composable
private fun PageLink(title: String, onClick: () -> Unit) = Box(
    Modifier.clickable(role = Role.Button, onClick = onClick).heightIn(min = RcSize.touchTarget).widthIn(min = RcSize.touchTarget),
    contentAlignment = Alignment.CenterStart,
) {
    RcText(AnnotatedString(title, SpanStyle(textDecoration = TextDecoration.Underline)), RcTextRole.Body, color = RcTheme.colors.text)
}

@Composable
private fun Form(model: ContactViewModel, state: ContactState) {
    val missing = state.showsMissing
    val name = "Enter your name.".takeIf { missing && !model.hasName }
    val email = "Enter an email address like name@example.com.".takeIf { missing && !model.hasEmail }
    val message = "Write at least 10 characters.".takeIf { missing && !model.hasMessage }
    PartTitle("Send a Message")
    RcField("Name", error = name) { RcTextField(model.name, "Name", imeAction = ImeAction.Next, error = name) }
    RcField("Email", error = email) { RcTextField(model.email, "Email", kind = RcInputKind.Email, imeAction = ImeAction.Next, error = email) }
    RcField("Topic") { RcSelect(ContactTopic.entries.map { RcOption(it, it.title) }, state.topic, model::setTopic, "Topic") }
    RcField("Message", error = message) {
        RcTextArea(
            model.message, "Message", Modifier.testTag("contact-message"), "What happened, and where?", limit = ContactViewModel.LONGEST,
            minLines = 5, error = message,
        )
    }
    if (state.topic == ContactTopic.Bug) RcCheckbox("Include app and phone", state.addsDevice, model::setAddsDevice, note = model.device)
    state.problem?.let { RcNote(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, RcBannerTone.Bad) }
    RcButton(
        "Send Message", model::send, Modifier.fillMaxWidth().testTag("contact-send"), size = RcButtonSize.Large, loading = state.isSending,
        loadingLabel = "Sending…",
    )
}

@Composable
private fun Thanks(state: ContactState, onAnother: () -> Unit) {
    RcNote(
        "We reply within one working day to ${state.sentTo}. Your reference is ${state.sent?.reference.orEmpty()}.",
        Modifier.semantics { liveRegion = LiveRegionMode.Polite }, RcBannerTone.Good, title = "Message sent.",
    )
    RcButton("Send Another", onAnother, variant = RcButtonVariant.Secondary)
}

internal val ContactTopic.title: String
    get() = when (this) {
        ContactTopic.Billing -> "Billing and membership"
        ContactTopic.Importing -> "Importing games"
        ContactTopic.Coach -> "The coach"
        ContactTopic.Bug -> "A bug"
        ContactTopic.Other -> "Something else"
    }
