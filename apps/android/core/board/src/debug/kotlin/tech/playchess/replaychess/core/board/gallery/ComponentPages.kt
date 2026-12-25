package tech.playchess.replaychess.core.board.gallery

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.chart.RcBarRow
import tech.playchess.replaychess.core.designsystem.chart.RcEvalGraph
import tech.playchess.replaychess.core.designsystem.chart.RcGraphTick
import tech.playchess.replaychess.core.designsystem.chart.RcRatingChart
import tech.playchess.replaychess.core.designsystem.chart.RcRatingPoint
import tech.playchess.replaychess.core.designsystem.component.RcAccountButton
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBarPart
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcChipGrid
import tech.playchess.replaychess.core.designsystem.component.RcChipGroup
import tech.playchess.replaychess.core.designsystem.component.RcCodeField
import tech.playchess.replaychess.core.designsystem.component.RcComposer
import tech.playchess.replaychess.core.designsystem.component.RcCountBadge
import tech.playchess.replaychess.core.designsystem.component.RcCountdown
import tech.playchess.replaychess.core.designsystem.component.RcDialogCard
import tech.playchess.replaychess.core.designsystem.component.RcDisclosure
import tech.playchess.replaychess.core.designsystem.component.RcDots
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcEndBadgeView
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcInfoButton
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcLink
import tech.playchess.replaychess.core.designsystem.component.RcMenu
import tech.playchess.replaychess.core.designsystem.component.RcMenuCard
import tech.playchess.replaychess.core.designsystem.component.RcMenuItem
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingFrame
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingTitle
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcPasswordField
import tech.playchess.replaychess.core.designsystem.component.RcPlanCard
import tech.playchess.replaychess.core.designsystem.component.RcPlanTable
import tech.playchess.replaychess.core.designsystem.component.RcPlanToggle
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcRadioCard
import tech.playchess.replaychess.core.designsystem.component.RcRadioGroup
import tech.playchess.replaychess.core.designsystem.component.RcRemovableChip
import tech.playchess.replaychess.core.designsystem.component.RcRenewCard
import tech.playchess.replaychess.core.designsystem.component.RcRenewRow
import tech.playchess.replaychess.core.designsystem.component.RcResultBar
import tech.playchess.replaychess.core.designsystem.component.RcRing
import tech.playchess.replaychess.core.designsystem.component.RcRouteProgress
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetFrame
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcSlider
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcSquaresSwatch
import tech.playchess.replaychess.core.designsystem.component.RcStackedBar
import tech.playchess.replaychess.core.designsystem.component.RcStars
import tech.playchess.replaychess.core.designsystem.component.RcStatGrid
import tech.playchess.replaychess.core.designsystem.component.RcStepper
import tech.playchess.replaychess.core.designsystem.component.RcSubNav
import tech.playchess.replaychess.core.designsystem.component.RcSwatchCard
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcTabBar
import tech.playchess.replaychess.core.designsystem.component.RcTabItem
import tech.playchess.replaychess.core.designsystem.component.RcTabStyle
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.RcTick
import tech.playchess.replaychess.core.designsystem.component.RcToastCard
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.RcValueRow
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTheme
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcEndBadge
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.sin

@Composable
internal fun TypePage() = Part("Styles", gap = 10) {
    RcTextRole.entries.forEach { role -> RcText("${role.name} 1184 Nf3", role, maxLines = 1) }
}

