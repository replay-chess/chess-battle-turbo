package tech.playchess.replaychess.feature.settings.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RC_CHROME_MAX_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

// The parts that every page of the settings is made of (`11` section 5.1).

/** A page of text and switches does not become wider than this on a tablet. */
internal val SettingsWidth: Dp = 600.dp

/** From this width on the list and the open page stand side by side. */
internal val SplitWidth: Dp = 840.dp
internal val ListWidth: Dp = 340.dp

/** The page stands beside the list: the bar above belongs to both. */
internal val LocalSettingsSplit = staticCompositionLocalOf { false }

/** From here on things that stand side by side go below each other. */
internal val isLargeText: Boolean
    @Composable @ReadOnlyComposable
    get() = LocalDensity.current.fontScale > RC_CHROME_MAX_FONT_SCALE

/** One page: it scrolls, keeps a readable width and makes room for the keyboard. */
@Composable
internal fun SettingsPage(
    title: String,
    modifier: Modifier = Modifier,
    gap: Dp = RcSpacing.s24,
    scroll: ScrollState = rememberScrollState(),
    actions: (@Composable RowScope.() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    PageBar(title, actions)
    Column(
        modifier.fillMaxSize().imePadding().verticalScroll(scroll),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(
            Modifier
                .widthIn(max = SettingsWidth)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin)
                .padding(top = RcSpacing.s12, bottom = RcSpacing.s32),
            verticalArrangement = Arrangement.spacedBy(gap),
            content = content,
        )
    }
}

@Composable
internal fun PageBar(title: String, actions: (@Composable RowScope.() -> Unit)? = null) =
    RcTopBarContent(title = if (LocalSettingsSplit.current) "Settings" else title, actions = actions)

/** Changes the preferences. Every board, sound and colour of the app follows at once. */
internal typealias Change = ((Preferences) -> Preferences) -> Unit

/** A page whose controls write [Preferences]: the bar says "Saved", and a line at the bottom when the change still waits. */
@Composable
internal fun PreferencesPage(title: String, content: @Composable ColumnScope.(Preferences, Change) -> Unit) {
    val store = LocalAppServices.current.prefs
    val preferences by store.preferences.collectAsState()
    Column(Modifier.fillMaxSize()) {
        SettingsPage(title, Modifier.weight(1f), actions = { PreferencesMark() }) { content(preferences, store::update) }
        PreferencesBanner()
    }
}

@Composable
internal fun PreferencesMark() {
    val sync by LocalAppServices.current.prefs.sync.collectAsStateWithLifecycle()
    SavedMark(sync == PreferencesSync.Saved)
}

@Composable
internal fun PreferencesBanner() {
    val store = LocalAppServices.current.prefs
    val sync by store.sync.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    if (sync == PreferencesSync.LocalOnly) {
        RcBanner(
            "Couldn’t sync. Your change is kept on this phone and will be sent later.",
            tone = RcBannerTone.Warn,
            actionLabel = "Retry",
            onAction = { scope.launch { store.flush() } },
        )
    }
}

/** "SAVED" in the top bar, for a moment after a change arrived. */
@Composable
internal fun SavedMark(shown: Boolean) = Box(
    Modifier.widthIn(min = RcSize.touchTarget).padding(end = RcSpacing.s16).semantics { liveRegion = LiveRegionMode.Polite },
    contentAlignment = Alignment.CenterEnd,
) {
    val fade = RcMotion.fade.spec<Float>(RcTheme.reduceMotion)
    AnimatedVisibility(shown, enter = fadeIn(fade), exit = fadeOut(fade)) {
        RcText("Saved", RcTextRole.Tag, color = RcTheme.colors.good)
    }
}

/** Rows under a label in capitals. */
@Composable
internal fun SettingsGroup(title: String, modifier: Modifier = Modifier, note: String? = null, content: @Composable ColumnScope.() -> Unit) =
    Column(modifier.fillMaxWidth()) {
        RcOverline(title, Modifier.padding(bottom = RcSpacing.s4))
        content()
        if (note != null) RcText(note, RcTextRole.Ui, Modifier.padding(top = RcSpacing.s8), color = RcTheme.colors.textSoft)
    }

