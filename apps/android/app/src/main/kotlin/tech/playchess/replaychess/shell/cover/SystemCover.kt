package tech.playchess.replaychess.shell.cover

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.R
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.shell.RcBrandLockup
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.Cover
import tech.playchess.replaychess.shell.ShellState
import tech.playchess.replaychess.shell.ShellViewModel

/** One page over everything. Back leaves the app, because nothing below can be used. */
@Composable
internal fun SystemCover(cover: Cover, model: ShellViewModel, state: ShellState) {
    val activity = LocalActivity.current
    BackHandler { activity?.moveTaskToBack(true) }
    Box(
        Modifier
            .fillMaxSize()
            .background(RcTheme.colors.bg)
            // Nothing below may be touched.
            .pointerInput(Unit) {},
    ) {
        when (cover) {
            Cover.Launch -> LaunchPage()
            is Cover.Update -> UpdatePage(model.config, onStore = { model.openStore(cover.storeUrl) })
            is Cover.Maintenance -> MaintenancePage(cover.notice, state, onOpen = { model.passMaintenance(cover.notice, it) })
            is Cover.NoAccount -> NoAccountPage(cover.error, state.isOffline, model.isSigningOut, onSignOut = model::signOut)
        }
    }
}

/** The picture of the splash screen in the same place, and after a while a sign that something is going on. */
@Composable
private fun LaunchPage() {
    var isSlow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(SLOW_AFTER_MILLIS)
        isSlow = true
    }
    Box(Modifier.fillMaxSize().testTag("launch"), contentAlignment = Alignment.Center) {
        Image(painterResource(R.drawable.brand_splash), "ReplayChess", Modifier.size(SplashSize))
        if (isSlow) RcSpinner(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = RcSpacing.s80))
    }
}

/** The system draws the picture of the splash screen this large. */
private val SplashSize = 288.dp

private const val SLOW_AFTER_MILLIS = 1_500L

/** The picture of a page or a question, in the middle of its line. */
@Composable
internal fun SystemArt(art: RcArt) = Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { RcArtImage(art) }

/** The brand on top, then the text at the left of a column that never gets too wide to read. */
@Composable
internal fun SystemPage(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxSize()) {
    Box(
        Modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
            .rcEdges(RcTheme.colors.border, bottom = true)
            .heightIn(min = RcSize.topBar)
            .padding(horizontal = RcSpacing.screenMargin),
        contentAlignment = Alignment.CenterStart,
    ) { RcBrandLockup() }
    Box(
        Modifier
            .weight(1f)
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier
                .widthIn(max = RcSize.readableMaxWidth + RcSpacing.screenMargin * 2)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s24),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
            content = content,
        )
    }
}
