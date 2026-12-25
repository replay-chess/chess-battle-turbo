package tech.playchess.replaychess.feature.review.archive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.route.GameResultFilter
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.SpeedFilter
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcChipGroup
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcRemovableChip
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing

/** The filters of My Games. The button says how many games they leave. */
@Composable
internal fun FilterSheet(start: GamesFilter, total: suspend (GamesFilter) -> Int?, onApply: (GamesFilter) -> Unit, onDismiss: () -> Unit) {
    var filter by remember { mutableStateOf(start) }
    var count by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(filter) {
        delay(COUNT_AFTER_MILLIS)
        count = total(filter)
    }
    RcSheet(
        onDismiss,
        title = "Filters",
        footer = {
            RcButton(ArchiveText.showButton(count), { onApply(filter) }, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
            if (filter.chips.isNotEmpty()) {
                RcButton("Clear All", { filter = filter.withoutChips() }, Modifier.align(Alignment.CenterHorizontally), RcButtonVariant.Text)
            }
        },
    ) {
        Column(Modifier.padding(bottom = RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
            Section("Result") {
                RcChipGroup(
                    listOf(RcOption<GameResultFilter?>(null, "All")) + GameResultFilter.entries.map { RcOption(it, ArchiveText.result(it)) },
                    // One of them, or all. A link can name two.
                    selected = filter.results.singleOrNull(),
                    onSelect = { filter = filter.copy(results = listOfNotNull(it)) },
                    label = "Result",
                )
            }
            Section("Time control") {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
                    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
                ) {
                    SpeedFilter.entries.forEach { speed ->
                        RcChip(speed.name, speed in filter.speeds, { filter = filter.toggle(speed) })
                    }
                }
            }
            RcCheckbox("Only games with moments to review", filter.withMoments, { filter = filter.copy(withMoments = it) })
            if (filter.tournament != null) RcRemovableChip(FilterChip.Arena.label, { filter = filter.without(FilterChip.Arena) })
        }
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline(title)
    content()
}

private const val COUNT_AFTER_MILLIS = 150L
