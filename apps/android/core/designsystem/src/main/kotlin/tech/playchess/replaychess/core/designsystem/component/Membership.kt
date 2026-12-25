package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The plan with its price. The price comes from the store, already formatted for the buyer's country: this component knows
 * no price of its own.
 *
 * @param period behind the price: "/ month"
 * @param note right of the name: "Cancel any time"
 * @param billing below the price: "Billed monthly. Cancel any time."
 */
@Composable
fun RcPlanCard(
    name: String,
    price: String,
    period: String,
    features: List<String>,
    modifier: Modifier = Modifier,
    note: String? = null,
    billing: String? = null,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val colors = RcTheme.colors
    Column(
        modifier
            .fillMaxWidth()
            .background(colors.surface)
            .border(RcStroke.hairline, colors.accent)
            .rcEdges(colors.accent, top = true, width = RcStroke.rule)
            .padding(PlanPadding),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        // With large letters the note goes below the name, and the period below the price.
        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
            RcOverline(name, Modifier.padding(end = RcSpacing.s8))
            if (note != null) RcText(note, RcTextRole.Caption, color = colors.textSoft)
        }
        FlowRow(
            Modifier.semantics(mergeDescendants = true) { contentDescription = "$price $period" },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        ) {
            RcText(price, RcTextRole.Price, Modifier.alignByBaseline(), color = colors.text, maxLines = 1)
            RcText(period, RcTextRole.ButtonSecondary, Modifier.alignByBaseline(), color = colors.textSoft, maxLines = 1)
        }
        if (billing != null) RcText(billing, RcTextRole.ButtonSecondary, color = colors.textSoft)
        features.forEach { RcFeature(it) }
        content()
    }
}

/** One line of what the plan holds, with a check. */
@Composable
fun RcFeature(text: String, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcLeadingIcon(RcIcon.Selected, RcTextRole.ButtonSecondary, RcTheme.colors.accent)
        RcText(text, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = RcTheme.colors.text)
    }
}

/** Monthly or yearly. The [saving][RcOption.detail] stands small behind the word. */
@Composable
fun <T> RcPlanToggle(options: List<RcOption<T>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier, label: String = "Billing period") {
    RcSegmented(options, selected, onSelect, label, modifier, fill = false, minWidth = 76.dp)
}

/** When something happens and what it is: "Tomorrow · First puzzles from your mistakes". */
@Composable
fun RcPlanTable(rows: List<Pair<String, String>>, modifier: Modifier = Modifier, whenLabel: String = "When", whatLabel: String = "What you get") {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth().background(colors.surface).border(RcStroke.hairline, colors.border).padding(RcStroke.hairline)) {
        TimelineLine(28, last = false, first = { RcOverline(whenLabel, heading = false) }, second = { RcOverline(whatLabel, heading = false) })
        rows.forEachIndexed { index, (time, what) ->
            TimelineLine(
                32,
                last = index == rows.lastIndex,
                first = { RcText(time, RcTextRole.Ui, color = colors.text) },
                second = { RcText(what, RcTextRole.UiStrong, color = colors.text) },
            )
        }
    }
}

@Composable
private fun TimelineLine(minHeight: Int, last: Boolean, first: @Composable () -> Unit, second: @Composable () -> Unit) {
    val colors = RcTheme.colors
    // Room for "Tomorrow" in large letters.
    val time = if (LocalDensity.current.fontScale > 1.2f) 0.45f else 0.3f
    Row(
        Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .heightIn(min = minHeight.dp)
            .semantics(mergeDescendants = true) {}
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true)),
    ) {
        Box(Modifier.weight(time).fillMaxHeight().padding(horizontal = 10.dp, vertical = RcSpacing.s4), Alignment.CenterStart) { first() }
        Box(
            Modifier.weight(1f - time).fillMaxHeight().background(colors.accentTint).padding(horizontal = 10.dp, vertical = RcSpacing.s4),
            Alignment.CenterStart,
        ) { second() }
    }
}

/** A way out of the renew sheet that costs nothing. */
class RcRenewRow(val label: String, val icon: RcIcon, val note: String? = null, val onClick: () -> Unit)

/**
 * What takes the place of a member's feature when the membership has ended. It stands in the page, it does not cover it.
 *
 * @param terms the line below the button: what will be charged and when
 */
@Composable
fun RcRenewCard(
    title: String,
    body: String,
    actionLabel: String,
    onAction: () -> Unit,
    rows: List<RcRenewRow>,
    modifier: Modifier = Modifier,
    terms: String? = null,
    loading: Boolean = false,
) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth().background(colors.surface).rcEdges(colors.borderStrong, top = true)) {
        Box(
            Modifier
                .align(Alignment.CenterHorizontally)
                .padding(top = RcSpacing.s8)
                .size(RcSize.grabberWidth, RcSize.grabberHeight)
                .background(colors.borderStrong, CircleShape),
        )
        Column(Modifier.padding(RcSpacing.sheetPadding), verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
            RcText(title, RcTextRole.PaywallHead, Modifier.semantics { heading() }, color = colors.text)
            RcText(body, RcTextRole.ButtonSecondary, color = colors.textSoft)
            RcButton(actionLabel, onAction, Modifier.fillMaxWidth(), size = RcButtonSize.Large, loading = loading)
            if (terms != null) RcText(terms, RcTextRole.Caption, color = colors.textSoft)
        }
        if (rows.isNotEmpty()) RcDivider()
        Column(Modifier.navigationBarsPadding()) {
            rows.forEachIndexed { index, row ->
                RcHubRow(
                    row.label,
                    row.onClick,
                    subtitle = row.note,
                    last = index == rows.lastIndex,
                    arrow = false,
                    leading = { RcIconImage(row.icon, size = RcSize.iconControlBar, tint = colors.text) },
                )
            }
        }
    }
}

private val PlanPadding = 18.dp
