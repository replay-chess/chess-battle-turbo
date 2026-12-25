package tech.playchess.replaychess.feature.auth.signin

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * The first screen of somebody who is signed out: what the app does, one position, the two ways in, and what can be seen
 * without an account (ruling R24).
 */
@Composable
internal fun WelcomePage(onShow: (AuthPage) -> Unit) = BoxWithConstraints(Modifier.fillMaxSize().semantics { paneTitle = "Welcome" }) {
    val height = maxHeight
    if (maxWidth > height && maxWidth >= WideFrom) {
        Row(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .heightIn(min = height)
                .navigationBarsPadding()
                .padding(horizontal = RcSpacing.s48, vertical = RcSpacing.s16),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s64, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.widthIn(max = RcSize.readableMaxWidth).weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s32)) {
                Headline()
                WaysIn(onShow)
                LookAround()
            }
            // The words below the board take about 80.
            Example(Modifier.widthIn(max = minOf(WideBoard, height - 120.dp)).weight(1f))
        }
    } else {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
                Column(
                    Modifier
                        .widthIn(max = Width)
                        .fillMaxWidth()
                        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s16),
                    verticalArrangement = Arrangement.spacedBy(RcSpacing.s24),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Headline()
                    // On a short phone the board gives way, so that the first look has everything.
                    Example(Modifier.widthIn(max = (height * BOARD_SHARE).coerceAtLeast(RcSize.minBoard)))
                    LookAround()
                }
            }
            RcBottomActions(maxWidth = Width) { WaysIn(onShow) }
        }
    }
}

private val WideFrom = 840.dp
private val WideBoard = 520.dp
private val Width: Dp = RcSize.readableMaxWidth + RcSpacing.screenMargin * 2
private const val BOARD_SHARE = 0.46f

@Composable
private fun Headline() = Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    Column(Modifier.semantics(mergeDescendants = true) { heading() }) {
        RcText("Stop Repeating", RcTextRole.Title, color = RcTheme.colors.text)
        RcText("The Same Mistakes", RcTextRole.Title, color = RcTheme.colors.textSoft)
    }
    RcText(
        "Your games, analysed. Your recurring mistakes, turned into daily puzzles.",
        RcTextRole.Body,
        color = RcTheme.colors.textSoft,
    )
}

@Composable
private fun Example(modifier: Modifier) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth().background(colors.surface).border(RcStroke.hairline, colors.border).padding(RcStroke.hairline)) {
        RcBoardPicture(
            ExampleBoard,
            "An example game, move 19. White to move; Black’s bishop on f5 is undefended.",
            Modifier.fillMaxWidth(),
        )
        Column(Modifier.padding(RcSpacing.s12), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText("What did you miss on move 19?", RcTextRole.ButtonAuth, color = colors.text)
            RcText("The coach asks before it explains, then saves it as a puzzle.", RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

/** Move 19 of the example game of our own site (`apps/web/app/(marketing)/_landing/content.ts`). */
private val ExampleBoard = BoardModel("r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19")

@Composable
private fun LookAround() = Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    val navigator = LocalNavigator.current
    RcOverline("Look Around First")
    RcCard(padding = 0.dp) {
        RcSettingsRow(
            "Legends",
            { navigator.push(AppRoute.Learn(LearnSection.Legends())) },
            icon = RcIcon.SettingsPieces,
            note = "Famous positions from famous games",
        )
        RcSettingsRow(
            "Openings",
            { navigator.push(AppRoute.Learn(LearnSection.Openings())) },
            icon = RcIcon.OpeningLines,
            note = "Every opening with its ideas",
        )
        RcSettingsRow(
            "Tournaments",
            { navigator.push(AppRoute.Tournaments()) },
            icon = RcIcon.Tournaments,
            note = "Arenas, live and coming up",
            last = true,
        )
    }
}

@Composable
private fun WaysIn(onShow: (AuthPage) -> Unit) = PairOfButtons(
    first = {
        RcButton("Create Account", { onShow(AuthPage.SignUp) }, it.testTag("welcome-signup"), size = RcButtonSize.Large)
    },
    second = {
        RcButton(
            "Sign In",
            { onShow(AuthPage.SignIn) },
            it.testTag("welcome-signin"),
            variant = RcButtonVariant.Secondary,
            size = RcButtonSize.Large,
        )
    },
)
