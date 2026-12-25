package tech.playchess.replaychess.feature.play.hub

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.HubPosition
import tech.playchess.replaychess.core.data.model.HubRating
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.NoticeArea
import tech.playchess.replaychess.core.data.model.NoticeMode
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.PlayHub
import tech.playchess.replaychess.core.data.model.PlayPreferences
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.DeviceGame
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.queue.ratingPool
import tech.playchess.replaychess.feature.play.support.get

internal sealed interface HubPhase {
    data object Loading : HubPhase

    data object Ready : HubPhase

    data class Failed(val error: ApiError) : HubPhase
}

/** Why the last game was not made. Any other choice clears it, except a missing membership. */
internal sealed interface HubFailure {
    data class Error(val text: String) : HubFailure

    /** The position was taken away. */
    data object Gone : HubFailure

    /** Too many: until then, on the server's clock. */
    data class Wait(val until: Long) : HubFailure

    data object DailyCap : HubFailure
}

internal data class HubLiveGame(val ref: String, val opponent: String?)

/** What the view model has found out and the person has chosen. */
internal data class HubFacts(
    val phase: HubPhase = HubPhase.Loading,
    val hub: PlayHub? = null,
    val hasTournaments: Boolean = false,
    val liveGame: HubLiveGame? = null,
    /** A game of a person without a membership, still on this phone. */
    val deviceGame: DeviceGame? = null,
    val failure: HubFailure? = null,
    val isCreating: Boolean = false,
    val opening: OpeningDetail? = null,
    val choices: HubChoices = HubChoices(),
    val query: String = "",
    /** A 402: the server knows better than the last `me`. */
    val refused: PaywallReason? = null,
)

/** Everything the hub shows. All of it follows from what stands in the constructor. */
@Immutable
internal data class HubState(
    val facts: HubFacts,
    val me: MeData?,
    val prefs: PlayPreferences,
    val isOffline: Boolean = false,
    val notice: SystemNotice? = null,
) {
    val hub: PlayHub? get() = facts.hub
    val isMember: Boolean get() = me?.entitlement?.entitled == true && facts.refused == null

    private val blitzOrNull: Int? get() = hub?.ratings?.blitz?.takeIf(HubRating::known)?.rating

    val selection: HubSelection by lazy {
        val context = HubContext(
            positions = hub?.positions.orEmpty(),
            hasPositionOfTheDay = hub?.pod != null,
            blitzRating = blitzOrNull,
            isMember = isMember,
        )
        HubSelection.of(facts.choices, prefs, context)
    }

    val blitzRating: Int? get() = blitzOrNull

    /** Why this tab is not for this person. The bot is for everybody (ruling R22). */
    val gate: PaywallReason?
        get() = when {
            isMember || me == null || selection.tab == PlayTab.Bot -> null
            else -> facts.refused ?: me.entitlement.paywallReason
        }

    val isPractice: Boolean get() = hub?.legendPractice ?: true
    val canBeRated: Boolean get() = selection.canBeRated(hub?.ratedSlugs.orEmpty())
    val preview: HubPreview by lazy { HubPreview.of(selection, hub, facts.opening) }
    val found: List<HubPosition> by lazy { LegendSearch.filter(hub?.positions.orEmpty(), facts.query) }
    val clock: ClockPreset get() = selection.shownClock(isPractice)

    /** A practice position is played at its own clock. */
    val isClockLocked: Boolean
        get() = selection.tab == PlayTab.Legend && isPractice && ClockPreset.parse(selection.position?.tc) != null

    val rating: HubRating? get() = hub?.ratings?.get(clock.ratingPool)

    val opponent: HubCopy.Opponent
        get() {
            val position = selection.position
            val legend = when (selection.color) {
                ColorChoice.White -> position?.blackName
                ColorChoice.Black -> position?.whiteName
                ColorChoice.Random -> null
            }
            // A member without a rating is searched for as 1500. Without a membership the rating is not known here.
            return HubCopy.opponent(selection, legend, rating?.rating ?: NEW_RATING.takeIf { facts.hub != null })
        }

    private val isOnlinePaused: Boolean
        get() = selection.tab == PlayTab.Online && notice?.mode == NoticeMode.Active && NoticeArea.Online in notice.affects

    /** Why the button does nothing now, in the line below it. The bot of somebody without a membership needs nobody. */
    val blockedNote: String?
        get() {
            val tab = selection.tab
            return when {
                !isMember -> null
                isOffline -> HubCopy.OFFLINE
                facts.liveGame != null && (tab == PlayTab.Online || tab == PlayTab.Friend) -> HubCopy.LIVE_GAME_FIRST
                isOnlinePaused -> HubCopy.ONLINE_PAUSED
                tab == PlayTab.Legend && !hub?.positions.isNullOrEmpty() && !isPositionShown -> HubCopy.PICK_POSITION
                else -> null
            }
        }

    /** Only a position the person can see is played, never one that the search hides. */
    private val isPositionShown: Boolean get() = selection.position?.let { it in found } ?: false

    val canPlay: Boolean
        get() = blockedNote == null && !(selection.tab == PlayTab.Legend && !isPositionShown) &&
            facts.failure !is HubFailure.Wait && facts.failure != HubFailure.DailyCap

    /** A line that matters although the button works. */
    val remark: String?
        get() = when {
            !isMember -> HubCopy.DEVICE_GAME
            facts.liveGame != null && (selection.tab == PlayTab.Bot || selection.tab == PlayTab.Legend) ->
                HubCopy.liveEngine(facts.liveGame.opponent)
            else -> null
        }

    val note: String get() = HubCopy.note(selection.tab, isPractice, clock, selection.color)
}

/** The rating everybody starts with. */
private const val NEW_RATING = 1500
