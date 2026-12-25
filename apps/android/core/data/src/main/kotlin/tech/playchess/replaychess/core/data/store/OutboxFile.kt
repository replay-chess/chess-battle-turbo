package tech.playchess.replaychess.core.data.store

import androidx.core.database.sqlite.transaction
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.OutboxEntry
import javax.inject.Inject

/** [number] is another one after every write, so an entry that was replaced while it was sent is not deleted with the old one. */
internal data class OutboxRow(val entry: OutboxEntry, val number: Long)

/** The queue of each account in the database. */
internal class OutboxFile @Inject constructor(private val file: DataFile) {
    fun put(owner: String, entry: OutboxEntry) = file.writableDatabase.transaction {
        execSQL(
            "INSERT OR REPLACE INTO outbox (owner, id, stream, payload, at, number) " +
                "VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM outbox))",
            arrayOf<Any>(owner, entry.id, entry.stream, entry.payload.toString(), entry.at),
        )
        execSQL(
            "DELETE FROM outbox WHERE owner = ?1 AND id IN " +
                "(SELECT id FROM outbox WHERE owner = ?1 ORDER BY at DESC, number DESC LIMIT -1 OFFSET $MOST_ENTRIES)",
            arrayOf(owner),
        )
    }

    /** Oldest first. */
    fun rows(owner: String, stream: String? = null): List<OutboxRow> = file.readableDatabase.query(
        "outbox",
        arrayOf("id", "stream", "payload", "at", "number"),
        if (stream == null) "owner = ?" else "owner = ? AND stream = ?",
        listOfNotNull(owner, stream).toTypedArray(),
        null,
        null,
        "at, number",
    ).use {
        buildList {
            while (it.moveToNext()) {
                val payload = runCatching { RcJson.parseToJsonElement(it.getString(2)).jsonObject }.getOrDefault(JsonObject(emptyMap()))
                add(OutboxRow(OutboxEntry(it.getString(0), it.getString(1), payload, it.getLong(3)), it.getLong(4)))
            }
        }
    }

    fun remove(owner: String, rows: List<OutboxRow>) = file.writableDatabase.transaction {
        for (row in rows) delete("outbox", "owner = ? AND id = ? AND number = ?", arrayOf(owner, row.entry.id, "${row.number}"))
    }

    fun clear(owner: String) {
        file.writableDatabase.delete("outbox", "owner = ?", arrayOf(owner))
    }

    fun count(owner: String): Int = file.readableDatabase.compileStatement("SELECT COUNT(*) FROM outbox WHERE owner = ?").use {
        it.bindString(1, owner)
        it.simpleQueryForLong().toInt()
    }

    private companion object {
        const val MOST_ENTRIES = 500
    }
}
