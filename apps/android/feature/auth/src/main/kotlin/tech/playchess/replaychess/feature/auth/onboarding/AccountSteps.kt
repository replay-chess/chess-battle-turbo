package tech.playchess.replaychess.feature.auth.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.AccountLookup
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.LookupStatus
import tech.playchess.replaychess.core.data.model.ProviderGame
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ContactTopic
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingTitle
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.signin.AuthFlowViewModel
import tech.playchess.replaychess.feature.auth.signin.isLargeText
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

// Link (ON2)

@Composable
internal fun LinkStep(state: OnboardingState, model: OnboardingViewModel) {
    val focus = LocalFocusManager.current
    val isSearching = state.work == OnboardingWork.LookingUp
    val isSaving = state.work == OnboardingWork.Saving
    Step(
        OnboardingStep.Link,
        state,
        model,
        footer = {
            NextButton(
                "Continue",
                onClick = {
                    focus.clearFocus()
                    model.continueFromLink()
                },
                enabled = !state.isBusy || isSaving || isSearching,
                loading = isSaving || isSearching,
                loadingLabel = if (isSearching) "Looking up…" else "Continue",
            )
            SkipButton("Skip for Now", state, model::skipLinking)
        },
    ) {
        StepTitle(
            "Bring your games.",
            "We read your public games so the coach can start from how you really play. We never ask for your password.",
            RcArt.OnbLink,
        )
        ChessComCard(state, model)
        LichessCard(state, model)
        ImportFacts()
    }
}

@Composable
private fun ChessComCard(state: OnboardingState, model: OnboardingViewModel) = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s12) {
    SiteHead("Chess.com", "Public games only")
    val linked = state.linked(AccountProvider.ChessCom)
    if (linked != null) {
        LinkedNote(linked.username)
        return@RcCard
    }
    val focus = LocalFocusManager.current
    val requester = remember { FocusRequester() }
    if (state.asksForName) LaunchedEffect(Unit) { requester.requestFocus() }
    val isSearching = state.work == OnboardingWork.LookingUp
    RcField("Chess.com Username") {
        RcTextField(
            model.username,
            "Chess.com Username",
            Modifier.testTag("link-username").focusRequester(requester),
            placeholder = "magnus_42",
            kind = RcInputKind.Username,
            imeAction = ImeAction.Search,
            enabled = !isSearching,
            onSubmit = {
                focus.clearFocus()
                model.lookUp()
            },
        )
    }
    LookupAnswer(model.lookupOf(state), state.secondsLeft)
    RcButton(
        "Look Up Profile",
        onClick = {
            focus.clearFocus()
            model.lookUp()
        },
        Modifier.fillMaxWidth().testTag("link-lookup"),
        variant = RcButtonVariant.Secondary,
        enabled = state.lookup != Lookup.Limited && (!state.isBusy || isSearching),
        loading = isSearching,
        loadingLabel = "Looking up…",
    )
}

@Composable
private fun LookupAnswer(lookup: Lookup?, secondsLeft: Int) {
    val problem = Modifier.testTag("link-problem")
    when (lookup) {
        null -> Unit
        is Lookup.Found -> if (lookup.account.status == LookupStatus.Private) {
            StepNote("This profile is closed or its games are private, so we can’t import them. You can still continue and play here first.", problem)
        } else {
            StepNote(foundText(lookup.account), Modifier.testTag("link-found"), NoteKind.Good)
        }
        is Lookup.NotFound -> StepNote("We couldn’t find “${lookup.name}” on Chess.com. Check the spelling; usernames have no spaces.", problem)
        Lookup.Limited -> StepNote("Chess.com is limiting lookups right now. Try again in ${AuthFlowViewModel.clockText(secondsLeft)}.", problem)
        Lookup.LinkedElsewhere -> Column {
            StepNote(OnboardingViewModel.LINKED_ELSEWHERE, problem)
            ContactUs()
        }
        is Lookup.Problem -> StepNote(lookup.message, problem)
    }
}

