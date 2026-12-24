package tech.playchess.replaychess.core.chess.rules

/** Short texts about a game that are the same everywhere in the app. */
object Descriptions {
    /** "King selected · castling long is legal", or null when the piece is no king that can castle now. */
    fun selectionHint(chess: Chess, square: Square): String? {
        val piece = chess[square] ?: return null
        if (piece.kind != PieceKind.KING || piece.side != chess.turn) return null
        val wings = chess.legalMoves(square).mapNotNull { it.castling }.toSet()
        return when {
            wings.size == 2 -> "King selected · castling both ways is legal"
            Wing.QUEENSIDE in wings -> "King selected · castling long is legal"
            Wing.KINGSIDE in wings -> "King selected · castling short is legal"
            else -> null
        }
    }

    /** "rated" or "casual". */
    fun ratedWord(rated: Boolean): String = if (rated) "rated" else "casual"

    /** "C41 · Philidor Defense". */
    fun openingHeader(eco: String?, name: String): String = joinParts(eco, name)

    /** "C41 · Philidor · Morphy vs Duke Karl / Count Isouard 1858". */
    fun legendHeader(eco: String?, opening: String?, white: String, black: String, year: Int?): String =
        joinParts(eco, opening, "$white vs $black" + if (year != null && year != 0) " $year" else "")

    private fun joinParts(vararg parts: String?): String = parts.filterNot { it.isNullOrEmpty() }.joinToString(" · ")

    /** "vs Engine 1400 · unrated". */
    fun botHeader(elo: Int): String = "vs Engine $elo · unrated"

    /** The right header of a game between people. [rated] is null for old games, which say only "unrated". */
    fun liveHeader(control: TimeControl?, isFriendGame: Boolean, isSpectator: Boolean, isRematch: Boolean, rated: Boolean?): String {
        val label = TimeControl.fullLabel(control)
        return when {
            isSpectator -> "Watching · $label"
            isRematch -> joinParts("Rematch", label, rated?.let(::ratedWord))
            rated != null -> "$label · ${ratedWord(rated)}"
            isFriendGame -> "Friend game · ${control?.label ?: "untimed"}"
            else -> "$label · unrated"
        }
    }

    /** "Only kings left", "King and bishop vs king": the side with more pieces comes first. */
    fun material(fen: String): String {
        val pieces = Fen.placement(fen).values.filter { it.kind != PieceKind.KING }
        if (pieces.isEmpty()) return "Only kings left"
        fun names(side: Side) = pieces.filter { it.side == side }.map { it.kind.label }.sorted()
        val white = names(Side.WHITE)
        val black = names(Side.BLACK)
        val (first, second) = if (white.size >= black.size) white to black else black to white
        fun side(names: List<String>) = (listOf("king") + names).joinToString(" and ")
        return "${side(first)} vs ${side(second)}".replaceFirstChar { it.uppercaseChar() }
    }

    /** One or two letters for a player without a picture: "martin_k" is "MK", "knightowl_88" is "KN". */
    fun initials(name: String): String {
        val words = name.trim().split(WORD_GAPS).filter { word -> word.any { it.isLetter() } }
        val letters = if (words.size >= 2) "${words[0].first()}${words[1].first()}" else (words.firstOrNull() ?: "?").take(2)
        return letters.uppercase()
    }

    private val WORD_GAPS = Regex("[\\s_.-]+")
}
