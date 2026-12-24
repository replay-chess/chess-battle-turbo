package tech.playchess.replaychess.core.data.route

/** The shapes of references and codes in addresses. A value of the wrong shape is ignored, as on the web. */
object WebRef {
    /** A reference (`cuid`): games, sessions, old catalogue rows. */
    fun isRef(value: String): Boolean = REF.matches(value)

    /** Lower case words with dashes: legends, positions, openings, lessons, tournaments. */
    fun isSlug(value: String): Boolean = value.length <= 80 && SLUG.matches(value)

    fun isCardRef(value: String): Boolean = CARD.matches(value)

    /** A training theme: `fork`, `rc:timePressure`. */
    fun isTheme(value: String): Boolean = THEME.matches(value)

    fun isUsername(value: String): Boolean = USERNAME.matches(value)

    /** The stored form of a typed or pasted challenge or invite code, or null. */
    fun inviteCode(raw: String): String? = raw.replace(CODE_NOISE, "").uppercase().takeIf(CODE::matches)

    /** The stored form of a share code (`/s/`, `/r/`), which is lower case, or null. */
    fun shareCode(raw: String): String? = inviteCode(raw)?.lowercase()

    private val REF = Regex("c[a-z0-9]{20,31}")
    private val SLUG = Regex("[a-z0-9]+(?:-[a-z0-9]+)*")
    private val CARD = Regex("[mpo]_[A-Za-z0-9]{1,24}")
    private val THEME = Regex("(rc:)?[A-Za-z0-9]{2,30}")
    private val USERNAME = Regex("[A-Za-z0-9][A-Za-z0-9_]{2,19}")
    private val CODE = Regex("[0-9A-HJKMNP-TV-Z]{8}")
    private val CODE_NOISE = Regex("[\\s-]+")
}
