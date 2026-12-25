package tech.playchess.replaychess.feature.profile.page

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Milestones
import tech.playchess.replaychess.core.data.model.PlayerProfile
import tech.playchess.replaychess.core.data.model.PlayerRelation
import tech.playchess.replaychess.core.data.model.PlayerStats
import tech.playchess.replaychess.core.data.model.PlayerViewer
import tech.playchess.replaychess.core.data.model.ProfileAccess
import tech.playchess.replaychess.core.data.model.RatingHistory
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.feature.profile.poolsWith

/** Whose page it is. A link to the person's own public page still shows it as others see it. */
internal sealed interface Who {
    data object Me : Who

    data class Named(val username: String) : Who

    /** From an old link. */
    data class ByRef(val ref: String) : Who
}

internal sealed interface Page {
    data object Loading : Page

    data class Failed(val error: ApiError, val failures: Int) : Page

    /** Nobody has this name. For the own page: no username was chosen yet. */
    data object Missing : Page

    data class Loaded(val profile: PlayerProfile) : Page
}

/** A part of the page that loads by itself. */
internal sealed interface Part<out T> {
    data object Loading : Part<Nothing>

    data object Failed : Part<Nothing>

    data class Loaded<T>(val value: T) : Part<T>
}

internal val <T> Part<T>?.value: T?
    get() = (this as? Part.Loaded)?.value

internal enum class Outcome(val title: String, val result: GameResult?) {
    All("All", null),
    Wins("Wins", GameResult.Win),
    Losses("Losses", GameResult.Loss),
    Draws("Draws", GameResult.Draw),
}

/** The games of the player under one filter. */
@Immutable
internal data class GamesList(
    val outcome: Outcome = Outcome.All,
    /** Null: not loaded yet. */
    val rows: List<GameRow>? = null,
    val total: Int? = null,
    val cursor: String? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
)

/** One player's page: the public part, what the person who looks may do, and the tabs as they are opened. */
@Immutable
internal data class ProfileState(
    val who: Who,
    val page: Page = Page.Loading,
    val signedIn: Boolean = false,
    val me: MeData? = null,
    /** Null when signed out, on the own page, and while it is not known. */
    val viewer: PlayerViewer? = null,
    val chosenPool: TimeClass? = null,
    val ratings: Map<TimeClass, Part<RatingHistory>> = emptyMap(),
    val stats: Map<TimeClass, Part<PlayerStats>> = emptyMap(),
    val milestones: Part<Milestones>? = null,
    val games: GamesList = GamesList(),
    val blocking: Boolean = false,
) {
    val profile: PlayerProfile? get() = (page as? Page.Loaded)?.profile
    val name: String get() = profile?.player?.displayName?.ifEmpty { profile?.player?.username } ?: "this player"
    val isOwn: Boolean get() = who == Who.Me
    val isMember: Boolean get() = me?.entitlement?.entitled == true

    /** Somebody looks at their own page as others see it. */
    val isSelf: Boolean
        get() = isOwn || viewer?.relation == PlayerRelation.Self || (me != null && profile?.player?.ref == me.user.ref)

    /** The player shares only the name, or does not share with this person. Both look the same: nobody is told of a block. */
    val isLimited: Boolean
        get() = profile?.access == ProfileAccess.Limited || (!isSelf && viewer?.access == ProfileAccess.Limited)
    val isBlocked: Boolean get() = viewer?.blocked == true
    val canChallenge: Boolean get() = !isSelf && !isBlocked && viewer?.canChallenge == true
    val showsWeakness: Boolean get() = isOwn && isMember && me?.flag("weakness") == true
    val pool: TimeClass get() = chosenPool ?: profile?.overview?.defaultPool?.takeIf { it != TimeClass.Unknown } ?: TimeClass.Rapid
    val pools: List<TimeClass> get() = poolsWith(chosenPool ?: profile?.overview?.defaultPool)

    /** Whose online status may be asked for: never of somebody who hides it. */
    val watched: String? get() = if (isBlocked || isLimited || viewer?.presenceTicket == null) null else profile?.player?.ref
}
