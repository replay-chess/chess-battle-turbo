package tech.playchess.replaychess.feature.train

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.ClockBreakdown
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessBreakdown
import tech.playchess.replaychess.core.data.model.WeaknessListMode
import tech.playchess.replaychess.core.data.model.WeaknessRow
import tech.playchess.replaychess.core.data.model.WeaknessTrend
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.data.route.WeaknessTab
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcTabStyle
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

private typealias Track = (String, Map<String, Any?>) -> Unit

/** The finished profile. */
@Composable
internal fun ReadyView(profile: Weakness, wide: Boolean, tab: WeaknessTab?, onDrill: (WeaknessRow) -> Unit, track: Track) {
    if (wide) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s24)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                ReadyHead(profile)
                PatternList(profile, onDrill, track)
            }
            Box(Modifier.weight(1f)) { profile.breakdown?.let { Breakdown(it, profile.band?.label, tab, track) } }
        }
    } else {
        ReadyHead(profile)
        PatternList(profile, onDrill, track)
        profile.breakdown?.let { Breakdown(it, profile.band?.label, tab, track) }
    }
}

@Composable
private fun ReadyHead(profile: Weakness) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline(profile.scopeLabelShort, heading = false)
    val headline = profile.headline
    if (headline != null) {
        RcText(
            headline.short,
            RcTextRole.SectionSerif,
            Modifier.testTag("weakness-headline").semantics { heading() },
            color = RcTheme.colors.text,
        )
    }
    val updating = profile.updating
    if (headline?.verified == true || updating != null) {
        TagRow {
            if (headline?.verified == true) RcTag("Verified", tone = RcTone.Good, icon = RcIcon.StatusGood)
            if (updating != null) RcTag(WeaknessText.updating(updating), icon = RcIcon.Reload)
        }
    }
}

@Composable
private fun PatternList(profile: Weakness, onDrill: (WeaknessRow) -> Unit, track: Track) {
    val colors = RcTheme.colors
    var showsMore by rememberSaveable { mutableStateOf(false) }
    // The first is open until the person chooses; "" when all are closed.
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    val open = chosen ?: profile.top.firstOrNull()?.pattern
    val rows = if (showsMore) profile.top + profile.more else profile.top
    val scale = WeaknessText.scale(rows)
    val hasBand = profile.listMode == WeaknessListMode.VsBand && profile.band != null
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcOverline(WeaknessText.listLabel(profile))
        RcCard(padding = 0.dp) {
            rows.forEachIndexed { i, row ->
                val isOpen = row.pattern == open
                PatternRow(
                    row,
                    scale,
                    hasBand,
                    isOpen,
                    isLast = i == rows.lastIndex,
                    onToggle = {
                        chosen = if (isOpen) "" else row.pattern
                        if (!isOpen) track("weakness_row_expanded", mapOf("pattern" to row.pattern, "rank" to row.rank))
                    },
                    onDrill = { onDrill(row) },
                )
            }
        }
        if (hasBand) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                LegendDot(colors.accent, "You")
                LegendDot(colors.textMuted, "Players rated ${profile.band?.label}")
            }
        }
        WeaknessText.more(profile)?.let { more ->
            Column {
                RcText(more, RcTextRole.Ui, color = colors.textSoft)
                RcButton(
                    if (showsMore) "Show Fewer" else "See All",
                    {
                        if (!showsMore) track("weakness_see_all_clicked", mapOf("more_count" to profile.more.size))
                        showsMore = !showsMore
                    },
                    Modifier.testTag("weakness-see-all"),
                    RcButtonVariant.Text,
                )
            }
        }
    }
}

