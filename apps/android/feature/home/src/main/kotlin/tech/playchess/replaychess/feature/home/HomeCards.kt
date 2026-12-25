package tech.playchess.replaychess.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.ContinueKind
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.HomeContinue
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.model.HomeGame
import tech.playchess.replaychess.core.data.model.HomeImport
import tech.playchess.replaychess.core.data.model.HomeStartHere
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The greeting and the pills. */
@Composable
internal fun HomeHeader(home: HomeData, online: Boolean, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcText(
            HomeText.greeting(home),
            RcTextRole.SectionSerif,
            Modifier.testTag("home-greeting").semantics { heading() },
            color = colors.text,
        )
        val pills = HomeText.pills(home)
        // A pill is one line, and large text needs more.
        val asText = LocalDensity.current.fontScale >= LARGE_TEXT
        if (asText && pills.isNotEmpty()) RcText(pills.joinToString(" · "), RcTextRole.Rating, color = colors.textSoft)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            if (!asText) pills.forEach { RcTag(it, style = RcTagStyle.Metric) }
            RcOfflineChip(online)
        }
    }
}

private const val LARGE_TEXT = 1.5f

/** An import that runs now. */
@Composable
internal fun ImportCard(row: HomeImport) {
    RcCard(Modifier.semantics(mergeDescendants = true) {}, padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s8) {
        RcOverline(HomeText.importTitle(row), color = RcTheme.colors.text, heading = false)
        val total = row.total ?: 0
        if (total > 0) RcProgressBar(row.imported.toFloat() / total, "Import")
        RcText(HomeText.importNote(row), RcTextRole.Caption, color = RcTheme.colors.textSoft)
    }
}

/** The two big cards: a board, beside the words when there is room. */
@Composable
private fun BoardCard(
    board: BoardModel,
    label: String,
    isWide: Boolean,
    onOpen: (() -> Unit)?,
    words: @Composable ColumnScope.() -> Unit,
) {
    val plain = LocalBoardStyle.current.copy(coordinates = BoardStyle.Coordinates.Off)
    val picture: @Composable (Modifier) -> Unit = { modifier ->
        CompositionLocalProvider(LocalBoardStyle provides plain) {
            Box(modifier.then(if (onOpen != null) Modifier.clickable(role = Role.Button, onClick = onOpen) else Modifier)) {
                RcBoardPicture(board, label, Modifier.fillMaxWidth(), BoardLook.Live)
            }
        }
    }
    RcCard(padding = RcSpacing.cardPaddingCompact) {
        if (isWide) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                picture(Modifier.weight(2f, fill = false).widthIn(max = 220.dp))
                Column(Modifier.weight(3f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8), content = words)
            }
        } else {
            // On a low window the board leaves room for the title below it.
            val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                picture(Modifier.align(Alignment.CenterHorizontally).widthIn(max = (window - 330.dp).coerceAtLeast(140.dp)))
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8), content = words)
            }
        }
    }
}

/** The title of the big card: 20, medium. */
@Composable
private fun CardTitle(text: String) = BasicText(
    text,
    Modifier.semantics { heading() },
    style = RcTheme.type.uiStrong.copy(fontSize = 20.sp, color = RcTheme.colors.text),
)

@Composable
internal fun ContinueCard(next: HomeContinue, isWide: Boolean, showsNote: Boolean, model: HomeViewModel) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    val open = {
        model.track("home_continue_clicked", "kind" to next.kind.key)
        navigator.push(AppRoute.Review(next.gameRef, source = "home"))
    }
    val isWorking = next.kind == ContinueKind.Analysing
    BoardCard(
        BoardModel(next.fen, next.orient, next.lastMove?.let { UciMove.parse(it.from + it.to) }),
        HomeText.boardLabel(next),
        isWide,
        onOpen = open.takeIf { !isWorking },
    ) {
        RcOverline("Continue · ${next.whenLabel}", heading = false)
        CardTitle(HomeText.title(next))
        RcText(HomeText.sentence(next), RcTextRole.Body, color = colors.textSoft)
        if (isWorking) {
            val share = HomeText.moves(next.analysis)?.let { (done, total) -> done.toFloat() / total } ?: 0f
            RcProgressBar(share, "Analysing your game", Modifier.padding(vertical = RcSpacing.s4))
        }
        RcButton(
            HomeText.button(next),
            open,
            Modifier.padding(top = RcSpacing.s4).testTag("home-continue"),
            trailingIcon = RcIcon.Forward,
            enabled = !isWorking,
        )
        if (showsNote) RcText("Every game you play is reviewed.", RcTextRole.Caption, color = colors.textSoft)
    }
}