@Composable
private fun ContactUs() {
    val navigator = LocalNavigator.current
    RcButton("Contact Us", { navigator.push(AppRoute.Contact(ContactTopic.Importing)) }, variant = RcButtonVariant.Text)
}

/** "Found knightowl_88 · Rapid 1240 · 312 rated games" */
private fun foundText(account: AccountLookup): AnnotatedString = buildAnnotatedString {
    append("Found ")
    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(account.shownName) }
    account.headline?.takeIf { account.totalRatedGames > 0 }?.let { append(" · ${it.timeClass.title} ${it.rating}") }
    append(if (account.totalRatedGames > 0) " · ${ratedGames(account.totalRatedGames)}" else " · no rated games yet")
}

private val AccountLookup.shownName: String get() = profile.displayUsername.ifEmpty { profile.username }

private fun number(count: Int) = String.format(Locale.US, "%,d", count)

private fun ratedGames(count: Int) = "${number(count)} rated ${if (count == 1) "game" else "games"}"

@Composable
private fun LichessCard(state: OnboardingState, model: OnboardingViewModel) = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.s12) {
    SiteHead("Lichess", null)
    val linked = state.linked(AccountProvider.Lichess)
    if (linked != null) {
        LinkedNote(linked.username)
        return@RcCard
    }
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val isWaiting = state.work == OnboardingWork.Lichess
    RcText("Opens Lichess to approve read-only access.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
    state.lichessProblem?.let { StepNote(it, Modifier.testTag("lichess-problem")) }
    RcButton(
        "Connect Lichess",
        onClick = {
            focus.clearFocus()
            model.connectLichess(context)
        },
        Modifier.fillMaxWidth().testTag("link-lichess"),
        variant = RcButtonVariant.Secondary,
        trailingIcon = RcIcon.ExternalLink,
        enabled = !state.isBusy || isWaiting,
        loading = isWaiting,
        loadingLabel = "Waiting for Lichess…",
    )
}

@Composable
private fun SiteHead(name: String, note: String?) = FlowRow(
    Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    RcText(name, RcTextRole.ButtonAuth, Modifier.semantics { heading() }, color = RcTheme.colors.text)
    if (note != null) RcText(note, RcTextRole.Caption, color = RcTheme.colors.textSoft)
}

@Composable
private fun LinkedNote(username: String) = StepNote(
    buildAnnotatedString {
        append("Linked as ")
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(username) }
    },
    kind = NoteKind.Good,
)

@Composable
private fun ImportFacts() = RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
    RcOverline("What we import")
    Fact("Your last 12 months of rated games, in the background")
    Fact("Ratings per time control, to pitch the coach at your level")
    Fact("New games every day, until you disconnect")
    Fact("Never your password, messages or friends", isNever = true)
    RcText("Disconnect any time in Settings · Connected accounts.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Fact(text: String, isNever: Boolean = false) {
    val color = if (isNever) RcTheme.colors.textSoft else RcTheme.colors.text
    Row(
        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        LineIcon { RcIconImage(if (isNever) RcIcon.Close else RcIcon.Selected, size = RcSize.iconControl, tint = color) }
        RcText(text, RcTextRole.Ui, Modifier.weight(1f), color = color)
    }
}

// Is this you? (ON3)