@Composable
private fun PatternRow(
    row: WeaknessRow,
    scale: Double,
    hasBand: Boolean,
    isOpen: Boolean,
    isLast: Boolean,
    onToggle: () -> Unit,
    onDrill: () -> Unit,
) = Column(Modifier.fillMaxWidth().rcEdges(RcTheme.colors.borderSubtle, bottom = !isLast)) {
    val colors = RcTheme.colors
    val spoken = WeaknessText.spoken(row, hasBand)
    Column(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onToggle)
            .testTag("pattern-${row.rank}")
            .clearAndSetSemantics {
                contentDescription = spoken
                stateDescription = if (isOpen) "Open" else "Closed"
                role = Role.Button
                onClick(if (isOpen) "Close" else "Open") {
                    onToggle()
                    true
                }
            }
            .padding(RcSpacing.cardPaddingCompact),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        val rates: @Composable (Modifier) -> Unit = { modifier ->
            Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RateBar(row.you, scale, colors.accent)
                row.band?.takeIf { hasBand }?.let { RateBar(it, scale, colors.textMuted) }
            }
        }
        val large = isLargeText
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcText("${row.rank}", RcTextRole.Rating, color = colors.textMuted)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(row.label, RcTextRole.UiStrong, color = colors.text)
                if (row.unit == UNDER_ONE_MINUTE) RcTag("Under 1 min")
                val tint = when (row.trend) {
                    WeaknessTrend.Worse -> colors.bad
                    WeaknessTrend.Better -> colors.good
                    else -> colors.textSoft
                }
                RcText(row.trendLabel, RcTextRole.Caption, color = tint)
            }
            if (!large) rates(Modifier.width(RatesWidth))
            RcIconImage(RcIcon.Disclosure, Modifier.rotate(if (isOpen) 180f else 0f), tint = colors.textMuted)
        }
        if (large) rates(Modifier)
    }
    AnimatedVisibility(isOpen) { PatternDetails(row, onDrill) }
}

private val RatesWidth = 120.dp

private const val UNDER_ONE_MINUTE = "per100_under1min"

@Composable
private fun RateBar(value: Double, scale: Double, color: Color) = Row(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    ShareBar((value / scale).toFloat(), color, 5.dp, Modifier.weight(1f))
    RcText(
        WeaknessText.number(value),
        RcTextRole.Rating,
        Modifier.widthIn(min = 32.dp),
        color = RcTheme.colors.textSoft,
        textAlign = TextAlign.End,
    )
}

@Composable
private fun ShareBar(share: Float, color: Color, height: Dp, modifier: Modifier = Modifier, track: Color = Color.Transparent) =
    Box(modifier.fillMaxWidth().height(height).background(track)) {
        Spacer(Modifier.fillMaxWidth(share.coerceIn(0f, 1f)).widthIn(min = 2.dp).height(height).background(color))
    }

@Composable
private fun PatternDetails(row: WeaknessRow, onDrill: () -> Unit) = Column(
    Modifier
        .fillMaxWidth()
        .padding(horizontal = RcSpacing.cardPaddingCompact)
        .padding(bottom = RcSpacing.cardPaddingCompact),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
) {
    val navigator = LocalNavigator.current
    val board: @Composable () -> Unit = {
        row.example?.let { RcMiniBoard(it.fen, "An example from your games", orientation = it.orient, size = 96.dp) }
    }
    val words: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcText(row.where, RcTextRole.Ui, color = RcTheme.colors.textSoft)
            RcButton(WeaknessText.drill(row), onDrill, Modifier.testTag("weakness-drill"), icon = RcIcon.WeaknessDrill)
        }
    }
    if (isLargeText) {
        board()
        words(Modifier)
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            board()
            words(Modifier.weight(1f))
        }
    }
    row.lesson?.let { lesson ->
        RcButton(
            "Legend Lesson: ${lesson.title}",
            { navigator.push(AppRoute.Lesson(lesson.slug, LessonSource.Weakness)) },
            variant = RcButtonVariant.Text,
            icon = RcIcon.TabLearn,
        )
    }
}

// Breakdown

@Composable
private fun Breakdown(breakdown: WeaknessBreakdown, band: String?, first: WeaknessTab?, track: Track) = Column(
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
) {
    val clock = breakdown.clock
    val tabs = WeaknessTab.entries.filter { it != WeaknessTab.Clock || clock != null }
    var chosen by rememberSaveable { mutableStateOf(first ?: WeaknessTab.Phase) }
    val tab = if (chosen in tabs) chosen else WeaknessTab.Phase
    RcOverline("Breakdown")
    RcCard(padding = 0.dp) {
        RcTabs(
            tabs.map { RcOption(it, it.label) },
            tab,
            {
                chosen = it
                track("weakness_tab_changed", mapOf("tab" to it.key))
            },
            Modifier.testTag("weakness-tabs"),
            style = RcTabStyle.Overline,
            sidePadding = RcSpacing.cardPadding,
        )
        Column(Modifier.fillMaxWidth().padding(RcSpacing.cardPadding), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            when (tab) {
                WeaknessTab.Phase -> Phases(breakdown, band)
                WeaknessTab.Clock -> if (clock != null) ClockChart(clock)
                WeaknessTab.Openings -> Openings(breakdown)
                WeaknessTab.Strengths -> Strengths(breakdown)
            }
        }
    }
    if (clock == null) {
        RcText("These games have no clock data, so there is no Clock tab.", RcTextRole.Caption, color = RcTheme.colors.textSoft)
    }
}

