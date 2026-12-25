package tech.playchess.replaychess.feature.tournaments.support

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.TournamentVisibility
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** From here on words that stand beside each other stand below each other. */
@Composable
internal fun isLargeText(): Boolean = LocalDensity.current.fontScale >= LARGE_TEXT

private const val LARGE_TEXT = 1.5f

/** From this width on two columns stand beside each other. */
internal val TWO_COLUMNS_FROM = 760.dp

/** A button over the whole width of its place. */
@Composable
internal fun WideButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: RcButtonVariant = RcButtonVariant.Primary,
    icon: RcIcon? = null,
    trailingIcon: RcIcon? = null,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String? = null,
) = RcButton(
    label,
    onClick,
    modifier.fillMaxWidth(),
    variant,
    RcButtonSize.Large,
    icon,
    trailingIcon,
    enabled = enabled,
    loading = loading,
    loadingLabel = loadingLabel,
)

/** Null until the picture is there, and when there is none: the initials stand in its place. */
@Composable
internal fun rememberPicture(url: String?): Painter? {
    if (url == null) return null
    val painter = rememberAsyncImagePainter(url)
    val state by produceState<AsyncImagePainter.State>(AsyncImagePainter.State.Empty, painter) { painter.state.collect { value = it } }
    return painter.takeIf { state is AsyncImagePainter.State.Success }
}

/** Decoration: the name stands beside it. */
@Composable
internal fun PersonAvatar(person: Person, modifier: Modifier = Modifier, size: Dp = RcSize.avatarS) = RcAvatarView(
    person.displayName,
    modifier.clearAndSetSemantics {},
    size,
    seed = person.ref ?: person.displayName,
    picture = rememberPicture(person.avatarUrl),
)

/** A few faces, one over the edge of the next. */
@Composable
internal fun FaceRow(people: List<Person>, modifier: Modifier = Modifier) {
    if (people.isEmpty()) return
    Row(modifier.clearAndSetSemantics {}, Arrangement.spacedBy(-RcSpacing.s8)) {
        for (person in people.take(5)) {
            Box(Modifier.background(RcTheme.colors.surface, CircleShape).border(RcStroke.rule, RcTheme.colors.surface, CircleShape)) {
                PersonAvatar(person, size = RcSize.avatarXS)
            }
        }
    }
}

/** "LIVE", "LOBBY", "FINISHED" */
@Composable
internal fun PhaseTag(phase: TournamentPhase, modifier: Modifier = Modifier) = RcTag(
    ArenaCopy.pill(phase),
    modifier,
    when (phase) {
        TournamentPhase.Live, TournamentPhase.Finishing -> RcTone.Good
        TournamentPhase.Lobby -> RcTone.Warn
        TournamentPhase.Cancelled -> RcTone.Bad
        TournamentPhase.Upcoming, TournamentPhase.Finished, TournamentPhase.Unknown -> RcTone.Neutral
    },
)

/** "YOU’RE IN", with a lock when the arena is by invitation. */
@Composable
internal fun MineTag(visibility: TournamentVisibility, modifier: Modifier = Modifier) {
    val isInvite = visibility == TournamentVisibility.Invite
    Row(
        modifier.clearAndSetSemantics { contentDescription = if (isInvite) "You’re in, by invitation" else "You’re in" },
        Arrangement.spacedBy(RcSpacing.s4),
        Alignment.CenterVertically,
    ) {
        if (isInvite) RcIconImage(RcIcon.PrivateTournament, size = RcSize.iconTag, tint = RcTheme.colors.good)
        RcText("You’re in", RcTextRole.Tag, color = RcTheme.colors.good)
    }
}

/** A green dot and "LIVE"; grey while the app is reconnecting. */
@Composable
internal fun LiveMark(isLive: Boolean, modifier: Modifier = Modifier) {
    val color = if (isLive) RcTheme.colors.good else RcTheme.colors.textSoft
    Row(
        modifier.clearAndSetSemantics { contentDescription = if (isLive) "Live" else "Reconnecting" },
        Arrangement.spacedBy(RcSpacing.s6),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.size(RcSpacing.s6).background(color, CircleShape))
        RcText("Live", RcTextRole.Tag, color = color)
    }
}

/** Names and values beside each other in lines that wrap, like the web's lobby. */
@Composable
internal fun FactLine(facts: List<Pair<String, String>>, modifier: Modifier = Modifier) = FlowRow(
    modifier.fillMaxWidth(),
    Arrangement.spacedBy(RcSpacing.s16),
    Arrangement.spacedBy(RcSpacing.s8),
) {
    for ((name, value) in facts) {
        Row(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(RcSpacing.s6)) {
            RcOverline(name, Modifier.alignByBaseline(), heading = false)
            RcText(value, RcTextRole.ButtonSecondary, Modifier.alignByBaseline(), color = RcTheme.colors.text)
        }
    }
}

/** Beside each other; below each other when the text is very large. The first part takes the free width. */
@Composable
internal fun WordsAnd(modifier: Modifier = Modifier, end: @Composable () -> Unit, words: @Composable (Modifier) -> Unit) {
    if (isLargeText()) {
        Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8)) {
            words(Modifier.fillMaxWidth())
            end()
        }
    } else {
        Row(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12), Alignment.CenterVertically) {
            words(Modifier.weight(1f))
            end()
        }
    }
}

/** A screen that did not load, with a way to try again. [what]: "the tournament" */
@Composable
internal fun LoadFailed(error: ApiError, what: String, onRetry: () -> Unit) {
    val failure = LoadFailure.of(error, what)
    CenteredState {
        RcLoadFailure(failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, onRetry = onRetry)
    }
}

/** An arena nobody can open with this link. */
@Composable
internal fun ArenaMissing(isInvite: Boolean) {
    val navigator = LocalNavigator.current
    CenteredState(Modifier.testTag("arena-missing")) {
        RcEmptyState(
            if (isInvite) "This Invite Doesn’t Lead Anywhere" else "Tournament Not Found",
            if (isInvite) {
                "The tournament may have been cancelled, or the link was cut short. Ask the person who sent it for a fresh one."
            } else {
                "It doesn’t exist, was cancelled, or is by invitation. If you were invited, open the link you were sent."
            },
            art = RcArt.EmptyTournaments,
            icon = RcIcon.Tournaments,
            action = RcAction("Browse Tournaments", onClick = { navigator.replace(AppRoute.Tournaments()) }),
            link = RcAction("Play a Game", onClick = { navigator.push(AppRoute.Play()) }),
        )
    }
}

/** An empty or an error state in the middle of its place, or scrolling when it is higher. */
@Composable
internal fun CenteredState(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.fillMaxSize().background(RcTheme.colors.bg), Alignment.Center) {
        Box(Modifier.verticalScroll(rememberScrollState()).widthIn(max = 560.dp).fillMaxWidth(), Alignment.Center) { content() }
    }
}

/** What TalkBack says when something changes without a tap. It draws nothing. */
@Composable
internal fun Announcement(text: String?) {
    if (text.isNullOrEmpty()) return
    Box(
        Modifier.size(1.dp).semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = text
        },
    )
}
