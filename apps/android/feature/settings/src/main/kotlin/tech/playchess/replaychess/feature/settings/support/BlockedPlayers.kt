package tech.playchess.replaychess.feature.settings.support

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.BlockedPlayer
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.list.Portrait
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.Words
import tech.playchess.replaychess.feature.settings.ui.isLargeText
import tech.playchess.replaychess.feature.settings.ui.rowLine
import javax.inject.Inject

@Immutable
internal data class BlockedState(
    /** Null: not loaded yet. */
    val players: List<BlockedPlayer>? = null,
    val cursor: String? = null,
    val error: ApiError? = null,
    val isLoading: Boolean = false,
    val isLoadingMore: Boolean = false,
    /** Names that are being unblocked. */
    val busy: Set<String> = emptySet(),
)

/** Who the person blocked, and the way back (compliance U3). */
@HiltViewModel
internal class BlockedViewModel @Inject constructor(private val api: ApiClient, @AppScope private val app: CoroutineScope) : ViewModel() {
    /** [undo]: the block can come back. It gets the sentence when that did not work: the page may be gone by then. */
    data class Message(val text: String, val isGood: Boolean, val undo: ((onProblem: (String) -> Unit) -> Unit)? = null)

    private val mutable = MutableStateFlow(BlockedState())
    val state: StateFlow<BlockedState> = mutable.asStateFlow()
    private val said = Channel<Message>(Channel.BUFFERED)
    val messages: Flow<Message> = said.receiveAsFlow()

    private fun say(message: Message) {
        val _ = said.trySend(message)
    }

    suspend fun load() {
        if (mutable.value.isLoading) return
        mutable.update { it.copy(isLoading = true) }
        try {
            val page = api.send(PlayersApi.blocks())
            mutable.update { it.copy(players = page.data, cursor = page.nextCursor, error = null, isLoading = false) }
        } catch (e: ApiException) {
            mutable.update { it.copy(error = e.error, isLoading = false) }
        }
    }

    fun retry() {
        viewModelScope.launch { load() }
    }

    fun more() {
        val cursor = mutable.value.cursor ?: return
        if (mutable.value.isLoadingMore) return
        mutable.update { it.copy(isLoadingMore = true) }
        viewModelScope.launch {
            try {
                val page = api.send(PlayersApi.blocks(cursor))
                mutable.update { it.copy(players = (it.players.orEmpty() + page.data).distinct(), cursor = page.nextCursor, isLoadingMore = false) }
            } catch (_: ApiException) {
                mutable.update { it.copy(isLoadingMore = false) }
                say(Message("Couldn’t load more. Try again.", false))
            }
        }
    }

    fun unblock(player: BlockedPlayer) {
        val name = player.username ?: return
        if (name in mutable.value.busy) return
        mutable.update { it.copy(busy = it.busy + name) }
        app.lasting().launch {
            try {
                api.send(PlayersApi.unblock(name))
                gone(player)
            } catch (e: ApiException) {
                // It was unblocked elsewhere.
                if (e.error.code == ApiErrorCode.NOT_FOUND) gone(player)
                else say(Message("Couldn’t unblock ${player.shownName}. Try again.", false))
            } finally {
                mutable.update { it.copy(busy = it.busy - name) }
            }
        }
    }

    private fun gone(player: BlockedPlayer) {
        val index = mutable.value.players.orEmpty().indexOf(player).coerceAtLeast(0)
        mutable.update { it.copy(players = it.players.orEmpty() - player) }
        say(Message("${player.shownName} unblocked", true) { blockAgain(player, index, it) })
    }

    private fun blockAgain(player: BlockedPlayer, index: Int, onProblem: (String) -> Unit) {
        app.lasting().launch {
            try {
                val _ = api.send(PlayersApi.block(player.username.orEmpty()))
                mutable.update { now ->
                    val players = now.players.orEmpty()
                    now.copy(players = players.take(index) + player + players.drop(index))
                }
            } catch (_: ApiException) {
                onProblem("Couldn’t block ${player.shownName} again. Try it on their profile.")
            }
        }
    }
}

