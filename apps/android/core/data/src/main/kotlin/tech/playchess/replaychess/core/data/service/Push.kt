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