/** The line below a row that is not the last one of its group. */
@Composable
internal fun Modifier.rowLine(last: Boolean): Modifier = if (last) this else rcEdges(RcTheme.colors.borderSubtle, bottom = true)

/** A title with a note, and something at its right end. With very large text the end goes below. */
@Composable
internal fun SettingsRow(
    title: String,
    modifier: Modifier = Modifier,
    note: String? = null,
    danger: Boolean = false,
    last: Boolean = false,
    end: @Composable () -> Unit,
) {
    val row = modifier.fillMaxWidth().rowLine(last).heightIn(min = RcSize.rowSwitch).padding(vertical = RcSpacing.s8)
    if (isLargeText) {
        Column(row, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            SettingsWords(title, note = note, danger = danger)
            end()
        }
    } else {
        Row(row, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            SettingsWords(title, Modifier.weight(1f), note, danger)
            end()
        }
    }
}

@Composable
internal fun SettingsWords(title: String, modifier: Modifier = Modifier, note: String? = null, danger: Boolean = false) = Column(
    modifier.semantics(mergeDescendants = true) {},
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s2),
) {
    RcText(title, RcTextRole.Body, color = if (danger) RcTheme.colors.bad else RcTheme.colors.text)
    if (!note.isNullOrEmpty()) RcText(note, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

/** A switch from edge to edge of the page. */
@Composable
internal fun SettingsSwitch(
    title: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    last: Boolean = false,
) = RcSwitchRow(title, checked, onChange, modifier, note, last = last, sidePadding = false)

/**
 * Two to six answers under their question. With very large text they are a menu, because the words do not fit side by side.
 *
 * @param beside short answers stand at the right end of the question
 */
@Composable
internal fun <T> SettingsChoice(
    title: String,
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    beside: Boolean = false,
    last: Boolean = false,
) {
    val answers = options.map { (value, label) -> RcOption(value, label) }
    if (beside && !isLargeText) {
        return SettingsRow(title, modifier, note, last = last) { RcSegmented(answers, selected, onSelect, title, fill = false) }
    }
    Column(
        modifier.fillMaxWidth().rowLine(last).padding(vertical = RcSpacing.s12),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        SettingsWords(title, note = note)
        if (isLargeText) {
            RcSelect(answers, selected, onSelect, title)
        } else {
            RcSegmented(answers, selected, onSelect, title, Modifier.fillMaxWidth())
        }
    }
}

/** The name of a page in the serif of the app, over pages that are read and not set. */
@Composable
internal fun PageTitle(title: String, modifier: Modifier = Modifier) =
    RcText(title, RcTextRole.Title, modifier.semantics { heading() }, color = RcTheme.colors.text)

/** A heading inside a page or a sheet. */
@Composable
internal fun PartTitle(title: String, modifier: Modifier = Modifier, role: RcTextRole = RcTextRole.Button) =
    RcText(title, role, modifier.semantics { heading() }, color = RcTheme.colors.text)

/** A row that opens another page. */
@Composable
internal fun SettingsLinkRow(title: String, modifier: Modifier = Modifier, note: String? = null, last: Boolean = false, onClick: () -> Unit) = Row(
    modifier
        .fillMaxWidth()
        .rowLine(last)
        .clickable(role = Role.Button, onClick = onClick)
        .heightIn(min = RcSize.rowSettings)
        .padding(vertical = RcSpacing.s8),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    verticalAlignment = Alignment.CenterVertically,
) {
    SettingsWords(title, Modifier.weight(1f), note)
    RcIconImage(RcIcon.RowChevron, size = 14.dp, tint = RcTheme.colors.textSoft)
}

/** Wider than the page by its [margin] on both sides: a row that scrolls sideways ends at the edge of the screen. */
internal fun Modifier.edgeToEdge(margin: Dp): Modifier = layout { measurable, constraints ->
    val more = margin.roundToPx() * 2
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.maxWidth + more, maxWidth = constraints.maxWidth + more))
    layout(constraints.maxWidth, placeable.height) { placeable.place(-more / 2, 0) }
}
