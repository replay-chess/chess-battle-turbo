package tech.playchess.replaychess.core.realtime.user

import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/** A message about something that happened elsewhere (`03` section 19.2). The shell shows it over every screen. */
data class UserToast(
    /** A newer toast with the same id replaces the older one. */
    val id: String,
    val text: String,
    val kind: Kind = Kind.Info,
    val action: Action? = null,
    /** How long it stays. Null: as long as others of its kind. */
    val millis: Long? = null,
) {
    enum class Kind { Info, Success, Achievement }

    data class Action(val label: String, val route: AppRoute)

    companion object {
        private const val INVITE_STAYS = 60_000L
        private const val LONGEST_NAME = 100
        private val CODE = Regex("[0-9A-HJKMNP-TV-Z]{8}")
        private val REF = Regex("c[a-z0-9]{20,31}")
        private val SLUG = Regex("[a-z0-9](?:[a-z0-9-]{1,78}[a-z0-9])?")
        private val CLOCK = Regex("""\d{1,2}\+\d{1,2}""")

        internal fun of(event: UserEvent): UserToast? = when (event) {
            is UserEvent.ChallengeAccepted -> if (event.code matches CODE && event.gameRef matches REF) {
                UserToast(
                    "chl:${event.code}",
                    "${event.by.or("Your friend")} accepted your challenge",
                    Kind.Success,
                    Action("Go to the Board", AppRoute.Game(event.gameRef)),
                )
            } else {
                null
            }
            is UserEvent.ChallengeDeclined -> if (event.code matches CODE) {
                UserToast(
                    "chl:${event.code}:declined",
                    "${event.by.or("Your friend")} declined. The link still works for someone else.",
                )
            } else {
                null
            }
            is UserEvent.ChallengeInvited -> if (event.code matches CODE) {
                val clock = if (event.tc matches CLOCK) " (${event.tc})" else ""
                UserToast(
                    "chl:${event.code}:invited",
                    "${event.from.or("Your opponent")} challenges you to a new game$clock",
                    action = Action("Accept", AppRoute.ChallengeInvite(event.code)),
                    millis = INVITE_STAYS,
                )
            } else {
                null
            }
            is UserEvent.MilestoneAwarded ->
                UserToast("milestone:${event.kind}:${event.key}", event.title, Kind.Achievement).takeIf { event.title.isNotEmpty() }
            else -> null
        }

        /** `queue:matched` while this phone does not search. */
        internal fun matchedElsewhere(payload: JsonObject): UserToast? {
            val ref = payload.text("gameRef")?.takeIf(REF::matches) ?: return null
            return UserToast("match:$ref", "Match found on another device", action = Action("Open Game", AppRoute.Game(ref)))
        }

        /** `tournament:paired` while the arena is not on the screen. */
        internal fun paired(payload: JsonObject): UserToast? {
            val ref = payload.text("gameRef")?.takeIf(REF::matches) ?: return null
            return UserToast(
                "tn-toast-paired-$ref",
                "Your tournament game is ready",
                action = Action("Go to Game", AppRoute.Game(ref)),
            )
        }

        /** `tournament:starting_soon`. The id has the time: a start that was moved is told again. */
        internal fun startingSoon(payload: JsonObject): UserToast? {
            val slug = payload.text("slug")?.takeIf(SLUG::matches) ?: return null
            val name = payload.text("name")?.trim()?.take(LONGEST_NAME)?.ifEmpty { null } ?: return null
            val startsAt = payload.number("startsAt") ?: return null
            return UserToast(
                "tn-soon:$slug:$startsAt",
                "$name starts in 5 minutes",
                action = Action("Open Lobby", AppRoute.Tournament(slug)),
            )
        }

        private fun UserEvent.Name.or(fallback: String) = displayName.trim().ifEmpty { fallback }
    }
}
