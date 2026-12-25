package tech.playchess.replaychess.feature.play.challenge

import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton
import tech.playchess.replaychess.core.data.model.CreatedChallenge
import tech.playchess.replaychess.core.data.service.SignOutStep

/**
 * What only the answer to "Create Challenge Link" knows: the address with its origin, and for whom the link was made. Another
 * start of the app builds the address from the code.
 */
@Singleton
internal class ChallengeLinks @Inject constructor() : SignOutStep {
    data class Made(val created: CreatedChallenge, val opponent: String?)

    private val made = ConcurrentHashMap<String, Made>()

    fun remember(created: CreatedChallenge, opponent: String?) {
        made[created.code] = Made(created, opponent)
    }

    operator fun get(code: String): Made? = made[code]

    override suspend fun onSignOut() = made.clear()
}
