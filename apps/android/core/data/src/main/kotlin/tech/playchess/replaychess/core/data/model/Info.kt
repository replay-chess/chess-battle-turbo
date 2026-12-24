@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

// Help, legal texts, support, search, the state of the service.

/** `GET /api/help?platform=android`. */
@Serializable
data class HelpCenter(
    val platform: String = "android",
    val topics: LenientList<HelpTopic> = emptyList(),
    val answers: LenientList<HelpAnswer> = emptyList(),
    val popular: LenientList<PopularHelp> = emptyList(),
)

@Serializable
data class HelpTopic(val id: String, val name: String, val description: String = "")

/** [topic] is the id of a [HelpTopic]. */
@Serializable
data class HelpAnswer(
    val id: String,
    val topic: String = "",
    val q: String,
    val a: String,
    val links: LenientList<HelpLink> = emptyList(),
)

@Serializable
data class HelpLink(val label: String, val href: String)

@Serializable
data class PopularHelp(
    val id: String,
    val label: String,
    val title: String,
    val body: String = "",
    val href: String = "",
    val signedInHref: String? = null,
)

@Serializable(with = LegalPage.Codec::class)
enum class LegalPage(override val key: String) : WireKey {
    Terms("terms"),
    Privacy("privacy"),
    Cookies("cookies"),
    Licenses("licenses"),
    DeleteAccount("delete-account"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<LegalPage>("LegalPage", entries, Unknown)
}

/** `GET /api/content/legal/{id}`: a legal text for a native screen. */
@Serializable
data class LegalText(
    val id: LegalPage = LegalPage.Unknown,
    val audience: String = "app",
    val title: String,
    val description: String = "",
    val updated: String? = null,
    val effective: String? = null,
    val sections: List<LegalSection> = emptyList(),
)

@Serializable
data class LegalSection(val id: String = "", val title: String = "", val blocks: List<LegalBlock> = emptyList())

@Serializable
@JsonClassDiscriminator("kind")
sealed interface LegalBlock {
    @Serializable
    @SerialName("paragraph")
    data class Paragraph(val runs: List<LegalRun> = emptyList()) : LegalBlock

    @Serializable
    @SerialName("list")
    data class Bullets(val items: List<List<LegalRun>> = emptyList()) : LegalBlock

    @Serializable
    @SerialName("table")
    data class Table(
        val caption: String = "",
        val head: List<String> = emptyList(),
        /** Rows, cells, runs. */
        val rows: List<List<List<LegalRun>>> = emptyList(),
    ) : LegalBlock

    /** A kind this version cannot show: offer the web page. */
    @Serializable
    @SerialName("unknown")
    data object Unknown : LegalBlock
}

/** Text, or a link when [href] is there. */
@Serializable
data class LegalRun(val text: String, val href: String? = null)

@Serializable(with = ContactTopic.Codec::class)
enum class ContactTopic(override val key: String) : WireKey {
    Billing("billing"),
    Importing("importing"),
    Coach("coach"),
    Bug("bug"),
    Other("other"),
    ;

