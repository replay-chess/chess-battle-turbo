package tech.playchess.replaychess.feature.profile.edit

import java.text.Collator
import java.text.Normalizer
import java.util.Locale

/** The rules of the name and the bio (`packages/contracts/src/http/profile.rules.ts`). The server checks them again. */
internal object ProfileRules {
    const val NAME_MIN = 3
    const val NAME_MAX = 24
    const val BIO_MAX = 160

    private val spaces = Regex("\\s+")
    private val lines = Regex("\\s*[\\r\\n]+\\s*")
    private val nameLetters = Regex("[\\p{L}\\p{N} .\\-]+")
    private val link = Regex(
        "(?:[a-z][a-z0-9+.\\-]*://|\\bwww\\.|[^\\s@]+@[^\\s@]+\\.[a-z]{2,}|\\b[a-z0-9\\-]{2,}\\." +
            "(?:com|net|org|io|gg|tv|me|co|app|dev|xyz|ly|link|info|biz|ru|cn|in|uk|de|fr|site|online|shop|click|top)\\b)",
        RegexOption.IGNORE_CASE,
    )

    /** What the server stores for [raw]. */
    fun name(raw: String): String = Normalizer.normalize(raw, Normalizer.Form.NFC).trim().replace(spaces, " ")

    fun nameProblem(raw: String): String? {
        val name = name(raw)
        return when {
            name.length < NAME_MIN -> "Use at least 3 characters."
            name.length > NAME_MAX -> "Use 24 characters or fewer."
            !nameLetters.matches(name) -> "Letters, numbers, spaces, dots and dashes only."
            else -> null
        }
    }

    fun bio(raw: String): String = raw.replace(lines, " ").trim()

    fun bioProblem(raw: String): String? {
        val bio = bio(raw)
        return when {
            bio.length > BIO_MAX -> "Keep it to 160 characters."
            link.containsMatchIn(bio) -> "No links in your bio."
            else -> null
        }
    }
}

internal object Countries {
    data class Country(val code: String, val name: String)

    /** Every country by its English name: the app speaks English. */
    val all: List<Country> by lazy {
        val order = Collator.getInstance(Locale.ENGLISH)
        Locale.getISOCountries().map { Country(it, name(it)) }.sortedWith { a, b -> order.compare(a.name, b.name) }
    }

    /** [code] itself when it is none that the phone knows. */
    fun name(code: String): String =
        if (code.length == 2 && code.all { it in 'A'..'Z' }) Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.ENGLISH) else code

    fun search(typed: String): List<Country> {
        val text = plain(typed.trim())
        if (text.isEmpty()) return all
        return all.filter { text in plain(it.name) || it.code.equals(text, ignoreCase = true) }
    }

    /** Without accents, so that "cote" finds Côte d’Ivoire. */
    private fun plain(text: String): String =
        Normalizer.normalize(text, Normalizer.Form.NFD).replace(accents, "").replace('’', '\'').lowercase(Locale.ROOT)

    private val accents = Regex("\\p{M}+")
}