@Composable
internal fun ButtonsPage() {
    RcButtonVariant.entries.forEach { variant ->
        Part(variant.name) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RcButtonSize.entries.forEach { RcButton("Play Now", {}, variant = variant, size = it) }
                RcButton("Rematch", {}, variant = variant, icon = RcIcon.Rematch)
                RcButton("Continue", {}, variant = variant, trailingIcon = RcIcon.Forward)
                RcButton("Disabled", {}, variant = variant, enabled = false)
                RcButton("Save", {}, variant = variant, loading = true, loadingLabel = "Saving…")
                if (variant == RcButtonVariant.Secondary || variant == RcButtonVariant.Control) RcButton("On", {}, variant = variant, on = true)
            }
        }
    }
    Part("Full width") {
        RcButton("Start Free Trial", {}, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
        RcButtonPair(
            first = { RcButton("Decline", {}, it, variant = RcButtonVariant.Secondary) },
            second = { RcButton("Accept", {}, it) },
        )
    }
    Part("Icon buttons and links") {
        RcIconButtonVariant.entries.forEach { variant ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                RcIconButton(RcIcon.Share, "Share", variant = variant) {}
                RcIconButton(RcIcon.Close, "Close", variant = variant, small = true) {}
                RcIconButton(RcIcon.FlipBoard, "Flip board", variant = variant, enabled = false) {}
                RcIconButton(RcIcon.SoundOn, "Sound", variant = variant, on = true) {}
                RcIconButton(RcIcon.Reload, "Reload", variant = variant, loading = true) {}
            }
        }
        RcLink("Forgot password?", {})
    }
}

private val Speeds = listOf("Bullet", "Blitz", "Rapid", "Classical").map { RcOption(it, it) }

@Composable
internal fun ChoicesPage() {
    var speed by remember { mutableStateOf("Blitz") }
    var time by remember { mutableStateOf("5+3") }
    var tab by remember { mutableStateOf("Overview") }
    Part("Segmented control") {
        RcSegmented(Speeds.take(3), speed, { speed = it }, "Speed")
        RcSegmented(listOf(RcOption("w", "White"), RcOption("r", "Random"), RcOption("b", "Black")), "r", {}, "Side", fill = false)
    }
    Part("Chips") {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            RcChip("Attack", true, {})
            RcChip("Defend", false, {})
            RcChip("Filter", false, {}, icon = RcIcon.Filter)
            RcChip("Not yet", false, {}, enabled = false)
            RcRemovableChip("Sicilian", {})
        }
        RcChipGroup(Speeds, speed, { speed = it }, "Speed")
        RcChipGrid(listOf("1+0", "3+2", "5+3", "10+0", "15+10", "30+0").map { RcOption(it, it) }, time, { time = it }, "Time", columns = 3)
    }
    val tabs = listOf("Overview", "Games", "Rating", "Achievements").map { RcOption(it, it) }
    Part("Tabs", edgeToEdge = true) {
        RcTabs(tabs, tab, { tab = it })
        RcTabs(tabs.take(3), "Games", {}, style = RcTabStyle.Overline)
        RcSubNav(tabs, tab, { tab = it })
    }
}

@Composable
internal fun TagsPage() {
    RcTagStyle.entries.forEach { style ->
        Part("Tag ${style.name}") {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RcTone.entries.forEach { RcTag(if (style == RcTagStyle.Metric) "Accuracy 84" else it.name, tone = it, style = style) }
                RcTag("Due", style = style, icon = RcIcon.TimeLeft)
            }
        }
    }
    Part("Counts and connection") {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            listOf(1, 9, 12, 128).forEach { RcCountBadge(it) }
            RcOfflineChip(online = false)
        }
    }
    listOf(RcBoardTokens.badgeStrip, RcBoardTokens.badgeList, RcBoardTokens.badgeTable, 44f).forEach { size ->
        Part("Move grades, ${size.toInt()}") {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RcMoveGrade.entries.forEach { RcGradeBadge(it, size = size.dp) }
            }
        }
    }
    Part("End of the game") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RcEndBadge.entries.forEach {
                RcEndBadgeView(it, true, size = 36.dp)
                RcEndBadgeView(it, false, size = 36.dp)
            }
        }
    }
}

