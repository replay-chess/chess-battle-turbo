package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * The preferences that follow the account (`PreferencesV1`, `11` section 2). Every field has the server's default, so
 * `Preferences()` is what a new account sees. A value this version does not know reads as the default.
 */
@Serializable
data class Preferences(
    val board: BoardPreferences = BoardPreferences(),
    val pieces: PiecePreferences = PiecePreferences(),
    val sound: SoundPreferences = SoundPreferences(),
    val appearance: AppearancePreferences = AppearancePreferences(),
    val notifications: NotificationPreferences = NotificationPreferences(),
    val ai: AiPreferences = AiPreferences(),
    val play: PlayPreferences = PlayPreferences(),
)

@Serializable
data class BoardPreferences(
    val theme: BoardTheme = BoardTheme.Graphite,
    val coords: BoardCoords = BoardCoords.Inside,
    val lastMove: Boolean = true,
    val legalMoves: Boolean = true,
    val orientation: BoardOrientation = BoardOrientation.Auto,
    val input: BoardInput = BoardInput.Both,
    val premove: PremoveMode = PremoveMode.One,
    val autoQueen: Boolean = false,
    val tapConfirm: Boolean = false,
)

@Serializable(with = BoardTheme.Codec::class)
enum class BoardTheme(override val key: String) : WireKey {
    Graphite("graphite"),
    Walnut("walnut"),
    Sage("sage"),
    Contrast("contrast"),
    ;

    internal object Codec : WireEnumSerializer<BoardTheme>("BoardTheme", entries, Graphite)
}

@Serializable(with = BoardCoords.Codec::class)
enum class BoardCoords(override val key: String) : WireKey {
    Off("off"),
    Outside("outside"),
    Inside("inside"),
    ;

    internal object Codec : WireEnumSerializer<BoardCoords>("BoardCoords", entries, Inside)
}

@Serializable(with = BoardOrientation.Codec::class)
enum class BoardOrientation(override val key: String) : WireKey {
    Auto("auto"),
    White("white"),
    ;

    internal object Codec : WireEnumSerializer<BoardOrientation>("BoardOrientation", entries, Auto)
}

@Serializable(with = BoardInput.Codec::class)
enum class BoardInput(override val key: String) : WireKey {
    Tap("click"),
    Drag("drag"),
    Both("both"),
    ;

    internal object Codec : WireEnumSerializer<BoardInput>("BoardInput", entries, Both)
}

@Serializable(with = PremoveMode.Codec::class)
enum class PremoveMode(override val key: String, val limit: Int) : WireKey {
    Off("off", 0),
    One("one", 1),
    Three("three", 3),
    ;

    internal object Codec : WireEnumSerializer<PremoveMode>("PremoveMode", entries, One)
}

@Serializable
data class PiecePreferences(
    val set: String = "replaychess",
    val shadow: PieceShadow = PieceShadow.Classic,
    val size: PieceSize = PieceSize.Standard,
    val animation: PieceAnimation = PieceAnimation.Normal,
    val materialDiff: Boolean = true,
)

@Serializable(with = PieceShadow.Codec::class)
enum class PieceShadow(override val key: String) : WireKey {
    Classic("classic"),
    Flat("flat"),
    ;

    internal object Codec : WireEnumSerializer<PieceShadow>("PieceShadow", entries, Classic)
}

@Serializable(with = PieceSize.Codec::class)
enum class PieceSize(override val key: String) : WireKey {
    Standard("standard"),
    Large("large"),
    ;

    internal object Codec : WireEnumSerializer<PieceSize>("PieceSize", entries, Standard)
}

@Serializable(with = PieceAnimation.Codec::class)
enum class PieceAnimation(override val key: String) : WireKey {
    Off("off"),
    Fast("fast"),
    Normal("normal"),
    ;

    internal object Codec : WireEnumSerializer<PieceAnimation>("PieceAnimation", entries, Normal)
}

@Serializable
data class SoundPreferences(
    /** 0 to 100. */
    val volume: Int = 60,
    val board: Boolean = true,
    val lowTimeTick: Boolean = true,
    val coachVoice: Boolean = true,
    /** `0.9`, `1` or `1.2`. */
    val voiceRate: String = "1",
    /** Vibration on moves and results. */
    val haptics: Boolean = true,
)

@Serializable
data class AppearancePreferences(
    val theme: ThemeChoice = ThemeChoice.System,
    val dimBoardInDark: Boolean = true,
    val motion: MotionChoice = MotionChoice.System,
    val language: String = "en",
    val singleKeyShortcuts: Boolean = true,
)

@Serializable(with = ThemeChoice.Codec::class)
enum class ThemeChoice(override val key: String) : WireKey {
    Light("light"),
    Dark("dark"),
    System("system"),
    ;