    internal object Codec : WireEnumSerializer<ContactTopic>("ContactTopic", entries, Other)
}

/** Body of `POST /api/contact`. */
@Serializable
data class ContactMessage(
    val name: String,
    val email: String,
    val topic: ContactTopic,
    val message: String,
    val context: ContactContext? = null,
)

/** [path]: the web path of the screen; [ref]: the reference of an error. */
@Serializable
data class ContactContext(val path: String? = null, val ref: String? = null)

@Serializable
data class ContactReceipt(val reference: String)

@Serializable(with = SearchKind.Codec::class)
enum class SearchKind(override val key: String) : WireKey {
    Page("page"),
    Help("help"),
    Legend("legend"),
    Position("position"),
    Opening("opening"),
    Game("game"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<SearchKind>("SearchKind", entries, Unknown)
}

/** `GET /api/search`, `GET /api/me/search`. */
@Serializable
data class SearchResults(val results: LenientList<SearchResult> = emptyList())

/** [href] is a web path. */
@Serializable
data class SearchResult(
    val type: SearchKind = SearchKind.Unknown,
    val ref: String,
    val title: String,
    val subtitle: String = "",
    val href: String,
    val fen: String? = null,
)

@Serializable(with = ReturnTargetKind.Codec::class)
enum class ReturnTargetKind(override val key: String) : WireKey {
    LegendPosition("legend_position"),
    Legend("legend"),
    Opening("opening"),
    Challenge("challenge"),
    Page("page"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<ReturnTargetKind>("ReturnTargetKind", entries, Unknown)
}

/** `GET /api/return-target`: what a web path shows, for the sign-in screen. */
@Serializable
data class ReturnTarget(
    val kind: ReturnTargetKind = ReturnTargetKind.Unknown,
    val label: String,
    val detail: String? = null,
    /** `play`, `open`, `review` or `join`. */
    val verb: String = "open",
    val fen: String? = null,
    /** `white` or `black`. */
    val orientation: String? = null,
)

@Serializable(with = NoticeMode.Codec::class)
enum class NoticeMode(override val key: String) : WireKey {
    Scheduled("scheduled"),
    Active("active"),
    Resolved("resolved"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<NoticeMode>("NoticeMode", entries, Unknown)
}

@Serializable(with = NoticeArea.Codec::class)
enum class NoticeArea(override val key: String) : WireKey {
    All("all"),
    Online("online"),
    Coach("coach"),
    Import("import"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<NoticeArea>("NoticeArea", entries, Unknown)
}

/** Planned work on the server. */
@Serializable
data class SystemNotice(
    val v: Int = 1,
    val id: String,
    val mode: NoticeMode = NoticeMode.Unknown,
    val startsAt: String,
    val endsAt: String,
    val message: String = "",
    val affects: List<NoticeArea> = emptyList(),
    val statusUrl: String? = null,
) {
    /** The whole service is down now: the app shows the maintenance screen. */
    val closesApp: Boolean get() = mode == NoticeMode.Active && NoticeArea.All in affects
}

/** `GET /api/system/notice`. */
@Serializable
data class SystemInfo(val notice: SystemNotice? = null, val clients: ClientVersions? = null)

@Serializable
data class ClientVersions(val ios: ClientVersion = ClientVersion(), val android: ClientVersion = ClientVersion())

/** [min]: older versions are refused with 426. */
@Serializable
data class ClientVersion(val min: String? = null, val latest: String? = null, val storeUrl: String? = null)

/** `GET /api/health`: only to find out if the server can be reached. */
@Serializable
data class Health(val ok: Boolean = false, val buildId: String = "", val env: String = "", val time: String = "")

/** `GET /api/socket-token`. [expiresAt] is in unix **seconds**. */
@Serializable
data class SocketToken(val token: String, val expiresAt: Long)

@Serializable
data class ConsentChoice(
    val v: Int = 1,
    val analytics: Boolean = false,
    val replay: Boolean = false,
    val marketing: Boolean = false,
    /** Set by the server. */
    val at: String = "",
    val source: String = "app",
)

/** `GET` and `PUT /api/consent`. Null: this account never answered. */
@Serializable
data class ConsentAnswer(val consent: ConsentChoice? = null)

@Serializable(with = ConsentMethod.Codec::class)
enum class ConsentMethod(override val key: String) : WireKey {
    AcceptAll("accept_all"),
    Reject("reject"),
    Save("save"),
    ;

    internal object Codec : WireEnumSerializer<ConsentMethod>("ConsentMethod", entries, Save)
}

/** Body of `PUT /api/consent`. The app never records the screen and sends no marketing mail (ruling R32). */
@Serializable
data class ConsentRequest(
    val v: Int = 1,
    val analytics: Boolean,
    val replay: Boolean = false,
    val marketing: Boolean = false,
    val method: ConsentMethod,
    val source: String = "app",
    /** 16 letters, digits, "-" or "_": only while signed out. */
    val anonId: String? = null,
)