@Composable
internal fun CardsPage() {
    var open by remember { mutableStateOf(true) }
    RcPageHeader("Your games", overline = "Review", subtitle = "Every game you played, ready to learn from.", info = { RcInfoButton("Your games", "Games from ReplayChess and from your linked accounts.") })
    Part("Cards") {
        RcCard(padding = 0.dp) {
            RcCardHeader("Mistake Bank") { RcTag("12 due", tone = RcTone.Warn) }
            RcText("Practise the moves that cost you games.", RcTextRole.Body, Modifier.padding(16.dp))
        }
        RcCard(onClick = {}) { RcText("A card that opens something", RcTextRole.Body) }
        RcStatGrid(tiles = listOf("84%" to "Accuracy", "12" to "Solved", "3" to "To repeat"))
    }
    Part("Rows", edgeToEdge = true, gap = 0) {
        RcHubRow("Play Online", {}, subtitle = "A rated game against someone your level", icon = RcIcon.Online)
        RcHubRow("Play a Bot", {}, icon = RcIcon.Players, trailing = { RcTag("New", tone = RcTone.Good) })
        RcHubRow("Not available", {}, subtitle = "Finish your current game first", icon = RcIcon.PrivateTournament, enabled = false, last = true)
        RcSettingsRow("Board", {}, icon = RcIcon.SettingsBoard, value = "Graphite")
        RcSettingsRow("Sounds", {}, icon = RcIcon.SettingsSounds, note = "Moves, captures and the clock")
        RcSettingsRow("Delete Account", {}, destructive = true, last = true)
    }
    Part("Values", gap = 0) {
        RcValueRow("Plan", "Yearly")
        RcValueRow("Renews on", "14 March 2027")
        RcValueRow("A long label that needs two lines", "Queen's Gambit Declined, Exchange Variation", last = true)
    }
    Part("Disclosure") { RcDisclosure("How ratings work", open, { open = it }) { RcText("Your rating goes up when you win.", RcTextRole.Body) } }
}

@Composable
internal fun InputsPage() {
    var select by remember { mutableStateOf<String?>("Blitz") }
    var count by remember { mutableIntStateOf(10) }
    var level by remember { mutableFloatStateOf(1400f) }
    Part("Fields", gap = 16) {
        RcField("Username", hint = "3 to 20 letters, digits or _") { RcTextField(rememberTextFieldState(), "Username", placeholder = "knightowl_88", kind = RcInputKind.Username) }
        RcField("Email") { RcTextField(rememberTextFieldState("knightowl@example.com"), "Email", kind = RcInputKind.Email, leading = RcIcon.Mail) }
        RcField("Username", error = "This name is taken") { RcTextField(rememberTextFieldState("morphy"), "Username", error = "This name is taken") }
        RcField("Password") { RcPasswordField(rememberTextFieldState("secret-word"), "Password") }
        RcField("Off") { RcTextField(rememberTextFieldState("Cannot be changed"), "Off", enabled = false) }
        RcSearchField(rememberTextFieldState(), "Search openings")
        RcCodeField(rememberTextFieldState("4821"), "Code")
        RcField("Speed") { RcSelect(Speeds, select, { select = it }, "Speed") }
        RcField("Colour") { RcSelect(Speeds, null, {}, "Colour") }
    }
    Part("Composer") {
        RcComposer(rememberTextFieldState(), "Ask the coach", {})
        RcComposer(rememberTextFieldState("Why was Nxe5 a mistake here? I thought the knight was safe on e5 because of the pin."), "Ask the coach", {})
        RcComposer(rememberTextFieldState(), "Ask the coach", {}, answering = true)
    }
    Part("Stepper and sliders", gap = 20) {
        RcStepper(count, { count = it }, 5..30, "Puzzles a day", step = 5)
        RcSlider(level, { level = it }, 800f..2200f, "Strength", step = 100f, ticks = listOf(800, 1200, 1600, 2000).map { RcTick(it.toFloat(), "$it") })
        RcSlider(0.4f, {}, 0f..1f, "Off", enabled = false)
    }
}

