package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.Judgement
import tech.playchess.replaychess.core.data.model.TrainDayPrefs
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.MemberGate
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcMemberGate
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcCountdown
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** As wide as a page of text gets. */
internal val TrainColumn = 620.dp

/** From this width a screen has two columns. */
internal val TwoColumnsFrom = 700.dp

/** Texts from this size need a row of their own. */
internal const val LARGE_TEXT = 1.5f

internal val isLargeText: Boolean @Composable get() = LocalDensity.current.fontScale >= LARGE_TEXT

// Members only

/** [title]: for the bar of the shell, which says it again when the screen itself is not there. */
internal enum class TrainPlace(val offer: String, val title: String? = null) {
    Hub("Your mistakes come back as puzzles on a schedule, until you find the right move every time."),
    Session("Your mistakes come back as puzzles on a schedule, until you find the right move every time."),
    Bank("Every review adds the moments where a better move was there. Each one comes back until you find it.", "Mistake Bank"),
    Weakness("See what costs you points compared with players of your rating, and drill exactly that.", "Weakness Profile"),
}

/** The screen for a member, the membership card for anybody else (ruling R12). */
@Composable
internal fun MembersOnly(place: TrainPlace, content: @Composable () -> Unit) {
    val session by LocalAppServices.current.session.state.collectAsStateWithLifecycle()
    val me = session.me ?: return
    if (me.entitlement.member) content() else GatePage(place, me.entitlement.paywallReason)
}

/** A whole page for somebody who is not a member. */
@Composable
internal fun GatePage(place: TrainPlace, reason: PaywallReason) {
    val navigator = LocalNavigator.current
    // The runner has no bar of the shell.
    val bare = place == TrainPlace.Session
    Column(Modifier.fillMaxSize().then(if (bare) Modifier.background(RcTheme.colors.bg).safeDrawingPadding() else Modifier)) {
        place.title?.let { RcTopBarContent(it) }
        if (bare) RcTopBar(leading = { RcBackButton("Train", navigator::pop) })
        TrainPage { GateContent(place, reason) }
    }
}

/** The same inside a page that scrolls: the server said 402 before the session knew. */
@Composable
internal fun GateContent(place: TrainPlace, reason: PaywallReason) {
    val navigator = LocalNavigator.current
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) {
        if (place == TrainPlace.Hub) {
            RcText("Train", RcTextRole.SectionSerif, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        }
        val gate = MemberGate.of(reason, offer = place.offer, keep = "training")
        val isNew = reason == PaywallReason.TrialAvailable || reason == PaywallReason.Required
        RcMemberGate(
            gate.title,
            gate.message,
            gate.button,
            { navigator.showPaywall(reason) },
            features = if (isNew) GateFeatures else emptyList(),
        )
        if (place == TrainPlace.Hub) {
            RcCard(padding = 0.dp) {
                RcCardHeader("Open to you")
                RcHubRow(
                    "Openings",
                    { navigator.push(AppRoute.Learn(LearnSection.Openings())) },
                    subtitle = "Every line, move by move",
                    icon = RcIcon.OpeningLines,
                )
                RcHubRow(
                    "Legends",
                    { navigator.push(AppRoute.Learn(LearnSection.Legends())) },
                    subtitle = "Their games, positions and first lessons",
                    icon = RcIcon.Leader,
                    last = true,
                )
            }
        }
    }
}

private val GateFeatures =
    listOf("A Mistake Bank from your own games", "Puzzles by theme, at your level", "A Weakness Profile and drills")

// Layout

/** A scrolling page with one column in the middle. */
@Composable
internal fun TrainPage(modifier: Modifier = Modifier, wide: Boolean = false, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxSize().verticalScroll(rememberScrollState()),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Column(
        Modifier
            .widthIn(max = if (wide) 1080.dp else TrainColumn)
            .fillMaxWidth()
            .padding(start = RcSpacing.screenMargin, end = RcSpacing.screenMargin, top = RcSpacing.s8, bottom = RcSpacing.s16),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        content = content,
    )
}

/** The one big button at the bottom of a screen. The shell has already kept room for its bars. */
@Composable
internal fun BottomBar(content: @Composable ColumnScope.() -> Unit) = RcBottomActions(insets = false, maxWidth = TrainColumn, content = content)

/** Two or three buttons side by side; one below the other when the text is large. Give each the modifier it gets. */
@Composable
internal fun ButtonRow(vararg buttons: @Composable (Modifier) -> Unit) {
    if (isLargeText) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { buttons.forEach { it(Modifier.fillMaxWidth()) } }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { buttons.forEach { it(Modifier.weight(1f)) } }
    }
}

/** Monday to Sunday, a full dot for a day with training. */
@Composable
internal fun WeekDots(days: List<Boolean>, description: String, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Row(
        modifier.clearAndSetSemantics { contentDescription = description },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
    ) {
        WeekLetters.zip(days).forEach { (letter, done) ->
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcText(letter, RcTextRole.Axis, color = colors.textSoft)
                Spacer(
                    Modifier
                        .size(10.dp)
                        .background(if (done) colors.accent else Color.Transparent, CircleShape)
                        .border(RcStroke.hairline, if (done) colors.accent else colors.borderStrong, CircleShape),
                )
            }
        }
    }
}

private val WeekLetters = listOf("M", "T", "W", "T", "F", "S", "S")

/** The server asked to wait: "Too many starts. Try again in 4:59." */
internal data class Pause(val text: String, val until: Long) {
    fun secondsLeft(now: Long): Int = ((until - now + 999) / 1000).coerceAtLeast(0).toInt()
}

/** Seconds until the next start is allowed; 0 without a pause. It counts down on the screen. */
@Composable
internal fun secondsLeft(pause: Pause?): Int {
    val clock = LocalAppServices.current.clock
    var now by remember(pause) { mutableLongStateOf(clock.nowMillis()) }
    LaunchedEffect(pause) {
        while (pause != null && pause.secondsLeft(now) > 0) {
            delay(1_000)
            now = clock.nowMillis()
        }
    }
    return pause?.secondsLeft(now) ?: 0
}

@Composable
internal fun PauseLine(pause: Pause?, left: Int = secondsLeft(pause)) {
    if (left > 0) RcBanner("${pause?.text} Try again in ${rcCountdown(left)}.", tone = RcBannerTone.Warn)
}

// Words

internal object TrainText {
    fun plural(n: Int, one: String, many: String = "${one}s"): String = if (n == 1) one else many

    /** Mistakes and blunders as the rest of the app names them. */
    fun grade(judgement: Judgement): RcMoveGrade = when (judgement) {
        Judgement.Inaccuracy -> RcMoveGrade.Inaccuracy
        Judgement.Miss -> RcMoveGrade.Miss
        Judgement.Blunder -> RcMoveGrade.Blunder
        else -> RcMoveGrade.Mistake
    }

    /** One short line for a toast. */
    fun failure(error: ApiError, fallback: String): String = if (error.isConnectionProblem) "Needs a connection" else fallback
}

/** Which training day it is: a day starts at 04:00 for most people. `packages/training/src/day.ts`. */
internal object TrainingDay {
    fun key(now: Long, prefs: TrainDayPrefs): String {
        val zone = runCatching { ZoneId.of(prefs.timeZone) }.getOrDefault(ZoneOffset.UTC)
        val local = Instant.ofEpochMilli(now).atZone(zone)
        return local.toLocalDate().minusDays(if (local.hour < prefs.dayStartHour) 1 else 0).toString()
    }
}
