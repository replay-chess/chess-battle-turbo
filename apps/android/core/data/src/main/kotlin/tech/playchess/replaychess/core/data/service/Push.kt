package tech.playchess.replaychess.core.data.service

/** Gets the Firebase token of this phone, so it can be registered with the server (`10` section 9.5). */
interface PushTokenSink {
    /** Called when Firebase hands out a new token. May come without a signed-in account: keep it for later. */
    fun onToken(token: String)
}

/** Whether a push message that has just arrived may be shown. */
interface PushGate {
    /**
     * Only while the person who is signed in gets the pushes of this phone. Somebody who signed out without a network is still
     * on the server's list, and what comes for them is nobody else's business.
     */
    suspend fun mayShow(): Boolean
}

/** Tells the server that a notification was opened (`POST /api/push/clicked`). */
interface PushClickReporter {
    fun onClicked(id: String, signature: String)
}

/** Where the Firebase token of this phone comes from. `:app` has the only one that knows Firebase. */
interface PushTokenSource {
    /** False in a build without Firebase. */
    val isAvailable: Boolean

    /** Null: there is none now, for example without a network or without Play services. */
    suspend fun token(): String?
}

enum class PushAllowance {
    /** The system has not asked yet: `AppRoute.NotificationPrompt` leads to its question. */
    Unasked,
    Allowed,

    /** Switched off in the system's settings, or the person said no to the system. */
    Blocked,
}

/** Push messages on this phone, for the question and for the settings. */
interface PushSwitch {
    /** False: this build has no push messages, so offer none. */
    val isAvailable: Boolean

    /** What the system allows. Ask again when the app comes back to the front. */
    suspend fun allowance(): PushAllowance

    /** The system has asked. It does so only once or twice in the life of an installation. */
    suspend fun systemHasAsked()

    /** Registers this phone with the server. Null: it did not work. Call it once the system allows notifications. */
    suspend fun turnOn(): PushOn?
}

/** [nextReminderAt]: when the next training reminder comes, ISO 8601. Null: none is planned. */
data class PushOn(val nextReminderAt: String?)