private val BlockedPlayer.shownName: String get() = displayName.ifEmpty { username ?: "Player" }

@Composable
internal fun BlockedPlayersScreen(model: BlockedViewModel = hiltViewModel()) {
    val state by model.state.collectAsStateWithLifecycle()
    val online by LocalAppServices.current.system.online.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    LaunchedEffect(model, online) { if (online || state.players == null) model.load() }
    LaunchedEffect(model) {
        model.messages.collect { message ->
            val undo = message.undo
            overlays.toast(
                when {
                    undo != null -> RcToast(message.text, RcToastKind.Undo, "Undo") {
                        undo { problem -> overlays.toast(RcToast(problem, RcToastKind.Error)) }
                    }
                    message.isGood -> RcToast(message.text, RcToastKind.Success)
                    else -> RcToast(message.text, RcToastKind.Error)
                },
            )
        }
    }
    RcPullToRefresh(model::load) { BlockedContent(state, model::unblock, model::more, model::retry) }
}

@Composable
internal fun BlockedContent(state: BlockedState, onUnblock: (BlockedPlayer) -> Unit, onMore: () -> Unit, onRetry: () -> Unit) =
    SettingsPage("Blocked Players", Modifier.testTag("blocked"), gap = RcSpacing.s12) {
        val colors = RcTheme.colors
        RcText(
            "Players you block can’t challenge you, and you don’t meet them in Quick Play. They aren’t told.",
            RcTextRole.ButtonSecondary, color = colors.textSoft,
        )
        val players = state.players
        when {
            players == null && state.error != null -> {
                val failure = LoadFailure.of(state.error, "your blocked players")
                RcLoadFailure(
                    failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, loading = state.isLoading,
                    onRetry = onRetry,
                )
            }
            players == null -> RcSkeletonRegion { Column { repeat(4) { RcSkeletonRow() } } }
            players.isEmpty() -> RcEmptyCard(
                "Nobody is blocked", "To block somebody, open their profile and choose Block from the menu.", icon = RcIcon.Security,
            )
            else -> Column {
                players.forEachIndexed { index, player ->
                    BlockedRow(player, player.username in state.busy, index == players.lastIndex) { onUnblock(player) }
                }
                if (state.cursor != null) {
                    RcButton(
                        "Show More", onMore, Modifier.align(Alignment.CenterHorizontally), RcButtonVariant.Text, loading = state.isLoadingMore,
                        loadingLabel = "Loading…",
                    )
                }
            }
        }
    }

@Composable
private fun BlockedRow(player: BlockedPlayer, busy: Boolean, last: Boolean, onUnblock: () -> Unit) {
    val name = player.shownName
    val day = Words.dayOfYear(player.blockedAt)
    val row = Modifier.fillMaxWidth().rowLine(last).heightIn(min = RcSize.rowSettings).padding(vertical = RcSpacing.sheetGap)
    val person = @Composable { modifier: Modifier ->
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            Portrait(name, player.username ?: name, player.avatarUrl, Modifier.clearAndSetSemantics {})
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(name, RcTextRole.Button, color = RcTheme.colors.text)
                if (day.isNotEmpty()) RcText("Blocked $day", RcTextRole.Axis, color = RcTheme.colors.textSoft)
            }
        }
    }
    val button = @Composable {
        // Without a name there is nothing to unblock by: the account is gone.
        if (player.username != null) {
            RcButton(
                "Unblock", onUnblock, Modifier.testTag("unblock-${player.username}"), RcButtonVariant.Secondary, RcButtonSize.Small,
                loading = busy, description = "Unblock $name",
            )
        }
    }
    if (isLargeText) {
        Column(row, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            person(Modifier.fillMaxWidth())
            button()
        }
    } else {
        Row(row, horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            person(Modifier.weight(1f))
            button()
        }
    }
}