@Composable
internal fun ConfirmStep(state: OnboardingState, model: OnboardingViewModel) {
    val candidate = state.candidate
    val isLinking = state.work == OnboardingWork.Linking
    val isGoingOn = isLinking || state.work == OnboardingWork.Saving
    val isUnlinking = state.work == OnboardingWork.Unlinking
    Step(
        OnboardingStep.Confirm,
        state,
        model,
        footer = {
            NextButton(
                "That’s Me",
                model::thatsMe,
                enabled = candidate?.account != null && !isUnlinking,
                loading = isGoingOn,
                loadingLabel = if (isLinking) "Linking…" else "That’s Me",
            )
            RcButton(
                "Not Me",
                model::notMe,
                Modifier.fillMaxWidth().testTag("confirm-notme"),
                variant = RcButtonVariant.Secondary,
                size = RcButtonSize.Large,
                enabled = !state.isBusy || isUnlinking,
                loading = isUnlinking,
                loadingLabel = "Not Me",
            )
        },
    ) {
        // When the import starts depends on the plan that comes later; nobody is told of a trial that there may not be.
        RcOnboardingTitle(
            "Is this you?",
            body = if (state.isMember) {
                "Check the profile before we import. The import runs in the background."
            } else {
                "Check the profile before we import. The import starts with your membership and runs in the background."
            },
        )
        if (candidate != null) CandidateParts(candidate, state.secondsLeft, model)
    }
}

@Composable
private fun CandidateParts(candidate: Candidate, secondsLeft: Int, model: OnboardingViewModel) {
    val account = candidate.account
    candidate.problem?.let { problem ->
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcNote(
                if (secondsLeft > 0) "$problem Try again in ${AuthFlowViewModel.clockText(secondsLeft)}." else problem,
                Modifier.testTag("confirm-problem"),
                tone = RcBannerTone.Bad,
            )
            if (candidate.isLinkedElsewhere) ContactUs()
            if (account == null) {
                RcButton(
                    "Try Again", model::loadCandidate, variant = RcButtonVariant.Secondary, icon = RcIcon.Retry, enabled = secondsLeft == 0,
                )
            }
        }
    }
    if (account != null) {
        ProfileCard(candidate.provider, account, model.zone)
        RecentGames(candidate, model.time, model.zone)
    } else if (candidate.problem == null) {
        RcSkeletonRegion(label = "Loading the profile") {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                RcSkeleton(Modifier.fillMaxWidth().height(188.dp))
                RcSkeleton(Modifier.fillMaxWidth().height(190.dp))
            }
        }
    }
}

