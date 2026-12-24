package tech.playchess.replaychess.core.board.gallery

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** Every component and state of the design system and the board: `--es rc_route /dev/gallery/board` opens one page. */
class GalleryActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val start = GalleryPage.entries.firstOrNull { it.key == intent.getStringExtra(SECTION) }
        setContent { RcTheme { Gallery(start) } }
    }

    companion object {
        private const val SECTION = "section"
        private const val ROUTE = "/dev/gallery"

        /** Opens the page of "/dev/gallery/board". False: the route belongs to the app. */
        fun open(context: Context, route: String): Boolean {
            if (route != ROUTE && !route.startsWith("$ROUTE/")) return false
            val page = route.removePrefix(ROUTE).removePrefix("/")
            context.startActivity(Intent(context, GalleryActivity::class.java).putExtra(SECTION, page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return true
        }
    }
}

internal enum class GalleryPage(val key: String, val title: String, val content: @Composable ColumnScope.() -> Unit) {
    Type("type", "Type", { TypePage() }),
    Buttons("buttons", "Buttons", { ButtonsPage() }),
    Choices("choices", "Chips, segments, tabs", { ChoicesPage() }),
    Tags("tags", "Tags and badges", { TagsPage() }),
    Cards("cards", "Cards and rows", { CardsPage() }),
    Inputs("inputs", "Inputs", { InputsPage() }),
    Toggles("toggles", "Toggles", { TogglesPage() }),
    Overlays("overlays", "Sheets, dialogs, menus", { OverlaysPage() }),
    Messages("messages", "Toasts and banners", { MessagesPage() }),
    States("states", "Empty, error, loading", { StatesPage() }),
    Bars("bars", "Bars", { BarsPage() }),
    Membership("membership", "Membership", { MembershipPage() }),
    Charts("charts", "Charts, rings, stars", { ChartsPage() }),
    Board("board", "Board to play on", { BoardPage() }),
    BoardStates("board-states", "Board states", { BoardStatesPage() }),
    BoardThemes("board-themes", "Board themes", { BoardThemesPage() }),
    MiniBoards("mini-boards", "Small boards", { MiniBoardsPage() }),
    Game("game", "Player bars and clocks", { GamePage() }),
    Zones("zones", "Zones, offers, results", { ZonesPage() }),
    Moves("moves", "Moves, eval, controls", { MovesPage() }),
}

@Composable
private fun Gallery(start: GalleryPage?) {
    var page by remember { mutableStateOf(start) }
    BackHandler(enabled = page != null) { page = null }
    Column(Modifier.fillMaxSize().background(RcTheme.colors.bg).windowInsetsPadding(WindowInsets.safeDrawing)) {
        val open = page
        RcTopBar(title = open?.title ?: "Gallery", leading = { if (open != null) RcBackButton("Gallery", { page = null }) })
        // A new page starts at its top.
        key(open) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                if (open == null) {
                    GalleryPage.entries.forEach { RcSettingsRow(it.title, onClick = { page = it }) }
                } else {
                    open.content(this)
                    Spacer(Modifier.height(32.dp))
                }
            }
        }
    }
}

/** A heading and what belongs to it. */
@Composable
internal fun Part(title: String, edgeToEdge: Boolean = false, gap: Int = 12, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        RcOverline(title, Modifier.padding(horizontal = 16.dp))
        Column(
            Modifier.fillMaxWidth().padding(horizontal = if (edgeToEdge) 0.dp else 16.dp),
            verticalArrangement = Arrangement.spacedBy(gap.dp),
            content = content,
        )
    }
}
