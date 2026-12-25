package tech.playchess.replaychess.feature.game.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.toClipEntry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.pgn
import java.io.IOException

/** The link to a game, and its moves as a file. */
@Composable
internal fun ShareSheet(stage: GameStage) {
    val overlays = LocalRcOverlays.current
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var pgn by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(stage) { pgn = stage.pgn() }

    val save = rememberLauncherForActivityResult(CreateDocument(PGN_TYPE)) { place: Uri? ->
        val text = pgn
        if (place == null || text == null) return@rememberLauncherForActivityResult
        scope.launch {
            val isSaved = withContext(Dispatchers.IO) {
                try {
                    context.contentResolver.openOutputStream(place, "wt")?.use { it.write(text.encodeToByteArray()) } != null
                } catch (_: IOException) {
                    false
                }
            }
            stage.sheet = null
            overlays.toast(if (isSaved) RcToast("PGN saved", RcToastKind.Success) else RcToast("Couldn’t save the PGN file", RcToastKind.Error))
        }
    }

    Column(Modifier.bleed(RcSpacing.sheetPadding)) {
        if (stage.isOnServer) {
            val link = "${stage.services.config.siteOrigin}/game/${stage.ref}"
            RcSettingsRow(
                "Share Link",
                {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
                    context.startActivity(Intent.createChooser(send, null))
                },
                icon = RcIcon.Share,
                chevron = false,
            )
            RcSettingsRow(
                "Copy Link",
                {
                    scope.launch {
                        clipboard.setClipEntry(ClipData.newPlainText("Game", link).toClipEntry())
                        stage.sheet = null
                        overlays.toast(RcToast("Link copied", RcToastKind.Success))
                    }
                },
                icon = RcIcon.CopyLink,
                chevron = false,
            )
        }
        if (pgn == null) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = RcSize.rowSettings).padding(horizontal = RcSpacing.s16),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcSpinner()
                RcText("Preparing the PGN file…", RcTextRole.Ui, color = RcTheme.colors.textSoft)
            }
        } else {
            RcSettingsRow(
                "Download PGN",
                {
                    try {
                        save.launch("ReplayChess-${stage.ref.takeLast(8)}.pgn")
                    } catch (_: ActivityNotFoundException) {
                        overlays.toast(RcToast("This phone has no app that can save files", RcToastKind.Error))
                    }
                },
                icon = RcIcon.Download,
                chevron = false,
                last = true,
            )
        }
    }
}

private const val PGN_TYPE = "application/vnd.chess-pgn"
