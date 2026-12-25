package tech.playchess.replaychess.core.chess.review

/**
 * The server's verdict on a move, in the order of its codes: [code] 1 is brilliant, 12 a blunder. The app shows it and never
 * grades a move itself. [key] is also the name of the icon and of the colour.
 */
enum class MoveGrade(val letter: Char) {
    BRILLIANT('B'),
    GREAT('G'),
    BEST('b'),
    EXCELLENT('E'),
    GOOD('g'),
    BOOK('k'),
    FORCED('F'),
    INTERESTING('N'),
    INACCURACY('I'),
    MISTAKE('M'),
    MISS('S'),
    BLUNDER('X'),
    ;

    val code: Int get() = ordinal + 1

    val key: String get() = name.lowercase()

    /** "Brilliant". */
    val label: String get() = name.lowercase().replaceFirstChar(Char::uppercaseChar)

    companion object {
        private const val UNGRADED = '.'

        /** Null for the "not graded yet" of the code 0, and for a code that this version does not know. */
        fun ofCode(code: Int): MoveGrade? = entries.getOrNull(code - 1)

        fun ofKey(key: String): MoveGrade? = entries.firstOrNull { it.key == key }

        /** Null for ".", and for a letter that this version does not know. */
        fun ofLetter(letter: Char): MoveGrade? = entries.firstOrNull { it.letter == letter }

        /** The `j` of a review: one letter for each ply. */
        fun decode(letters: String): List<MoveGrade?> = letters.map(::ofLetter)

        fun encode(grades: List<MoveGrade?>): String = String(CharArray(grades.size) { grades[it]?.letter ?: UNGRADED })
    }
}
