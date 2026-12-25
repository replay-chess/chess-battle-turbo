package tech.playchess.replaychess.core.chess.train

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Golden
import tech.playchess.replaychess.core.chess.boolean
import tech.playchess.replaychess.core.chess.child
import tech.playchess.replaychess.core.chess.childOrNull
import tech.playchess.replaychess.core.chess.intOrNull
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rating.GlickoState
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.stringOrNull
import tech.playchess.replaychess.core.chess.strings
import kotlin.test.assertNotNull

/** The session fixtures of the web's contracts: three moves of the player's own games, and a puzzle stream. */
object TrainItems {
    val json: JsonObject = Golden.json("train.json").jsonObject
    val bank: List<Exercise> = json.child("bank").objects("items").map(::exercise)
    val puzzles: List<Exercise> = json.child("puzzles").objects("items").map(::exercise)
    val more: List<Exercise> = json.child("extend").objects("items").map(::exercise)
    val rating: GlickoState = json.child("puzzles").child("header").child("rating").let {
        GlickoState(it.string("value").toDouble(), it.string("rd").toDouble(), it.string("vol").toDouble())
    }

    fun exercise(item: JsonObject): Exercise {
        val text = item.child("text")
        return Exercise(
            id = item.stringOrNull("itemId").orEmpty(),
            kind = ExerciseKind.valueOf(item.string("kind").uppercase()),
            fen = item.string("fen"),
            setup = item.strings("setup").firstOrNull(),
            solution = item.strings("solution"),
            accept = item.strings("accept"),
            lastMove = (item["lastMove"] as? JsonArray)
                ?.map { checkNotNull(Square.parse(it.jsonPrimitive.content)) }
                ?.let { it[0] to it[1] },
            rating = item.intOrNull("rating"),
            gameMove = item.childOrNull("context")?.string("playedUci"),
            isSecondPass = item.intOrNull("pass") == 2,
            words = ExerciseWords(
                hint = text.string("hint"),
                stepHints = if ("stepHints" in text) text.strings("stepHints") else emptyList(),
                correct = text.string("correct"),
                wrongGameMove = text.stringOrNull("wrongGameMove"),
                isVerified = text.boolean("verified"),
            ),
        )
    }
}

fun prepared(exercise: Exercise): PreparedExercise = assertNotNull(PreparedExercise.of(exercise), exercise.id)

fun PreparedExercise.play(vararg events: ExerciseEvent, from: ExerciseRun = ExerciseRun.start(this)): ExerciseRun =
    events.fold(from) { run, event -> run.after(event, this) }

fun PreparedExercise.view(run: ExerciseRun): ExerciseView = ExerciseView.of(this, run)
