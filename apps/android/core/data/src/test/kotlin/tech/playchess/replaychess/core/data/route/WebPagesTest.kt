package tech.playchess.replaychess.core.data.route

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiContract
import java.io.File

/** The pages of the web app itself: a page that is added there has to be sorted here. */
class WebPagesTest {
    private val parser = RouteParser("https://www.playchess.tech")

    private val pages: List<String> by lazy {
        val app = File(ApiContract.repository, "apps/web/app")
        app.walk().filter { it.name == "page.tsx" }.map { page ->
            val folders = checkNotNull(page.parentFile).relativeTo(app).path.split('/').filter { it.isNotEmpty() && !it.startsWith("(") }
            "/" + folders.joinToString("/")
        }.distinct().sorted().toList()
    }

    private fun example(page: String): String = page
        .replace("[...rest]", "factor-one").replace("/join/[code]", "/join/8KQ2XM7P").replace("/friend/[code]", "/friend/8KQ2XM7P")
        .replace("/join-tournament/[tournamentReferenceId]", "/join-tournament/8KQ2XM7P")
        .replace("[code]", "8kq2xm7p").replace("[letter]", "c").replace("[username]", "tal_fan").replace("[pattern]", "fork")
        .replace("[ref]", REF).replace(Regex("""\[\w*Id]"""), REF).replace("[step]", "goals").replace("[slug]", "opera-game")

    @Test
    fun `every page of the web app is a screen or stays on the web on purpose`() {
        assertTrue("${pages.size}", pages.size > 90)
        val problems = pages.filter { page -> ONLY_ON_THE_WEB.none { page == it || page.startsWith("$it/") } }
            .map(::example).filter { !isScreen(NEEDS_MORE[it] ?: it) }
        assertEquals(emptyList<String>(), problems)
    }

    @Test
    fun `the pages that stay on the web are no screens`() {
        val stay = pages.filter { page -> ONLY_ON_THE_WEB.any { page == it || page.startsWith("$it/") } }.map(::example)
        assertEquals(emptyList<String>(), stay.filter(::isScreen))
    }

    @Test
    fun `every path that a link opens in the app has a screen`() {
        val source = File(ApiContract.repository, "apps/web/lib/native/association.ts").readText()
        val list = source.substringAfter("APP_LINK_PATHS").substringAfter('[').substringAfter('[').substringBefore("\n];")
        val families = Regex("\"(/[^\"]+)\"").findAll(list).map { it.groupValues[1].removeSuffix("*") }.toList()
        assertTrue("$families", families.size > 25)
        val screens = RouteSamples.all.mapNotNull { it.webPath } + ALSO_UNDERSTOOD
        val without = families.filter { family -> family != "/native/lichess" && family != SHARED_REVIEW && screens.none { it.startsWith(family) && isScreen(it) } }
        assertEquals(emptyList<String>(), without)
    }

    private fun isScreen(link: String): Boolean = parser.route(link).let { it != null && it !is AppRoute.NotFound }

    private companion object {
        const val REF = "cmdh0abcdefghijklmnopqrst"

        /** These mean nothing without a query. */
        val NEEDS_MORE = mapOf("/practice" to "/practice?game=$REF&ply=3")

        /** Shared reviews are a page of the web: it is shown in the browser over the app. */
        const val SHARED_REVIEW = "/r/"

        /** Older addresses, which the web app redirects. */
        val ALSO_UNDERSTOOD = listOf(
            "/challenge/new", "/join/8KQ2XM7P", "/join-tournament/$REF", "/analysis/$REF", "/u/tal_fan", "/p/tal_fan", "/@tal_fan", "/queue",
        )

        val ONLY_ON_THE_WEB = listOf(
            // Marketing and the press.
            "/about", "/blog", "/careers", "/community", "/press",
            // For us, and for the browser itself.
            "/admin", "/dev", "/docs/api", "/legacy", "/maintenance", "/offline", "/too-many-requests", "/email/unsubscribe",
            // Signing in is one flow in the app, without these steps.
            "/sso-callback", "/sign-out",
            // Paying on the web, and the address that Google Play shows for deleting an account.
            "/checkout/activating", "/delete-account",
            // Old addresses that need the database to find the new one.
            "/tournament/[tournamentReferenceId]",
        )
    }
}