@Composable
private fun ProfileCard(provider: AccountProvider, account: AccountLookup, zone: ZoneId) {
    val colors = RcTheme.colors
    RcCard(Modifier.fillMaxWidth().testTag("confirm-profile"), gap = RcSpacing.s16) {
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) { },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcAvatarView(account.shownName, size = RcSize.touchTarget, style = RcAvatarStyle.Neutral)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
                    account.profile.title?.let { RcTag(it, tone = RcTone.Ink) }
                    RcText(account.shownName, RcTextRole.ButtonAuth, color = colors.text)
                }
                RcText(facts(provider, account, zone), RcTextRole.Ui, color = colors.textSoft)
            }
        }
        val pools = listOf(TimeClass.Rapid, TimeClass.Blitz, TimeClass.Bullet) +
            if (provider == AccountProvider.Lichess) TimeClass.Classical else TimeClass.Daily
        for (line in pools.chunked(if (isLargeText) 2 else pools.size)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                for (pool in line) Pool(pool.title, account.ratings.of(pool)?.rating?.toString() ?: "–", Modifier.weight(1f))
            }
        }
        if (account.totalRatedGames > 0) {
            Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { }, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcText("Rated games", RcTextRole.ButtonSecondary, Modifier.alignByBaseline().weight(1f), color = colors.textSoft)
                RcText(number(account.totalRatedGames), RcTextRole.Move, Modifier.alignByBaseline(), color = colors.text)
            }
        } else {
            RcText("No rated games yet. The coach will start from your first game here.", RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
private fun Pool(name: String, rating: String, modifier: Modifier) = Column(
    modifier.semantics(mergeDescendants = true) { },
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
) {
    RcText(rating, RcTextRole.ClockCompact, color = RcTheme.colors.text, maxLines = 1)
    RcText(name, RcTextRole.Tag, color = RcTheme.colors.textSoft)
}

/** "Chess.com · joined March 2021 · Portugal" */
private fun facts(provider: AccountProvider, account: AccountLookup, zone: ZoneId): String = listOfNotNull(
    provider.siteName,
    account.profile.joinedAt.isoMillis()?.let { "joined ${MONTH.format(Instant.ofEpochMilli(it).atZone(zone))}" },
    account.profile.countryCode?.let { Locale.Builder().setRegion(it).build().getDisplayCountry(Locale.UK) }?.takeIf(String::isNotEmpty),
).joinToString(" · ")

private val MONTH = DateTimeFormatter.ofPattern("LLLL yyyy", Locale.UK)

@Composable
private fun RecentGames(candidate: Candidate, now: Instant, zone: ZoneId) = RcCard(Modifier.fillMaxWidth(), padding = 0.dp) {
    RcCardHeader("Most recent games")
    when (val recent = candidate.recent) {
        Candidate.Recent.Loading -> RcSkeletonRegion(label = "Loading the last games") {
            Column(Modifier.padding(RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                repeat(ROWS) { RcSkeleton(Modifier.fillMaxWidth().height(28.dp)) }
            }
        }
        Candidate.Recent.Unavailable -> GamesLine("Couldn’t load recent games.")
        is Candidate.Recent.Games -> if (recent.games.isEmpty()) {
            GamesLine(if (candidate.account?.status == LookupStatus.Private) "Nothing to import yet." else "No recent rated games.")
        } else {
            recent.games.take(ROWS).forEachIndexed { index, game ->
                if (index > 0) RcDivider(color = RcTheme.colors.borderSubtle)
                GameRow(game, now, zone)
            }
        }
    }
}

private const val ROWS = 3

@Composable
private fun GamesLine(text: String) =
    RcText(text, RcTextRole.Ui, Modifier.fillMaxWidth().padding(RcSpacing.s16), color = RcTheme.colors.textSoft)

@Composable
private fun GameRow(game: ProviderGame, now: Instant, zone: ZoneId) {
    val colors = RcTheme.colors
    val (result, tone) = when (game.result) {
        GameResult.Win -> "Win" to RcTone.Good
        GameResult.Loss -> "Loss" to RcTone.Bad
        GameResult.Draw, GameResult.Unknown -> "Draw" to RcTone.Neutral
    }
    val isLarge = isLargeText
    val names = @Composable { modifier: Modifier ->
        Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(
                buildAnnotatedString {
                    append(game.opponentName)
                    game.opponentRating?.let { withStyle(SpanStyle(color = colors.textSoft)) { append(" ($it)") } }
                },
                RcTextRole.ButtonSecondary,
                color = colors.text,
                maxLines = if (isLarge) 2 else 1,
            )
            game.openingName?.let { RcText(it, RcTextRole.Caption, color = colors.textSoft, maxLines = if (isLarge) 2 else 1) }
        }
    }
    Column(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) { }
            .padding(horizontal = RcSpacing.s16, vertical = RcSpacing.sheetGap),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            // The names start at the same place, whatever the word is.
            RcTag(result, Modifier.widthIn(min = 44.dp), tone = tone)
            // With large letters the names have a line of their own.
            if (isLarge) Spacer(Modifier.weight(1f)) else names(Modifier.weight(1f))
            RcText(day(game.endedAt, now, zone), RcTextRole.Rating, color = colors.textSoft)
        }
        if (isLarge) names(Modifier.fillMaxWidth())
    }
}

/** "Today", "Yesterday", "12 Nov", "12 Nov 2025" */
internal fun day(at: String, now: Instant, zone: ZoneId): String {
    val date = at.isoMillis()?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() } ?: return ""
    val today: LocalDate = now.atZone(zone).toLocalDate()
    return when {
        ChronoUnit.DAYS.between(date, today) == 0L -> "Today"
        ChronoUnit.DAYS.between(date, today) == 1L -> "Yesterday"
        date.year == today.year -> SHORT_DAY.format(date)
        else -> LONG_DAY.format(date)
    }
}

private val SHORT_DAY = DateTimeFormatter.ofPattern("d MMM", Locale.UK)
private val LONG_DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.UK)