private val WeaknessTab.label: String
    get() = when (this) {
        WeaknessTab.Phase -> "By phase"
        WeaknessTab.Clock -> "Clock"
        WeaknessTab.Openings -> "Openings"
        WeaknessTab.Strengths -> "Strengths"
    }

@Composable
private fun Sentence(text: String, modifier: Modifier = Modifier) = RcText(text, RcTextRole.Body, modifier, color = RcTheme.colors.text)

@Composable
private fun Phases(breakdown: WeaknessBreakdown, band: String?) {
    val colors = RcTheme.colors
    Sentence(breakdown.phase.sentence)
    breakdown.phase.rows.forEach { row ->
        Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
                RcText(row.label, RcTextRole.UiStrong, color = colors.text)
                RcText(WeaknessText.phase(row), RcTextRole.Rating, color = colors.textSoft)
            }
            row.you?.let { you ->
                val other = row.band
                ShareBar(you / 100f, if (other != null && you < other) colors.bad else colors.accent, 6.dp, track = colors.fill)
                if (other != null) ShareBar(other / 100f, colors.textMuted, 6.dp, track = colors.fill)
            }
        }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        LegendDot(colors.accent, "You")
        if (band != null) LegendDot(colors.textMuted, "Players rated $band")
    }
}

@Composable
private fun ClockChart(clock: ClockBreakdown) {
    val colors = RcTheme.colors
    Sentence(clock.sentence)
    val most = maxOf(0.1, clock.buckets.maxOfOrNull { it.per100 ?: 0.0 } ?: 0.0)
    Row(
        Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = clock.ariaLabel },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.Bottom,
    ) {
        clock.buckets.forEach { bucket ->
            val rate = bucket.per100
            Column(
                Modifier.weight(1f),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
            ) {
                RcText(rate?.let(WeaknessText::number) ?: "—", RcTextRole.Axis, color = colors.textSoft)
                Box(Modifier.fillMaxWidth().height(CHART), contentAlignment = Alignment.BottomCenter) {
                    if (rate != null) {
                        val high = CHART * (rate / most).toFloat().coerceIn(0.02f, 1f)
                        Spacer(Modifier.fillMaxWidth().height(high).background(if (rate == most) colors.bad else colors.accent))
                    }
                }
                RcText(bucket.label, RcTextRole.Axis, color = colors.textSoft, textAlign = TextAlign.Center)
            }
        }
    }
}

private val CHART = 120.dp

@Composable
private fun Openings(breakdown: WeaknessBreakdown) {
    val colors = RcTheme.colors
    if (breakdown.openings.isEmpty()) return Sentence("Not enough games per opening yet.")
    breakdown.openings.forEach { row ->
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(row.family, RcTextRole.UiStrong, color = colors.text)
                RcText(listOfNotNull(row.ecoRange, WeaknessText.opening(row.note)).joinToString(" · "), RcTextRole.Caption, color = colors.textSoft)
            }
            RcText("${row.games} ${TrainText.plural(row.games, "game")}", RcTextRole.Rating, color = colors.textSoft)
            RcText("${row.scorePct}%", RcTextRole.Rating, color = colors.text)
        }
    }
}

@Composable
private fun Strengths(breakdown: WeaknessBreakdown) {
    RcText("What you already do well", RcTextRole.UiStrong, color = RcTheme.colors.text)
    if (breakdown.strengths.isEmpty()) return Sentence("Nothing stands out yet. Strengths show once a pattern holds across 20 games.")
    breakdown.strengths.forEach { text ->
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcIconImage(RcIcon.Selected, Modifier.padding(top = RcSpacing.s2), tint = RcTheme.colors.good)
            Sentence(text, Modifier.weight(1f))
        }
    }
}
