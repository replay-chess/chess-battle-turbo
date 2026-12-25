package tech.playchess.replaychess.feature.review.share

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.size.Size
import coil3.toBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.Copies
import tech.playchess.replaychess.feature.review.shared.MembersOnly
import tech.playchess.replaychess.feature.review.shared.ReviewPage
import tech.playchess.replaychess.feature.review.shared.ReviewWindow
import tech.playchess.replaychess.feature.review.shared.StagePage
import tech.playchess.replaychess.feature.review.shared.isLargeText
import tech.playchess.replaychess.feature.review.shared.rememberCopies
import tech.playchess.replaychess.feature.review.shared.rememberSaveFile
import tech.playchess.replaychess.feature.review.shared.rememberShareLink
import java.io.ByteArrayOutputStream

/** RV6: share a review. */
@Composable
internal fun ShareReviewScreen(route: AppRoute.ReviewShare) = ShareReviewScreen(hiltViewModel<ShareReviewModel, ShareReviewModel.Factory> { it.create(route.ref) })

@Composable
internal fun ShareReviewScreen(model: ShareReviewModel) {
    val navigator = LocalNavigator.current
    ReviewWindow("Share Analysis") {
        when (val phase = model.phase) {
            ShareReviewModel.Phase.Loading -> ShareSkeleton()
            ShareReviewModel.Phase.Ready -> {
                val copies = rememberCopies()
                ReviewPage(primary(model, copies), "Creating Link…") { model.preview?.let { Content(model, it, copies) } }
            }
            ShareReviewModel.Phase.NotDone -> StagePage {
                RcEmptyState(
                    "The Analysis Isn’t Ready Yet",
                    "You can share the review when every move is graded.",
                    icon = RcIcon.ShareReview,
                    action = RcAction("Back to the Review", onClick = navigator::pop),
                )
            }
            ShareReviewModel.Phase.Missing -> StagePage {
                RcEmptyState(
                    "We Couldn’t Find That Review",
                    "The link may be wrong, or this game isn’t one of yours.",
                    art = RcArt.Error404,
                    action = RcAction("Back to My Games") { navigator.switchTab(AppTab.Review) },
                )
            }
            is ShareReviewModel.Phase.Locked -> StagePage { MembersOnly(phase.reason, Modifier.padding(RcSpacing.screenMargin)) }
            is ShareReviewModel.Phase.Failed -> StagePage {
                val isOffline = phase.error.isConnectionProblem
                if (isOffline) OnReconnect(model::retry)
                RcErrorState(
                    "Couldn’t Load This Page",
                    if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                    art = if (isOffline) RcArt.Offline else RcArt.Error500,
                    icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                    action = RcAction("Try Again", onClick = model::retry),
                )
            }
        }
    }
}

private const val LINK = "Link"
private const val PGN = "PGN"

private fun primary(model: ShareReviewModel, copies: Copies): RcAction {
    val live = model.live
    return when {
        live != null && copies.last == LINK -> RcAction("Link Copied", RcIcon.Selected) { copies.copy(live.url, LINK) }
        live != null -> RcAction("Copy Link", RcIcon.CopyLink) { copies.copy(live.url, LINK) }
        else -> RcAction(
            if (model.link == ShareReviewModel.Link.Revoked) "Create a New Link" else "Create Link",
            RcIcon.ShareReview,
            loading = model.link == ShareReviewModel.Link.Creating,
        ) { model.create() }
    }
}

@Composable
private fun ColumnScope.Content(model: ShareReviewModel, preview: SharePreview, copies: Copies) {
    val colors = RcTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText("Share this review", RcTextRole.Title, Modifier.semantics { heading() }, color = colors.text)
            RcText(ShareText.EXPLAINER, RcTextRole.ButtonSecondary, color = colors.textSoft)
        }
        PreviewCard(preview)
        Status(model)
        RcSwitchRow(
            "Show My Username",
            model.showsUsername,
            model::showUsername,
            Modifier.rcEdges(colors.border, top = true, bottom = true),
            enabled = !model.isChanging && model.link != ShareReviewModel.Link.Creating,
            last = true,
            sidePadding = false,
        )
        Rows(model, copies)
    }
}

