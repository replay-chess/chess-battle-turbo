package tech.playchess.replaychess.core.chess.game

import tech.playchess.replaychess.core.chess.rules.Side

/** Finds the moves in a sentence of the coach: "19.Qd2 lets Black play Rxf5." The web's `SanText`. */
object MoveProse {
    private val MOVE = Regex(
        """(?<![A-Za-z0-9])(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?""" +
            """(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9])""",
    )

    /**
     * @param text as written: "19.Qd2"
     * @param san the move alone, without its number, "+" and "#": "Qd2". Null for plain words
     */
    data class Part(val text: String, val san: String? = null)

    /**
     * The sentence in order, cut at its moves.
     *
     * @param pawnMoves "b3" reads like a square: it counts as a move only with a number, or when it is in this set
     */
    fun parts(sentence: String, pawnMoves: Set<String> = emptySet()): List<Part> = buildList {
        var start = 0
        for (match in MOVE.findAll(sentence)) {
            val san = bare(match.value)
            if (isPawnSquare(match.value) && san !in pawnMoves) continue
            if (start < match.range.first) add(Part(sentence.substring(start, match.range.first)))
            add(Part(match.value, san))
            start = match.range.last + 1
        }
        if (start < sentence.length) add(Part(sentence.substring(start)))
    }

    /** "19…Rxf5+" is "Rxf5". */
    fun bare(text: String): String = text.dropWhile { it.isDigit() || it == '.' || it == '…' || it.isWhitespace() }.trimEnd('+', '#')

    /** The number and the side in front of a move: "19." is White's move 19, "19…" and "19..." are Black's. */
    fun numberOf(text: String): Pair<Int, Side>? {
        val digits = text.takeWhile(Char::isDigit)
        val number = digits.toIntOrNull() ?: return null
        val rest = text.drop(digits.length)
        return number to if (rest.startsWith("…") || rest.startsWith("...")) Side.BLACK else Side.WHITE
    }

    private fun isPawnSquare(text: String): Boolean = text.trimEnd('+', '#').let { it.length == 2 && !it[0].isDigit() }
}
