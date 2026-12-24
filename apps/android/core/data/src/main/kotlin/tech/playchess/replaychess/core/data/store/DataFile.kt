package tech.playchess.replaychess.core.data.store

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import tech.playchess.replaychess.core.data.di.Storage
import javax.inject.Inject
import javax.inject.Singleton

/**
 * One small database for what must survive a restart: answers of the API and the outbox. Every row belongs to one account
 * (the Clerk user id). It is not in a backup. Call it from a background thread.
 */
@Singleton
internal class DataFile @Inject constructor(@Storage context: Context) :
    SQLiteOpenHelper(context, NAME, null, VERSION) {
    init {
        setWriteAheadLoggingEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE answer (owner TEXT NOT NULL, address TEXT NOT NULL, etag TEXT, body TEXT NOT NULL, saved INTEGER NOT NULL, " +
                "fixed INTEGER NOT NULL, PRIMARY KEY (owner, address)) WITHOUT ROWID",
        )
        db.execSQL(
            "CREATE TABLE outbox (owner TEXT NOT NULL, id TEXT NOT NULL, stream TEXT NOT NULL, payload TEXT NOT NULL, " +
                "at INTEGER NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (owner, id)) WITHOUT ROWID",
        )
    }

    /** A new version may drop the answers, but never the outbox: that is work the server does not have yet. */
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    /**
     * Takes what was deleted out of the files too. SQLite itself only marks the place as free, and its log keeps the old pages:
     * after a sign-out everything about the person could still be read there.
     */
    fun wipeDeleted() {
        val db = writableDatabase
        db.execSQL("VACUUM")
        db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
    }

    private companion object {
        const val NAME = "replaychess_data.db"
        const val VERSION = 1
    }
}

/** [fixed]: the server said this address never gets another answer. */
internal data class SavedAnswer(val etag: String?, val body: String, val savedAt: Long, val fixed: Boolean = false)

/** The answers of the API that the phone keeps, by account. Public answers belong to [PUBLIC]. */
internal class AnswerStore @Inject constructor(private val file: DataFile) {
    fun read(owner: String, address: String): SavedAnswer? = file.readableDatabase
        .query("answer", arrayOf("etag", "body", "saved", "fixed"), "owner = ? AND address = ?", arrayOf(owner, address), null, null, null)
        .use { if (it.moveToFirst()) SavedAnswer(it.getString(0), it.getString(1), it.getLong(2), it.getInt(3) == 1) else null }

    fun write(owner: String, address: String, answer: SavedAnswer) {
        if (answer.body.length > LARGEST_BODY) return
        file.writableDatabase.replaceOrThrow(
            "answer",
            null,
            ContentValues().apply {
                put("owner", owner)
                put("address", address)
                put("etag", answer.etag)
                put("body", answer.body)
                put("saved", answer.savedAt)
                put("fixed", if (answer.fixed) 1 else 0)
            },
        )
        trim(owner)
    }

    fun touch(owner: String, address: String, savedAt: Long) {
        file.writableDatabase.update(
            "answer",
            ContentValues().apply { put("saved", savedAt) },
            "owner = ? AND address = ?",
            arrayOf(owner, address),
        )
    }

    /** Sign-out. Also takes what the outbox has deleted out of the file. */
    fun clear() {
        file.writableDatabase.delete("answer", null, null)
        file.wipeDeleted()
    }

    private fun trim(owner: String) {
        file.writableDatabase.execSQL(
            "DELETE FROM answer WHERE owner = ?1 AND address IN " +
                "(SELECT address FROM answer WHERE owner = ?1 ORDER BY saved DESC LIMIT -1 OFFSET $MOST_ANSWERS)",
            arrayOf(owner),
        )
    }

    companion object {
        /** Not a Clerk id, so no account can have it. */
        const val PUBLIC = "public"
        const val MOST_ANSWERS = 200

        /** A row of SQLite is read through a window of 2 MB. */
        const val LARGEST_BODY = 900_000
    }
}