@Composable
private fun Status(model: ShareReviewModel) {
    val colors = RcTheme.colors
    when (val link = model.link) {
        ShareReviewModel.Link.None, ShareReviewModel.Link.Creating -> RcText(ShareText.IDLE, RcTextRole.ButtonSecondary, color = colors.textSoft)
        ShareReviewModel.Link.Revoked -> RcBanner(ShareText.REVOKED)
        is ShareReviewModel.Link.Failed -> RcBanner(link.message, tone = RcBannerTone.Bad)
        is ShareReviewModel.Link.Live -> Column(
            Modifier.fillMaxWidth().background(colors.surface).border(RcStroke.hairline, colors.border).padding(RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        ) {
            SelectionContainer { RcText(ShareText.shown(link.link.url), RcTextRole.MoveReview, color = colors.text) }
            ShareText.expiry(link.link)?.let { RcText(it, RcTextRole.Ui, color = colors.textSoft) }
        }
    }
    model.problem?.let { RcBanner(it, tone = RcBannerTone.Bad) }
}

@Composable
private fun Rows(model: ShareReviewModel, copies: Copies) {
    val overlays = LocalRcOverlays.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val share = rememberShareLink()
    val live = model.live
    var isCopying by remember { mutableStateOf(false) }
    var isSaving by remember { mutableStateOf(false) }
    val noImage = { overlays.toast(RcToast("Couldn’t download the image. Try again.", RcToastKind.Error)) }
    val save = rememberSaveFile("image/png") { if (it) overlays.toast(RcToast("Image saved", RcToastKind.Success)) else noImage() }
    val box = Modifier.fillMaxWidth().background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border)
    Column(box) {
        if (live != null) {
            RcSettingsRow("Share…", { share(ShareText.MESSAGE, live.url) }, icon = RcIcon.Share, chevron = false)
            RcSettingsRow(
                "Download Image",
                {
                    if (!isSaving) {
                        isSaving = true
                        scope.launch {
                            val picture = model.imageAddress?.let { context.png(it) }
                            isSaving = false
                            if (picture != null) save("replaychess-review-${live.code}.png", picture) else noImage()
                        }
                    }
                },
                icon = RcIcon.Download,
                note = "1200 × 630 PNG",
                value = if (isSaving) "Loading…" else null,
                chevron = false,
            )
        }
        val isCopied = copies.last == PGN
        RcSettingsRow(
            if (isCopied) "PGN Copied" else "Copy PGN with Comments",
            {
                if (!isCopying) {
                    isCopying = true
                    scope.launch {
                        try {
                            copies.copy(model.pgn(), PGN)
                        } catch (_: ApiException) {
                            overlays.toast(RcToast("Couldn’t copy the PGN. Try again.", RcToastKind.Error))
                        }
                        isCopying = false
                    }
                }
            },
            icon = if (isCopied) RcIcon.Selected else RcIcon.Copy,
            value = if (isCopying) "Loading…" else null,
            chevron = false,
            last = live == null,
        )
        if (live != null) {
            RcSettingsRow(
                "Stop Sharing This Link",
                {
                    overlays.dialog(
                        RcDialog(
                            "Stop Sharing This Link?",
                            "Anyone who opens it afterwards sees an expired page.",
                            "Stop Sharing",
                            onConfirm = model::stop,
                            destructive = true,
                        ),
                    )
                },
                icon = RcIcon.Remove,
                destructive = true,
                enabled = !model.isChanging,
                chevron = false,
                last = true,
            )
        }
    }
}

/** The picture at [address] as a PNG file. */
private suspend fun Context.png(address: String): ByteArray? {
    val request = ImageRequest.Builder(this).data(address).size(Size.ORIGINAL).allowHardware(false).build()
    val picture = (SingletonImageLoader.get(this).execute(request) as? SuccessResult)?.image ?: return null
    return withContext(Dispatchers.Default) {
        ByteArrayOutputStream().also { picture.toBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }
}

/** The picture that goes with the link: the board on the left, the game on the right. With large text the words are below. */
@Composable
private fun PreviewCard(preview: SharePreview) {
    val colors = RcTheme.colors
    val box = Modifier
        .fillMaxWidth()
        .background(colors.surface)
        .border(RcStroke.hairline, colors.border)
        .clearAndSetSemantics {
            contentDescription = listOfNotNull("Preview of the shared page", preview.title, preview.meta, preview.boardLabel, preview.caption).joinToString(". ")
        }
        .padding(RcSpacing.s12)
    val picture = @Composable { modifier: Modifier -> RcBoardPicture(preview.board, "", modifier, BoardLook.Mini) }
    val words = @Composable { modifier: Modifier ->
        Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText("Game review", RcTextRole.Tag, color = colors.textSoft)
            RcText(preview.title, RcTextRole.Heading, color = colors.text)
            RcText(preview.meta, RcTextRole.Ui, color = colors.textSoft)
            preview.accuracy?.let { RcText("Accuracy $it", RcTextRole.MoveReview, color = colors.text) }
            preview.caption?.let { RcMoveProse(it, RcTextRole.Ui, color = colors.text) }
        }
    }
    if (isLargeText()) {
        Column(box, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            picture(Modifier.fillMaxWidth())
            words(Modifier.fillMaxWidth())
        }
    } else {
        Row(box, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            picture(Modifier.weight(1f, fill = false).widthIn(max = 200.dp))
            words(Modifier.weight(1f))
        }
    }
}

@Composable
private fun ColumnScope.ShareSkeleton() = ReviewPage {
    RcSkeletonRegion(label = "Loading…") {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            RcSkeleton(Modifier.size(220.dp, 28.dp))
            RcSkeleton(Modifier.fillMaxWidth().height(180.dp))
            repeat(2) { RcSkeleton(Modifier.fillMaxWidth().height(48.dp)) }
        }
    }
}