@Composable
internal fun TogglesPage() {
    var on by remember { mutableStateOf(true) }
    var choice by remember { mutableIntStateOf(0) }
    Part("Switches", edgeToEdge = true, gap = 0) {
        RcSwitchRow("Show legal moves", on, { on = it }, note = "Dots on the squares a piece can go to")
        RcSwitchRow("Always queen", !on, { on = !it })
        RcSwitchRow("Off and disabled", false, {}, enabled = false)
        RcSwitchRow("On and disabled", true, {}, enabled = false, last = true)
    }
    Part("Checkboxes") {
        RcCheckbox("Blitz", on, { on = it })
        RcCheckbox("All speeds", ToggleableState.Indeterminate, {}, note = "2 of 4 chosen")
        RcCheckbox("Disabled", checked = true, onChange = {}, enabled = false)
    }
    Part("Radio cards") {
        RcRadioGroup("Goal") {
            RcRadioCard("Stop blundering", choice == 0, { choice = 0 }, note = "Drills from your own mistakes")
            RcRadioCard("Learn openings", choice == 1, { choice = 1 })
            RcRadioCard("Not available", false, {}, enabled = false)
        }
    }
    Part("Swatches") {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            RcBoardTheme.entries.take(2).forEach { theme ->
                RcSwatchCard(theme.label, choice == theme.ordinal, { choice = theme.ordinal }, Modifier.weight(1f)) {
                    RcSquaresSwatch(theme.lightSquare.centre, theme.darkSquare.centre)
                }
            }
        }
    }
}

private fun menuItems() = listOf(
    RcMenuItem("Flip board", RcIcon.FlipBoard) {},
    RcMenuItem("Sound", RcIcon.SoundOn, checked = true) {},
    RcMenuItem("Coordinates", RcIcon.SettingsBoard, checked = false) {},
    RcMenuItem("Take back", RcIcon.TakeBack, enabled = false) {},
    RcMenuItem("Resign", RcIcon.Resign, destructive = true, startsGroup = true) {},
)

@Composable
internal fun OverlaysPage() {
    var sheet by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    Part("Open them") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            RcButton("Sheet", { sheet = true }, variant = RcButtonVariant.Secondary)
            Box {
                RcButton("Menu", { menu = true }, variant = RcButtonVariant.Secondary)
                RcMenu(menu, { menu = false }, menuItems())
            }
            RcInfoButton("Weakness Profile", "It looks at your last 30 games and shows which kinds of moves cost you the most.")
        }
    }
    Part("Dialog", gap = 16) {
        RcDialogCard("Resign the game?", "Your opponent wins and your rating changes.", "Resign", {}, destructive = true)
        RcDialogCard("Leave this lesson?", "Your progress is saved.", "Leave", {}, loading = true)
    }
    Part("Menu") { RcMenuCard(menuItems()) }
    Part("Sheet", edgeToEdge = true) {
        RcSheetFrame("New game", {}, footer = { RcButton("Start", {}, Modifier.fillMaxWidth(), size = RcButtonSize.Large) }) {
            RcText("Choose a time control.", RcTextRole.Body)
            RcSegmented(Speeds.take(3), "Blitz", {}, "Speed")
        }
    }
    if (sheet) {
        RcSheet({ sheet = false }, title = "Filters", footer = { RcButton("Show 24 games", { sheet = false }, Modifier.fillMaxWidth(), size = RcButtonSize.Large) }) {
            RcChipGroup(Speeds, "Blitz", {}, "Speed")
            RcCheckbox("Only games I lost", checked = true, onChange = {})
        }
    }
}

