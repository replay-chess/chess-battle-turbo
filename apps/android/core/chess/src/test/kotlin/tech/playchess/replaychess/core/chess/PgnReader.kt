package tech.playchess.replaychess.core.chess

import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import kotlin.test.assertNotNull

/** Reads the PGN files of the tests: one game, no variations. The app itself never reads PGN. */
class PgnReader(text: String) {
    val tags: Map<String, String> = Regex("^\\[(\\w+) \"(.*)\"]$", RegexOption.MULTILINE).findAll(text)
        .associate { it.groupValues[1] to it.groupValues[2].replace("\\\"", "\"").replace("\\\\", "\\") }

    val sans: List<String> = text.lines().filterNot { it.startsWith("[") }.joinToString(" ")
        .replace(Regex("\\{[^}]*}"), " ")
        .split(Regex("\\s+"))
        .filterNot { it.isEmpty() || it in RESULTS || Regex("\\d+\\.+").matches(it) }

    val startFen: String get() = tags["FEN"] ?: INITIAL_FEN

    val line: GameLine by lazy { assertNotNull(GameLine.replaySan(startFen, sans), "the moves of ${tags["Event"]}") }

    private companion object {
        val RESULTS = setOf("*", "1-0", "0-1", "1/2-1/2")
    }
}