    internal object Codec : WireEnumSerializer<ThemeChoice>("ThemeChoice", entries, System)
}

/** The system's Remove Animations setting always wins, also over [Full] (ruling R14). */
@Serializable(with = MotionChoice.Codec::class)
enum class MotionChoice(override val key: String) : WireKey {
    System("system"),
    Reduce("reduce"),
    Full("full"),
    ;

    internal object Codec : WireEnumSerializer<MotionChoice>("MotionChoice", entries, System)
}

@Serializable
data class NotificationPreferences(
    val channels: NotificationChannels = NotificationChannels(),
    /** `08:00`, `13:00`, `19:00` or `21:30`, in the account's time zone. */
    val reminderTime: String = "19:00",
    val quietHours: QuietHours = QuietHours(),
)

@Serializable
data class NotificationChannels(
    val challenge: ChannelChoice = ChannelChoice(push = true, email = false),
    @SerialName("tournament_start")
    val tournamentStart: ChannelChoice = ChannelChoice(push = true, email = true),
    @SerialName("tournament_new")
    val tournamentNew: ChannelChoice = ChannelChoice(push = false, email = false),
    @SerialName("review_ready")
    val reviewReady: ChannelChoice = ChannelChoice(push = true, email = false),
    @SerialName("mistakes_due")
    val mistakesDue: ChannelChoice = ChannelChoice(push = true, email = false),
    @SerialName("weekly_progress")
    val weeklyProgress: ChannelChoice = ChannelChoice(push = false, email = true),
    @SerialName("product_news")
    val productNews: ChannelChoice = ChannelChoice(push = false, email = false),
)

@Serializable
data class ChannelChoice(val push: Boolean = false, val email: Boolean = false)

@Serializable
data class QuietHours(val enabled: Boolean = true, val start: String = "22:00", val end: String = "08:00")

/** The answer to the AI coach question (ruling R16). The server sets [at] and refuses the coach without a current yes. */
@Serializable
data class AiPreferences(
    val permission: AiPermission = AiPermission.Unset,
    /** Version of the text the answer was given to. */
    val version: Int = 0,
    val at: String? = null,
) {
    val allowed: Boolean get() = permission == AiPermission.Allowed && version >= CURRENT_VERSION

    companion object {
        /** `AI_PERMISSION_VERSION` of the contracts: a higher number asks everyone again. */
        const val CURRENT_VERSION = 1
    }
}

@Serializable(with = AiPermission.Codec::class)
enum class AiPermission(override val key: String) : WireKey {
    Unset("unset"),
    Allowed("allowed"),
    Declined("declined"),
    ;

    internal object Codec : WireEnumSerializer<AiPermission>("AiPermission", entries, Unset)
}

/** The Play hub's last choices. Null: never chosen, the hub's default applies. Text and numbers as on the wire. */
@Serializable
data class PlayPreferences(
    val lastTab: String? = null,
    val tc: String? = null,
    val botStrength: Int? = null,
    val friendStart: String? = null,
    val friendRated: Boolean? = null,
    val onlinePosition: String? = null,
    val colorBot: String? = null,
    val colorOnline: String? = null,
)

/**
 * Settings of this phone. They are never sent to the server and survive a sign-out. Times are epoch milliseconds.
 *
 * Kept in the Preferences DataStore [FILE], the only file of the app that Android backs up (`data_extraction_rules.xml` in
 * `:app`). Never put a token, a name or an address in it.
 */
@Serializable
data class DevicePreferences(
    /** Ask again about notifications after this time. */
    val notificationPromptSnoozedUntil: Long? = null,
    /** The question about notifications came up by itself once. It does not do that again. */
    val notificationPromptShown: Boolean = false,
    /** Push was switched off for this phone, whatever the system permission says. */
    val pushOff: Boolean = false,
    /** Do not offer to change the time zone before this time. */
    val timeZonePromptSnoozedUntil: Long? = null,
    /** Both stay off until the person allows them (`11` section 13). */
    val analyticsAllowed: Boolean = false,
    val replayAllowed: Boolean = false,
    /** When the person answered the consent card; null: not asked yet. */
    val consentAnsweredAt: Long? = null,
    /** `user.ref` of everyone who pressed "Not Now" on the plan step: no endpoint knows it. */
    val planDeclinedBy: List<String> = emptyList(),
    /** The last notices about planned work that were closed, and in which state each one was. */
    val closedNotices: List<String> = emptyList(),
    /** The version in the store whose banner was closed. */
    val closedVersion: String? = null,
) {
    companion object {
        const val FILE = "device_preferences"
    }
}
