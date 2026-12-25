package tech.playchess.replaychess.feature.settings.support

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.model.HelpAnswer
import tech.playchess.replaychess.core.data.model.HelpCenter
import tech.playchess.replaychess.core.data.model.PopularHelp
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.ExpandableRow
import tech.playchess.replaychess.feature.settings.ui.PageTitle
import tech.playchess.replaychess.feature.settings.ui.RowBox
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.edgeToEdge
import java.text.Normalizer
import javax.inject.Inject

@HiltViewModel
internal class HelpViewModel @Inject constructor(api: ApiClient) : ViewModel() {
    val help = ScreenLoad(api, viewModelScope) { SupportApi.help() }
}

/** Search, topics, answers, and the way to a person. [anchor]: a topic or an answer to open. */
@Composable
internal fun HelpScreen(anchor: String?) {
    val model = hiltViewModel<HelpViewModel>()
    val state by model.help.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    FollowLoad(model.help)
    HelpContent(state, anchor) { scope.launch { model.help.load() } }
}

@Composable
internal fun HelpContent(state: LoadState<HelpCenter>, anchor: String?, onRetry: () -> Unit) = SettingsPage(
    "Help", Modifier.testTag("help"), gap = RcSpacing.s16,
) {
    val navigator = LocalNavigator.current
    val signedIn = LocalAppServices.current.session.state.collectAsStateWithLifecycle().value.me != null
    val typed = rememberTextFieldState()
    var topic by rememberSaveable { mutableStateOf<String?>(null) }
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    val help = state.value
    val query = typed.text.trim().toString()
    LaunchedEffect(help == null, anchor) {
        if (help == null || topic != null) return@LaunchedEffect
        val answer = help.answers.firstOrNull { it.id == anchor }
        topic = answer?.topic ?: help.topics.firstOrNull { it.id == anchor }?.id ?: help.topics.firstOrNull()?.id
        open = answer?.id
    }
    val follow: (String) -> Unit = { path ->
        val part = path.substringAfter('#', "")
        val answer = help?.answers?.firstOrNull { it.id == part }
        when {
            // A part of this page.
            path.startsWith("/help") && answer != null -> {
                topic = answer.topic
                open = answer.id
            }
            path.startsWith("/help") && help?.topics?.any { it.id == part } == true -> topic = part
            // The way to a new password for who is signed in.
            signedIn && path == "/reset-password" -> navigator.open("/settings/account")
            else -> navigator.open(path)
        }
    }
    PageTitle("Help")
    if (help != null) {
        RcSearchField(typed, "Search help", Modifier.testTag("help-search"), placeholder = "Search, e.g. “import games”")
        if (query.isEmpty()) {
            Row(
                Modifier.edgeToEdge(RcSpacing.screenMargin).horizontalScroll(rememberScrollState()).selectableGroup(),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            ) {
                Spacer(Modifier)
                help.topics.forEach { item ->
                    RcChip(
                        item.name, item.id == topic,
                        {
                            topic = item.id
                            open = null
                        },
                        Modifier.testTag("topic-${item.id}"),
                    )
                }
                Spacer(Modifier)
            }
        }
        val found = if (query.isEmpty()) help.answers.filter { it.topic == topic } else HelpSearch.find(query, help.answers)
        if (found.isEmpty() && query.isNotEmpty()) {
            RcEmptyCard("No answers for “$query”", "Try other words, or ask us.", icon = RcIcon.Search)
        } else {
            Answers(found, open, { open = if (open == it) null else it }, follow)
        }
        StillStuck()
        if (query.isEmpty() && help.popular.isNotEmpty()) {
            Popular(help.popular) { item ->
                val path = item.signedInHref?.takeIf { signedIn } ?: item.href
                follow(if (path.startsWith("/help") && help.answers.any { it.id == item.id }) "/help#${item.id}" else path)
            }
        }
    } else {
        val failure = LoadFailure.of(state, "help")
        if (failure == null) {
            RcSkeletonRegion {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    repeat(7) { RcSkeleton(Modifier.fillMaxWidth().height(RcSpacing.s48)) }
                }
            }
        } else {
            RcLoadFailure(
                failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, loading = state.isLoading,
                onRetry = onRetry,
            )
            StillStuck()
        }
    }
}

@Composable
private fun Answers(answers: List<HelpAnswer>, open: String?, onToggle: (String) -> Unit, onFollow: (String) -> Unit) = RowBox {
    answers.forEachIndexed { index, answer ->
        ExpandableRow(
            answer.q, open == answer.id, { onToggle(answer.id) }, Modifier.testTag("answer-${answer.id}"), last = index == answers.lastIndex,
        ) {
            SelectionContainer { RcText(answer.a, RcTextRole.Body, color = RcTheme.colors.text) }
            answer.links.forEach { link ->
                RcButton(link.label, { onFollow(link.href) }, variant = RcButtonVariant.Text, trailingIcon = RcIcon.Forward)
            }
        }
    }
}

@Composable
private fun StillStuck() = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    val navigator = LocalNavigator.current
    RcOverline("Still stuck?")
    RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s12) {
        RcText("Write to us. We answer within one working day.", RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
        RcButton(
            "Contact Support", { navigator.push(AppRoute.Contact()) }, Modifier.fillMaxWidth().testTag("contact-support"), RcButtonVariant.Secondary,
            icon = RcIcon.Mail,
        )
        SupportMailLink()
    }
}

@Composable
private fun Popular(items: List<PopularHelp>, onOpen: (PopularHelp) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline("Popular")
    items.forEach { item ->
        RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s4, onClick = { onOpen(item) }) {
            RcOverline(item.label)
            RcText(item.title, RcTextRole.Button, color = RcTheme.colors.text)
            RcText(item.body, RcTextRole.Ui, color = RcTheme.colors.textSoft)
        }
    }
}

internal object HelpSearch {
    private val marks = Regex("\\p{Mn}+")

    /** Answers with every word, those with the words in the question first. */
    fun find(query: String, answers: List<HelpAnswer>): List<HelpAnswer> {
        val words = plain(query).split(Regex("\\s+")).filter(String::isNotEmpty)
        if (words.isEmpty()) return answers
        fun holds(text: String) = plain(text).let { inside -> words.all { it in inside } }
        val (inQuestion, others) = answers.partition { holds(it.q) }
        return inQuestion + others.filter { holds("${it.q} ${it.a}") }
    }

    private fun plain(text: String) = Normalizer.normalize(text, Normalizer.Form.NFD).replace(marks, "").lowercase()
}