@Composable
internal fun StartHereCard(start: HomeStartHere, offersImport: Boolean, isWide: Boolean, model: HomeViewModel) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    BoardCard(BoardModel(start.fen, start.orient), start.ariaLabel, isWide, onOpen = null) {
        RcOverline("Start here", heading = false)
        RcText(
            start.title,
            if (isWide) RcTextRole.CardSerif else RcTextRole.OnboardingTitle,
            Modifier.semantics { heading() },
            color = colors.text,
        )
        RcText(start.blurb, RcTextRole.Body, color = colors.textSoft)
        RcButton("Play the Opera Game", { navigator.open(start.href) }, Modifier.padding(top = RcSpacing.s4), icon = RcIcon.PlayMoves)
        if (offersImport) {
            RcButton(
                "Import My Chess.com Games",
                {
                    model.track("home_import_clicked", "surface" to "start_here")
                    navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected))
                },
                variant = RcButtonVariant.Secondary,
            )
        }
    }
}

/** The heading of a small card, with a number at the right. */
@Composable
private fun CardHead(title: String, note: String? = null) = Row(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalAlignment = Alignment.CenterVertically,
) {
    RcOverline(title, Modifier.weight(1f))
    if (note != null) RcText(note, RcTextRole.Rating, color = RcTheme.colors.text)
}

@Composable
internal fun BankCard(home: HomeData, model: HomeViewModel, start: (SessionStart) -> Unit) {
    val navigator = LocalNavigator.current
    val action = HomeText.bankAction(home)
    RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s12) {
        CardHead("Mistake Bank", "${home.bank.due} due")
        RcText(HomeText.bankLine(home), RcTextRole.Ui, color = RcTheme.colors.textSoft)
        if (home.bank.due > 0 && home.bank.thumbs.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                home.bank.thumbs.take(THUMBS).forEach { thumb ->
                    Box(
                        Modifier.clickable(role = Role.Button) { start(SessionStart.Cards(listOf(thumb.cardRef), SessionSource.Home)) },
                    ) { RcMiniBoard(thumb.fen, thumb.label, orientation = thumb.orient) }
                }
            }
        } else if (action == HomeText.BankAction.HowItWorks) {
            Row(Modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                repeat(THUMBS) { Spacer(Modifier.size(RcBoardTokens.miniDefault.dp).dashed(RcTheme.colors.borderDashed)) }
            }
        }
        RcButton(
            HomeText.bankButton(home),
            {
                model.track("home_bank_cta_clicked", "due" to home.bank.due)
                when (action) {
                    HomeText.BankAction.HowItWorks -> navigator.push(AppRoute.HowWeGrade)
                    HomeText.BankAction.Review -> start(SessionStart.Bank(source = SessionSource.Home))
                    HomeText.BankAction.Open -> navigator.push(AppRoute.MistakeBank())
                }
            },
            Modifier.fillMaxWidth().testTag("home-bank"),
            variant = RcButtonVariant.Secondary,
        )
    }
}

private const val THUMBS = 4

/** The place of something that is not there yet. */
private fun Modifier.dashed(color: Color): Modifier = drawBehind {
    val line = RcStroke.hairline.toPx()
    val dash = 4.dp.toPx()
    drawRect(
        color,
        Offset(line / 2, line / 2),
        Size(size.width - line, size.height - line),
        style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash))),
    )
}

@Composable
internal fun WeekCard(home: HomeData, showsNote: Boolean) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s8) {
        CardHead("This week")
        RcText(HomeText.weekLine(home.week), RcTextRole.UiStrong, color = colors.text)
        val note = HomeText.weekNote(home)
        if (showsNote && note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
        if (home.week.days.isNotEmpty()) WeekDots(home.week.days, home.week.aria)
        RcButton("See Profile", { navigator.push(AppRoute.Profile()) }, variant = RcButtonVariant.Text)
    }
}

