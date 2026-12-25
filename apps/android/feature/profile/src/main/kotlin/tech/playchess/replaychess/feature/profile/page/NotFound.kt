package tech.playchess.replaychess.feature.profile.page

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiAuth
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.apiGet
import tech.playchess.replaychess.core.data.model.PlayerCard
import tech.playchess.replaychess.core.data.model.PlayerSearch
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ProfileText
import tech.playchess.replaychess.feature.profile.ui.PartError
import tech.playchess.replaychess.feature.profile.ui.PlayerAvatar
import tech.playchess.replaychess.feature.profile.ui.onPage
import javax.inject.Inject

/** Looks for players by the first letters of a name. */
@HiltViewModel
internal class PlayerSearchViewModel @Inject constructor(private val api: ApiClient) : ViewModel() {
    sealed interface Found {
        /** Too few letters to look for. */
        data object Nothing : Found

        data object Failed : Found

        data class Players(val rows: List<PlayerCard>) : Found
    }

    private val mutable = MutableStateFlow<Found>(Found.Nothing)
    val found: StateFlow<Found> = mutable.asStateFlow()
    private var searching: Job? = null

    fun search(typed: String, signedIn: Boolean) {
        searching?.cancel()
        val text = typed.trim('@', ' ')
        if (text.length < LEAST) {
            mutable.value = Found.Nothing
            return
        }
        searching = viewModelScope.launch {
            // Waits for the next letter.
            delay(PAUSE_MILLIS)
            mutable.value = try {
                Found.Players(api.send(if (signedIn) PlayersApi.search(text) else publicSearch(text)).data.items)
            } catch (_: ApiException) {
                Found.Failed
            }
        }
    }

    private fun publicSearch(text: String) =
        apiGet<PlayerSearch>("/api/players/search", listOf("q" to text, "limit" to "5"), ApiAuth.None)

    private companion object {
        const val LEAST = 2
        const val PAUSE_MILLIS = 300L
    }
}

/** Nobody has this name: say so, and offer the closest ones. */
@Composable
internal fun PlayerNotFound(who: Who, signedIn: Boolean) {
    val model = hiltViewModel<PlayerSearchViewModel>()
    val found by model.found.collectAsStateWithLifecycle()
    val missing = (who as? Who.Named)?.username
    val query = rememberTextFieldState(missing?.let(ProfileText::suggestion).orEmpty())
    LaunchedEffect(query, signedIn) { snapshotFlow { query.text.toString() }.collect { model.search(it, signedIn) } }
    PlayerNotFound(missing, query, found) { model.search(query.text.toString(), signedIn) }
}

@Composable
internal fun PlayerNotFound(missing: String?, query: TextFieldState, found: PlayerSearchViewModel.Found, onRetry: () -> Unit) =
    Column(Modifier.onPage().padding(top = RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        val colors = RcTheme.colors
        RcText(
            if (missing == null) "No Public Profile" else "No Player Called $missing",
            RcTextRole.Heading,
            Modifier.semantics { heading() },
            color = colors.text,
        )
        RcText(
            if (missing == null) "This player has left or hasn’t chosen a username yet. Search for somebody else."
            else "Check the spelling, or search for the player. Usernames are not case-sensitive.",
            RcTextRole.Body,
            color = colors.textSoft,
        )
        RcSearchField(query, "Search players", Modifier.testTag("player-search"))
        when (found) {
            PlayerSearchViewModel.Found.Nothing -> Unit
            PlayerSearchViewModel.Found.Failed -> PartError(onRetry, text = "The search didn’t work.")
            is PlayerSearchViewModel.Found.Players -> if (found.rows.isEmpty()) {
                RcText("No players match.", RcTextRole.ButtonSecondary, color = colors.textSoft)
            } else {
                Column { found.rows.forEach { PlayerRow(it) } }
            }
        }
    }

@Composable
private fun PlayerRow(player: PlayerCard) {
    val colors = RcTheme.colors
    val navigator = LocalNavigator.current
    val name = player.displayName.ifEmpty { player.username }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.rowSettings)
            .rcEdges(colors.borderSubtle, bottom = true)
            .clickable(role = Role.Button) { navigator.replace(AppRoute.Player(player.username)) }
            .semantics(mergeDescendants = true) {}
            .padding(vertical = RcSpacing.s8),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PlayerAvatar(name, player.username, player.avatarUrl, RcSize.avatarM)
        Column(Modifier.weight(1f)) {
            RcText(name, RcTextRole.Button, color = colors.text)
            if (name != player.username) RcText("@${player.username}", RcTextRole.Ui, color = colors.textSoft)
        }
        player.headline?.let { RcText("${it.rating}", RcTextRole.Rating, color = colors.textSoft) }
    }
}