@Composable
internal fun MessagesPage() {
    Part("Toasts") {
        RcToastKind.entries.forEach { kind ->
            RcToastCard(RcToast("The link is on your clipboard", kind = kind), timeLeft = { 0.6f })
        }
        RcToastCard(RcToast("The game could not be saved. Check your connection and try again.", kind = RcToastKind.Error, actionLabel = "Retry"))
    }
    Part("Banners", edgeToEdge = true) {
        RcBannerTone.entries.forEach { RcBanner("Your trial ends in 2 days", tone = it, actionLabel = if (it == RcBannerTone.Warn) "See Plans" else null, onClose = {}) }
    }
    Part("Notes") { RcBannerTone.entries.forEach { RcNote("Reviews need a connection.", tone = it, title = "You are offline") } }
}

@Composable
internal fun StatesPage() {
    RcRouteProgress(Modifier.fillMaxWidth())
    Part("Empty page") { RcEmptyState("No games yet", "Play a game or link an account and it shows up here.", art = RcArt.EmptyGames, action = RcAction("Play a Game") {}, link = RcAction("Link an Account") {}) }
    Part("Empty card") { RcEmptyCard("Nothing is due", "Come back tomorrow for the next set.", icon = RcIcon.MistakeBank, action = RcAction("Practise Anyway") {}) }
    Part("Error") { RcErrorState("Something went wrong", "It is on our side. Try again in a moment.", action = RcAction("Try Again", RcIcon.Retry) {}, link = RcAction("Contact Us") {}) }
    Part("Loading") {
        RcSkeletonRegion {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                RcSkeletonRow()
                RcSkeletonText()
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            RcSpinner()
            RcSpinner(size = 24.dp)
            RcText("Loading…", RcTextRole.Ui)
        }
        RcProgressBar(0.62f, "Importing games")
        RcStackedBar(listOf(RcBarPart(6f, RcTheme.colors.good), RcBarPart(3f, RcTheme.colors.warn), RcBarPart(1f, RcTheme.colors.bad)), "Moves")
        RcResultBar(24, 6, 18)
        RcDots(2, 5, "2 of 5 correct")
    }
}

@Composable
internal fun BarsPage() {
    val tabs = listOf(
        RcTabItem(0, "Home", RcIcon.TabHome),
        RcTabItem(1, "Play", RcIcon.TabPlay),
        RcTabItem(2, "Train", RcIcon.TabTrain, dot = true),
        RcTabItem(3, "Learn", RcIcon.TabLearn),
        RcTabItem(4, "Review", RcIcon.TabReview),
    )
    var tab by remember { mutableIntStateOf(0) }
    Part("Top bar", edgeToEdge = true) {
        RcTopBar(leading = { RcText("ReplayChess", RcTextRole.Wordmark, Modifier.padding(start = 16.dp)) }, trailing = { RcAccountButton("knightowl_88", {}) })
        RcTopBar(title = "Blitz 5+3 · Rated", leading = { RcBackButton("Play", {}) }, trailing = { RcIconButton(RcIcon.More, "More") {} })
        RcTopBar(title = "A very long opening name that does not fit in here", leading = { RcBackButton("Learn", {}) })
    }
    Part("Tab bar", edgeToEdge = true) { RcTabBar(tabs, tab, { tab = it }) }
    Part("Actions at the bottom", edgeToEdge = true) {
        RcBottomActions(insets = false) { RcButton("Start Lesson", {}, Modifier.fillMaxWidth(), size = RcButtonSize.Large) }
    }
    Part("Avatars") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            RcAvatarView("knightowl_88", size = RcSize.avatarXL)
            RcAvatarView("Paul Morphy", size = RcSize.avatarL)
            RcAvatarView("martin_k", size = RcSize.avatarM)
            RcAvatarView("tal_fan_77")
            RcAvatarView("Coach", style = RcAvatarStyle.Ink)
            RcAvatarView("Bot", style = RcAvatarStyle.Neutral)
        }
    }
    Part("Onboarding", edgeToEdge = true) {
        Box(Modifier.fillMaxWidth().height(520.dp)) {
            RcOnboardingFrame("Welcome", step = 2, onBack = {}, footer = { RcButton("Continue", {}, Modifier.fillMaxWidth(), size = RcButtonSize.Large) }) {
                RcOnboardingTitle("What do you want to work on?", body = "You can change this later.")
            }
        }
    }
}

