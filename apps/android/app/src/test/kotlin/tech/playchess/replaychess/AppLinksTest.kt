package tech.playchess.replaychess

import org.w3c.dom.Element
import tech.playchess.replaychess.core.data.route.RouteParser
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The manifest claims what the site offers: `APP_LINK_PATHS` of `apps/web/lib/native/association.ts` is the one list. */
class AppLinksTest {
    private val filters: List<List<Map<String, String>>> = run {
        val factory = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        val document = factory.newDocumentBuilder().parse(File("src/main/AndroidManifest.xml"))
        document.getElementsByTagName("intent-filter").elements().map { filter ->
            filter.getElementsByTagName("data").elements().map { data ->
                (0 until data.attributes.length).associate { i ->
                    data.attributes.item(i).let { it.localName to it.nodeValue }
                }
            }
        }
    }

    private fun values(name: String) = filters.flatten().mapNotNull { it[name] }

    @Test
    fun `the paths are those of the web app`() {
        val source = File("../../web/lib/native/association.ts").readText()
        val list = source.substringAfter("APP_LINK_PATHS").substringAfter("[\n").substringBefore("\n];")
        val offered = Regex("\"([^\"]+)\"").findAll(list).map { it.groupValues[1] }.toSet()
        assertTrue(offered.size > 20, "the list could not be read")
        assertEquals(offered, (values("pathPrefix").map { "$it*" } + values("path")).toSet())
    }

    @Test
    fun `hosts and schemes of ruling R23`() {
        assertEquals(setOf("www.playchess.tech", "\${siteHost}"), values("host").toSet())
        assertEquals(setOf("https", RouteParser.APP_SCHEME, "\${applicationId}"), values("scheme").toSet())
        assertEquals(RouteParser.APP_ID_SCHEME, BuildConfig.APPLICATION_ID)
    }

    private fun org.w3c.dom.NodeList.elements(): List<Element> = (0 until length).map { item(it) as Element }
}
