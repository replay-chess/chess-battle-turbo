package tech.playchess.replaychess.push

import android.content.Intent
import tech.playchess.replaychess.core.data.push.PushChannel

/** The data of a push message (`10` section 9.5). The server sends no ready-made notification: the app builds it. */
data class PushMessage(
    val id: String,
    val kind: String,
    /** A path of our site. */
    val url: String,
    /** Proves to the server that the click belongs to a message it sent. */
    val signature: String,
    val title: String,
    val body: String,
    /** A new message with the same tag replaces the old one. */
    val tag: String,
) {
    val channel: PushChannel get() = PushChannel.ofKind(kind)

    companion object {
        /** Null: not a message of ours, or a version this app cannot read. */
        fun parse(data: Map<String, String>): PushMessage? {
            if (data["v"] != "1") return null
            val kind = data["kind"]?.takeIf(String::isNotBlank) ?: return null
            return PushMessage(
                id = data["id"]?.takeIf(String::isNotBlank) ?: return null,
                kind = kind,
                url = data["url"].orEmpty(),
                signature = data["sig"].orEmpty(),
                title = data["title"]?.takeIf(String::isNotBlank) ?: return null,
                body = data["body"].orEmpty(),
                tag = data["tag"]?.takeIf(String::isNotBlank) ?: kind.lowercase(),
            )
        }
    }
}

/** What the tapped notification hands to the activity. */
data class PushTap(val id: String, val signature: String, val url: String) {
    fun write(intent: Intent): Intent = intent.putExtra(ID, id).putExtra(SIGNATURE, signature).putExtra(URL, url)

    companion object {
        private const val ID = "rc.push.id"
        private const val SIGNATURE = "rc.push.sig"
        private const val URL = "rc.push.url"

        fun read(intent: Intent): PushTap? {
            val id = intent.getStringExtra(ID) ?: return null
            return PushTap(id, intent.getStringExtra(SIGNATURE).orEmpty(), intent.getStringExtra(URL).orEmpty())
        }
    }
}
