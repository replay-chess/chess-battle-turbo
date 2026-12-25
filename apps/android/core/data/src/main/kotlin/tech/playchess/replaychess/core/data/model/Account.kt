@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

// The member's own profile and account.

/** `GET /api/me/profile`. */
@Serializable
data class MyProfile(
    val username: String? = null,
    val displayName: String = "",
    val initials: String = "",
    val bio: String? = null,
    val countryCode: String? = null,
    val visibility: ProfileVisibility = ProfileVisibility.Private,
    val avatarUrl: String? = null,
    val headlineRating: String? = null,
    /** Null: now. */
    val usernameChangeableAt: String? = null,
)

/** What to change with `PATCH /api/me/profile`. Null leaves a field as it is; an empty [bio] or [countryCode] clears it. */
data class ProfileChange(
    val displayName: String? = null,
    val bio: String? = null,
    val countryCode: String? = null,
    val visibility: ProfileVisibility? = null,
    val avatar: AvatarChoice? = null,
)

@Serializable
@JsonClassDiscriminator("kind")
sealed interface AvatarChoice {
    /** [key] of the [AvatarUpload] that was sent to the storage. */
    @Serializable
    @SerialName("upload")
    data class Upload(val key: String) : AvatarChoice

    @Serializable
    @SerialName("initials")
    data object Initials : AvatarChoice
}

/** Body of `POST /api/me/avatar/upload-url`. [contentType]: `image/webp`, `image/png` or `image/jpeg`; up to 2 MiB. */
@Serializable
data class AvatarUploadRequest(val contentType: String, val bytes: Int)

/** Where to put the picture: send the bytes to [uploadUrl] with [headers] and without our token (`ApiClient.upload`). */
@Serializable
data class AvatarUpload(
    val uploadUrl: String,
    val method: String = "PUT",
    val headers: Map<String, String> = emptyMap(),
    val key: String,
    val publicUrl: String = "",
    val expiresAt: String = "",
)

/** `GET /api/usernames/availability`. [reason]: `invalid`, `reserved`, `taken` or `cooldown`. */
@Serializable
data class UsernameAvailability(
    val available: Boolean = false,
    val reason: String? = null,
    val suggestion: String? = null,
    val nextChangeAt: String? = null,
)

@Serializable
data class UsernameRequest(val username: String)

@Serializable
data class UsernameAnswer(val username: String, val usernameKey: String = "", val nextChangeAt: String = "")

// Onboarding

/** Body of `PATCH /api/me/onboarding`: only what changes. Always send [timeZone]. */
@Serializable
data class OnboardingChange(
    val step: String? = null,
    val ratingBand: String? = null,
    val ratingBandSource: String? = null,
    val initialRating: Int? = null,
    val goals: List<String>? = null,
    /** 5, 10 or 20. */
    val dailyMinutes: Int? = null,
    /** An IANA name. */
    val timeZone: String? = null,
    /** Only true is allowed: it ends onboarding and needs a membership. */
    val complete: Boolean? = null,
)

@Serializable
data class OnboardingSaved(val onboarding: OnboardingView, val timeZone: String = "UTC")

// Synced preferences on the wire

/** `GET` and `PATCH /api/me/preferences`. */
@Serializable
data class PreferencesData(val prefs: Preferences = Preferences(), val version: Int = 0, val updatedAt: String? = null)

// Export and deletion

@Serializable(with = ExportStatus.Codec::class)
enum class ExportStatus(override val key: String) : WireKey {
    None("none"),
    Queued("queued"),
    Running("running"),
    Ready("ready"),
    Failed("failed"),
    Expired("expired"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ExportStatus>("ExportStatus", entries, Unknown)
}

/** `GET` and `POST /api/me/export`. */
@Serializable
data class DataExport(
    val ref: String? = null,
    val status: ExportStatus = ExportStatus.None,
    val requestedAt: String? = null,
    val readyAt: String? = null,
    val expiresAt: String? = null,
    val nextAllowedAt: String? = null,
)

/** `GET /api/me/deletion-preview`. [blockers]: `in_game`, `last_admin`, `hosting_tournament`. */
@Serializable
data class DeletionPreview(
    val username: String = "",
    val emailMasked: String = "",
    val counts: DeletionCounts = DeletionCounts(),
    val membership: DeletionMembership = DeletionMembership(),
    val blockers: List<String> = emptyList(),
)

@Serializable
data class DeletionCounts(val games: Int = 0, val mistakes: Int = 0, val linkedAccounts: Int = 0)

@Serializable
data class DeletionMembership(
    val active: Boolean = false,
    val inTrial: Boolean = false,
    val periodEnd: String? = null,
    val managedBy: MembershipManager? = null,
)

/** Body of `DELETE /api/me`. [confirm]: the username that was typed. Needs a Clerk step-up of the last 10 minutes. */
@Serializable
data class DeleteAccountRequest(val confirm: String)

@Serializable
data class DeletedAccount(val deleted: Boolean = true, val emailMasked: String = "")

@Serializable
data class ReviewBatchRequest(val refs: List<String>)

@Serializable
data class ReviewBatch(val queued: Int = 0, val alreadyDone: Int = 0, val skipped: LenientList<SkippedGame> = emptyList())

/** [reason]: `not_player`, `not_finished`, `in_progress` or `too_short`. */
@Serializable
data class SkippedGame(val ref: String, val reason: String = "")

// Push

/** Body of `POST /api/me/push-devices`. [deviceId]: a UUID the app makes once per install. */
@Serializable
data class PushDevice(
    val transport: String = "fcm",
    val token: String,
    val appId: String,
    val deviceId: String,
    val appVersion: String,
)

@Serializable
data class PushDeviceSaved(val id: String, val nextReminderAt: String? = null)

@Serializable
data class PushClicked(val id: String, val sig: String)

/** The devices that get pushes: `GET /api/me/push-subscriptions`. */
@Serializable
data class PushDevices(val items: LenientList<PushDeviceRow> = emptyList())

/** [platform]: `web`, `ios_pwa`, `android`, `desktop`, `ios_app` or `android_app`. */
@Serializable
data class PushDeviceRow(
    val id: String,
    val platform: String = "",
    val createdAt: String = "",
    val lastSuccessAt: String? = null,
    val disabled: Boolean = false,
    val endpointHash: String = "",
)

@Serializable
data class PushTest(val notificationId: String)