@Composable
internal fun MembershipPage() {
    var period by remember { mutableStateOf("year") }
    Part("Plan") {
        RcPlanToggle(listOf(RcOption("year", "Yearly", detail = "Save 40%"), RcOption("month", "Monthly")), period, { period = it })
        // Prices come from the store. These are what the store of the emulator might say.
        RcPlanCard(
            "Member",
            "$59.99",
            "a year",
            listOf("Reviews with the coach", "Your Mistake Bank", "Every lesson and legend"),
            note = "7 days free",
            billing = "Billed yearly. Cancel anytime.",
        ) { RcButton("Start Free Trial", {}, Modifier.fillMaxWidth(), size = RcButtonSize.Large) }
        RcPlanTable(listOf("Today" to "Full access starts", "Day 5" to "We remind you", "Day 7" to "The plan starts"))
    }
    Part("Renew") {
        RcRenewCard(
            "Your membership ended",
            "Your games and your progress are still here.",
            "Renew",
            {},
            listOf(RcRenewRow("Restore Purchases", RcIcon.Reload) {}, RcRenewRow("Sign Out", RcIcon.SignOut) {}),
            terms = "Renews yearly until you cancel.",
        )
    }
}

@Composable
internal fun ChartsPage() {
    val shares = remember { List(61) { 50f + 35f * sin(it / 7f) * (it / 60f) } }
    var ply by remember { mutableIntStateOf(27) }
    val day = 86_400_000L
    val points = remember { listOf(1180, 1192, 1174, 1201, 1226, 1210, 1244, 1262, 1251, 1284).mapIndexed { index, rating -> RcRatingPoint(index * 3 * day, rating) } }
    Part("Rating") {
        RcCard { RcRatingChart(points, "Blitz rating, from 1180 to 1284") }
        RcCard { RcRatingChart(points.take(1), "One game") }
        RcCard { RcRatingChart(emptyList(), "No games") }
    }
    Part("Evaluation") {
        RcEvalGraph(
            shares,
            60,
            listOf(RcGraphTick(14, RcMoveGrade.Inaccuracy), RcGraphTick(27, RcMoveGrade.Blunder), RcGraphTick(41, RcMoveGrade.Mistake)),
            { ply = it },
            currentPly = ply,
        )
    }
    Part("Bars") {
        RcBarRow("Forks", 0.72f, "72%", mark = 0.5f, markText = "Your level")
        RcBarRow("Endgames", 0.31f, "31%", color = RcTheme.colors.bad)
    }
    Part("Countdowns") {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            RcCountdown(rememberDeadline(30_000), 30_000)
            RcCountdown(rememberDeadline(6_000), 6_000, size = 40.dp, digits = RcTextRole.StatNumber)
            RcCountdown(rememberDeadline(24_000), 24_000, size = RcSize.ringChip, color = RcTheme.colors.warn, digits = RcTextRole.Rating)
            RcRing({ 0.4f }, size = 24.dp)
        }
    }
    Part("Stars") {
        (0..3).forEach { RcStars(it) }
        RcStars(2, size = 44.dp, animate = true)
    }
    Part("Colours") {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val colors = RcTheme.colors
            listOf(colors.bg, colors.surface, colors.fill, colors.border, colors.borderStrong, colors.textSoft, colors.text, colors.accent, colors.good, colors.warn, colors.bad)
                .forEach { Swatch(it) }
        }
    }
}

@Composable
private fun Swatch(color: Color) {
    Box(Modifier.size(32.dp).background(RcTheme.colors.text).padding(1.dp).background(color))
}
