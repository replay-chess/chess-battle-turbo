package tech.playchess.replaychess.feature.settings.legal

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.model.LegalBlock
import tech.playchess.replaychess.core.data.model.LegalPage
import tech.playchess.replaychess.core.data.model.LegalRun
import tech.playchess.replaychess.core.data.model.LegalSection
import tech.playchess.replaychess.core.data.model.LegalText
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LoadState
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.designsystem.component.RcDisclosure
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.list.title
import tech.playchess.replaychess.feature.settings.support.SupportMailLink
import tech.playchess.replaychess.feature.settings.ui.PageTitle
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.Words

/** One text. A copy stays on the phone, so it can be read again without a connection. */
@HiltViewModel(assistedFactory = LegalViewModel.Factory::class)
internal class LegalViewModel @AssistedInject constructor(api: ApiClient, @Assisted document: LegalDocument) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(document: LegalDocument): LegalViewModel
    }

    val text = ScreenLoad(api, viewModelScope) { SupportApi.legal(LegalPage.entries.first { it.key == document.key }) }
}

/** Privacy, terms, cookies and licences as text of the app, never a web page in a frame (ruling R28). */
@Composable
internal fun LegalScreen(
    document: LegalDocument,
    model: LegalViewModel = hiltViewModel<LegalViewModel, LegalViewModel.Factory> { it.create(document) },
) {
    val state by model.text.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    FollowLoad(model.text)
    LegalContent(document, state) { scope.launch { model.text.load() } }
}

@Composable
internal fun LegalContent(document: LegalDocument, state: LoadState<LegalText>, onRetry: () -> Unit) {
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    val still = RcTheme.reduceMotion
    val places = remember { mutableStateMapOf<Int, LayoutCoordinates>() }
    var page by remember { mutableStateOf<LayoutCoordinates?>(null) }
    SettingsPage(document.title, Modifier.testTag("legal").onGloballyPositioned { page = it }, gap = RcSpacing.s20, scroll = scroll) {
        val text = state.value
        PageTitle(text?.title ?: document.title)
        // What the app itself is made of does not wait for the network.
        if (document == LegalDocument.Licenses) LicenceList()
        val failure = LoadFailure.of(state, "this page")
        when {
            text != null -> {
                Dates(text)
                if (text.sections.size > CONTENTS_FROM) {
                    Contents(text.sections) { index ->
                        val top = places[index]?.takeIf { it.isAttached }?.positionInRoot()?.y ?: return@Contents
                        val move = scroll.value + top - (page?.positionInRoot()?.y ?: 0f)
                        scope.launch { scroll.animateScrollTo(move.toInt(), RcMotion.disclosure.spec(still)) }
                    }
                }
                text.sections.forEachIndexed { index, section ->
                    SectionText(index + 1, section, Modifier.onGloballyPositioned { places[index] = it })
                }
                if (text.sections.any { section -> LegalBlock.Unknown in section.blocks }) {
                    RcNote("A part of this page needs a newer version of the app. Update ReplayChess to read all of it.")
                }
                RcDivider()
                Column {
                    RcText("Questions about this page?", RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
                    SupportMailLink(subject = text.title)
                }
            }
            failure != null -> RcLoadFailure(
                failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, loading = state.isLoading,
                onRetry = onRetry,
            )
            else -> RcSkeletonRegion {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    repeat(9) { RcSkeleton(Modifier.fillMaxWidth(if (it % 3 == 2) 0.6f else 1f).height(RcSpacing.s16)) }
                }
            }
        }
    }
}

private const val CONTENTS_FROM = 3

@Composable
private fun Dates(text: LegalText) {
    val dates = listOfNotNull(
        text.updated?.let(Words::date)?.ifEmpty { null }?.let { "Last updated $it" },
        text.effective?.let(Words::date)?.ifEmpty { null }?.let { "effective $it" },
    )
    if (dates.isNotEmpty()) {
        val line = dates.joinToString(" · ").replaceFirstChar(Char::uppercase)
        RcText(line, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
    }
}

@Composable
private fun Contents(sections: List<LegalSection>, onJump: (Int) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    RcDisclosure("Contents", open, { open = it }, Modifier.testTag("contents")) {
        sections.forEachIndexed { index, section ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button, onClickLabel = "Go to this part") { onJump(index) }
                    .heightIn(min = RcSize.touchTarget)
                    .padding(vertical = RcSpacing.s8),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcText("${index + 1}.", RcTextRole.Axis, color = RcTheme.colors.textSoft)
                RcText(section.title, RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
            }
        }
    }
}

@Composable
private fun SectionText(number: Int, section: LegalSection, modifier: Modifier) = SelectionContainer(modifier) {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        PartTitle("$number. ${section.title}")
        section.blocks.forEach { block ->
            when (block) {
                is LegalBlock.Paragraph -> RcText(linked(block.runs), RcTextRole.Body, color = RcTheme.colors.text)
                is LegalBlock.Bullets -> Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                    block.items.forEach { item ->
                        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                            RcText("•", RcTextRole.Body, color = RcTheme.colors.textSoft)
                            RcText(linked(item), RcTextRole.Body, Modifier.weight(1f), color = RcTheme.colors.text)
                        }
                    }
                }
                is LegalBlock.Table -> TableText(block)
                LegalBlock.Unknown -> Unit
            }
        }
    }
}

/** A table of the web, one card for a row: columns do not fit on a phone. */
@Composable
private fun TableText(table: LegalBlock.Table) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    if (table.caption.isNotEmpty()) RcText(table.caption, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
    table.rows.forEach { cells ->
        Column(
            Modifier.fillMaxWidth().border(RcStroke.hairline, RcTheme.colors.border).padding(RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            cells.forEachIndexed { index, cell ->
                val head = table.head.getOrNull(index).orEmpty()
                if (cell.isNotEmpty()) {
                    Column {
                        // The first column names the row.
                        if (index > 0 && head.isNotEmpty()) RcText(head, RcTextRole.Ui, color = RcTheme.colors.textSoft)
                        RcText(linked(cell), if (index == 0) RcTextRole.Button else RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
                    }
                }
            }
        }
    }
}

/** Runs as one text. A path opens the screen of the app, anything else the browser or the mail app. */
@Composable
private fun linked(runs: List<LegalRun>): AnnotatedString {
    val navigator = LocalNavigator.current
    val styles = TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))
    return remember(runs, navigator) {
        buildAnnotatedString {
            runs.forEach { run ->
                val href = run.href
                if (href == null) {
                    append(run.text)
                } else {
                    val link = LinkAnnotation.Clickable(href, styles) {
                        if (!href.startsWith("/") || !navigator.open(href)) navigator.openSystemURL(href)
                    }
                    withLink(link) { append(run.text) }
                }
            }
        }
    }
}