/** Monday to Sunday, a full dot for a day with a game or a puzzle. */
@Composable
private fun WeekDots(days: List<Boolean>, description: String) {
    val colors = RcTheme.colors
    Row(
        Modifier.padding(top = RcSpacing.s4).clearAndSetSemantics { contentDescription = description },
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

@Composable
internal fun PlayCard() {
    val navigator = LocalNavigator.current
    val play = { tab: PlayTab, clock: ClockPreset? -> navigator.push(AppRoute.Play(PlaySetup(tab = tab, clock = clock, source = "home"))) }
    RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s8) {
        CardHead("Play")
        val fill = Modifier.fillMaxWidth()
        RcButton(
            "Quick Match · 5+3",
            { play(PlayTab.Online, ClockPreset.Blitz5Plus3) },
            fill.padding(top = RcSpacing.s4),
            RcButtonVariant.Secondary,
            icon = RcIcon.PlayMoves,
        )
        RcButton("Challenge a Friend", { play(PlayTab.Friend, null) }, fill, RcButtonVariant.Secondary)
        RcButton("Play a Bot", { play(PlayTab.Bot, null) }, fill, RcButtonVariant.Secondary)
    }
}

@Composable
internal fun RecentCard(games: List<HomeGame>) {
    val navigator = LocalNavigator.current
    RcCard(padding = 0.dp) {
        RcCardHeader("Recent games") {
            if (games.isNotEmpty()) RcButton("All Games", { navigator.push(AppRoute.Games()) }, variant = RcButtonVariant.Text)
        }
        if (games.isEmpty()) NoGames()
        games.forEachIndexed { index, game -> RecentRow(game, last = index == games.lastIndex) }
    }
}

@Composable
private fun NoGames() {
    val navigator = LocalNavigator.current
    Column(Modifier.padding(RcSpacing.cardPaddingCompact), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        listOf(RcOpacity.ghostRow1, RcOpacity.ghostRow2).forEach { strength ->
            Spacer(Modifier.fillMaxWidth().height(RcSpacing.s24).alpha(strength).dashed(RcTheme.colors.borderDashed))
        }
        RcText(
            "Your games appear here after you play or import them.",
            RcTextRole.Body,
            Modifier.padding(top = RcSpacing.s4),
            color = RcTheme.colors.text,
        )
        RcButton(
            "Import From Chess.com or Lichess",
            { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) },
            variant = RcButtonVariant.Text,
        )
    }
}

@Composable
private fun RecentRow(game: HomeGame, last: Boolean) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSwitch)
            .then(if (last) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
            .clickable(role = Role.Button) { navigator.push(AppRoute.Review(game.gameRef, source = "home")) }
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.widthIn(min = 48.dp)) {
            RcTag(
                HomeText.result(game.result),
                tone = when (game.result) {
                    GameResult.Win -> RcTone.Good
                    GameResult.Loss -> RcTone.Bad
                    else -> RcTone.Neutral
                },
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcText(game.opponent, RcTextRole.Button, Modifier.alignByBaseline(), color = colors.text)
                game.opponentRating?.let { RcText("($it)", RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft) }
            }
            RcText(HomeText.recentLine(game), RcTextRole.Caption, color = colors.textSoft)
        }
    }
}

@Composable
internal fun HomeSkeleton(isWide: Boolean) = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) {
        RcSkeleton(Modifier.size(260.dp, 28.dp))
        RcSkeleton(Modifier.size(120.dp, 28.dp))
        if (isWide) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                Column(Modifier.weight(1f)) { SkeletonBoardCard() }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) { SkeletonLists() }
            }
        } else {
            SkeletonBoardCard()
            SkeletonLists()
        }
    }
}

@Composable
private fun SkeletonBoardCard() = RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s12) {
    RcSkeletonBoard()
    RcSkeleton(Modifier.size(96.dp, 10.dp))
    RcSkeleton(Modifier.size(190.dp, 18.dp))
    RcSkeleton(Modifier.fillMaxWidth().height(12.dp))
    RcSkeleton(Modifier.size(150.dp, RcSize.button))
}

@Composable
private fun SkeletonLists() {
    RcCard(padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s12) {
        RcSkeleton(Modifier.size(140.dp, 10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            repeat(THUMBS) { RcSkeleton(Modifier.width(RcBoardTokens.miniDefault.dp).aspectRatio(1f)) }
        }
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.button))
    }
    RcCard(padding = 0.dp) { repeat(4) { RcSkeletonRow() } }
}
