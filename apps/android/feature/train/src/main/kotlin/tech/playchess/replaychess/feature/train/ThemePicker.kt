package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.ThemeGroup
import tech.playchess.replaychess.core.data.model.ThemeOption
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * Themes with the member's mastery: seven at first, the rest in groups (07 section 7.8). In a sheet of the runner, or as the
 * first page of "Puzzles by Theme". It does not scroll by itself.
 *
 * @param themes null: ask the server
 * @param onChoose returns when the session is there or could not be made
 */
@Composable
internal fun ThemePicker(themes: List<ThemeOption>?, selected: String?, onChoose: suspend (String) -> Unit) {
    if (themes != null) return ThemeRows(themes, selected, onChoose)
    val api = LocalAppServices.current.api
    val scope = rememberCoroutineScope()
    val load = remember(api) { ScreenLoad(api, scope) { TrainApi.themes() } }
    val state by load.state.collectAsStateWithLifecycle()
    FollowLoad(load)
    val options = state.value?.options
    val failure = LoadFailure.of(state, "the themes")
    when {
        options != null -> ThemeRows(options, selected, onChoose)
        failure != null -> RcLoadFailure(
            failure.title,
            failure.message,
            isOffline = failure.isOffline,
            waitSeconds = failure.waitSeconds,
            loading = state.isLoading,
        ) { scope.launch { load.load(fresh = true) } }
        else -> RcSkeletonRegion(label = "Loading themes…") { RcCard(padding = 0.dp) { repeat(7) { RcSkeletonRow() } } }
    }
}

@Composable
private fun ThemeRows(options: List<ThemeOption>, selected: String?, onChoose: suspend (String) -> Unit) {
    val split = remember(options) { ThemeRowsSplit.of(options) }
    var showsMore by rememberSaveable { mutableStateOf(false) }
    var chosen by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val rows: @Composable (List<ThemeOption>) -> Unit = { list ->
        RcCard(padding = 0.dp) {
            list.forEachIndexed { index, option ->
                ThemeRow(option, option.key == selected, chosen, last = index == list.lastIndex) {
                    if (chosen == null) {
                        chosen = option.key
                        scope.launch {
                            onChoose(option.key)
                            chosen = null
                        }
                    }
                }
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcOverline("Theme · your mastery")
        rows(split.first)
        if (split.groups.isNotEmpty()) {
            if (showsMore) {
                split.groups.forEach { (title, list) ->
                    RcOverline(title, Modifier.padding(top = RcSpacing.s4))
                    rows(list)
                }
            } else {
                RcButton("More Themes", { showsMore = true }, Modifier.fillMaxWidth().testTag("more-themes"), RcButtonVariant.Secondary)
            }
        }
        RcText("Puzzles from the Lichess open database (CC0).", RcTextRole.Caption, color = RcTheme.colors.textSoft)
    }
}

@Composable
private fun ThemeRow(option: ThemeOption, isSelected: Boolean, chosen: String?, last: Boolean, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val pct = option.pct
    val enabled = option.available > 0 && (chosen == null || chosen == option.key)
    val spoken = "${option.label}, ${pct?.let { "$it percent" } ?: "new"}, ${themeNote(option)}"
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSettings)
            .background(if (isSelected) colors.accentSelection else colors.surface)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag("theme-${option.key}")
            .semantics {
                contentDescription = spoken
                selected = isSelected
            }
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // The row says all of it at once.
        Column(Modifier.weight(1f).clearAndSetSemantics {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                RcText(
                    option.label,
                    RcTextRole.Button,
                    Modifier.weight(1f),
                    color = if (option.available > 0) colors.text else colors.textDisabled,
                )
                if (chosen == option.key) {
                    RcSpinner(size = 16.dp)
                } else {
                    RcText(pct?.let { "$it%" } ?: "New", RcTextRole.Rating, color = colors.textSoft)
                }
            }
            if (pct != null) RcProgressBar(pct / 100f, option.label, height = 3.dp)
            RcText(themeNote(option), RcTextRole.Caption, color = colors.textSoft)
        }
        if (isSelected) RcIconImage(RcIcon.Selected, tint = colors.accent)
    }
}

internal fun themeNote(option: ThemeOption): String = when {
    option.available == 0 -> "No puzzles at your level yet"
    option.attempts == 0 -> "Not tried yet"
    else -> "${option.attempts} ${TrainText.plural(option.attempts, "puzzle")} tried"
}

/** The recommended ones first, then the server's order: seven rows, then the rest by group. */
internal data class ThemeRowsSplit(val first: List<ThemeOption>, val groups: List<Pair<String, List<ThemeOption>>>) {
    companion object {
        private const val FIRST = 7
        private val Groups = listOf(
            "Tactics" to setOf(ThemeGroup.Tactics, ThemeGroup.Material, ThemeGroup.Special, ThemeGroup.Recommended, ThemeGroup.Unknown),
            "Mates" to setOf(ThemeGroup.Mates),
            "Endgames" to setOf(ThemeGroup.Endgames),
            "Defence" to setOf(ThemeGroup.Defence),
        )

        fun of(options: List<ThemeOption>): ThemeRowsSplit {
            val (recommended, others) = options.partition { it.recommended }
            val sorted = recommended + others
            val rest = sorted.drop(FIRST)
            val groups = Groups.map { (title, kinds) -> title to rest.filter { it.group in kinds } }
            return ThemeRowsSplit(sorted.take(FIRST), groups.filter { it.second.isNotEmpty() })
        }
    }
}
