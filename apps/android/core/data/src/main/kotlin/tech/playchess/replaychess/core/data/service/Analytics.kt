package tech.playchess.replaychess.core.data.service

/**
 * Product analytics. Nothing is collected before the person allows it (`11` section 13), so callers never check the consent
 * themselves. No names, addresses or game text in [track].
 */
interface Analytics {
    /** [name] and the keys of [properties] are the ones of `packages/analytics`. */
    fun track(name: String, properties: Map<String, Any?> = emptyMap())

    /** [path]: the web path without references, such as `/review/[ref]`. */
    fun screen(path: String)

    /** [userRef]: `user.ref`, never an address or a Clerk id. */
    fun identify(userRef: String)

    /** Forgets the person: sign-out, or the consent was withdrawn. */
    fun reset()
}
