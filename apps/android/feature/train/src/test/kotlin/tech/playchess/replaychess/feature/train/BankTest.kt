package tech.playchess.replaychess.feature.train

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.model.BankStart
import tech.playchess.replaychess.core.data.model.BankState
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankView
import tech.playchess.replaychess.core.realtime.user.UserEvent
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class BankTest {
    // The rules

    @Test
    fun `the five cases of the big button`() = bench {
        val page = bank().let { it.copy(counts = it.counts.copy(due = 3), start = BankStart.New(3)) }
        val none = BankFilter()
        val theme = BankFilter(theme = page.rows[0].theme.key)
        val due = page.rows.filter { it.isDue }.take(1)
        val later = page.rows.filter { !it.isDue }.take(2)
        fun title(p: tech.playchess.replaychess.core.data.model.BankPage, pool: List<tech.playchess.replaychess.core.data.model.BankRow>, filter: BankFilter) =
            BankRules.button(p, pool, BankView.All, filter)?.title
        assertEquals("Review 3 Due · ~2 min", title(page, page.rows, none))
        val resumed = page.copy(start = BankStart.Resume("cabc", remaining = 4, total = 6))
        assertEquals(BankButton.Resume("cabc", "Continue Review · 4 Left · ~3 min"), BankRules.button(resumed, page.rows, BankView.All, none))
        assertEquals("Review 1 Due · ~1 min", title(page, due, theme))
        assertEquals("Drill These 2 · Nothing Due", title(page, later, theme))
        assertEquals("Drill This Position · Nothing Due", title(page, later.take(1), theme))
        val capped = page.copy(counts = page.counts.copy(due = 0), start = null)
        assertEquals("Drill This Position · Cap Reached", title(capped, due, theme))
        assertNull(title(page, emptyList(), theme))
    }

    @Test
    fun `bands, also when the day's cap holds cards back`() = bench {
        val page = bank()
        val due = page.rows.count { it.isDue }
        val counts = page.counts.copy(due = due, dueRaw = due, all = page.rows.size)
        assertEquals(
            listOf("Due today · $due", "Scheduled later · ${page.rows.size - due}"),
            BankRules.sections(page.rows, BankView.All, counts, isFiltered = false).map { it.title },
        )
        assertEquals(listOf(null), BankRules.sections(page.rows, BankView.Due, counts, isFiltered = false).map { it.title })
        val capped = BankRules.sections(page.rows, BankView.Due, counts.copy(due = due - 1), isFiltered = false)
        assertEquals("Due · $due · ${due - 1} today, 1 on later days", capped.first().title)
    }

    @Test
    fun `the head follows a removal at once`() = bench {
        val page = bank()
        val due = page.rows.filter { it.isDue }.map { it.cardRef }
        assertEquals(page.counts.all - 1, BankRules.without(setOf(due.first()), page).counts.all)
        val none = BankRules.without(due.toSet(), page)
        assertEquals(0 to BankState.CaughtUp, none.counts.due to none.state)
        val small = page.copy(counts = page.counts.copy(all = 1), rows = page.rows.take(1))
        assertEquals(BankState.Empty, BankRules.without(setOf(page.rows[0].cardRef), small).state)
    }

    @Test
    fun `caught up in words`() = bench {
        val page = bank().let {
            it.copy(counts = it.counts.copy(cap = 20, capRemaining = 9), nextBatch = it.nextBatch?.copy(count = 5, whenLabel = "tomorrow at 04:00"))
        }
        assertEquals("You reviewed today’s 11 positions. The next batch of 5 arrives tomorrow at 04:00.", BankText.caughtUp(page))
        assertEquals(listOf("Show 1 Position", "Show 4 Positions", "Show Positions"), listOf(1, 4, null).map(BankText::show))
    }

    // The screen

    private suspend fun Bench.model(scope: CoroutineScope, route: AppRoute.MistakeBank = AppRoute.MistakeBank()): BankViewModel {
        val model = BankViewModel(route, api, session, analytics, clock, starter, events, scope)
        model.whole.load()
        this.scope.runCurrent()
        return model
    }

    @Test
    fun `filters work on the phone when it has every row`() = bench { scope ->
        val model = model(scope)
        assertTrue(model.ui.value.isWhole)
        val asked = api.sent.size
        val theme = checkNotNull(model.ui.value.page).facets.theme.first()
        model.choose(BankFilter(theme = theme.key))
        this.scope.runCurrent()
        assertEquals(theme.n, model.ui.value.pool.size)
        assertEquals(theme.n, model.ui.value.matching)
        assertEquals(asked, api.sent.size)
        assertEquals(1, analytics.named("bank_filter_applied").single()["filters"])
    }

    @Test
    fun `a large bank loads page after page and filters on the server`() = bench("heavy-user") { scope ->
        val model = model(scope)
        val first = model.ui.value.pool.size
        assertNotNull(model.ui.value.tail.cursor)
        assertNull(model.ui.value.matching)
        model.loadMore()
        this.scope.runCurrent()
        assertTrue(model.ui.value.pool.size > first)
        assertEquals(model.ui.value.pool.size, model.ui.value.pool.distinctBy { it.cardRef }.size)
        model.choose(BankView.Due)
        this.scope.runCurrent()
        assertTrue(api.sent.last().query.contains("view" to "due"))
        assertTrue(model.ui.value.sections.flatMap { it.rows }.all { it.isDue })
    }

    @Test
    fun `the next page that does not come can be asked for again`() = bench("heavy-user") { scope ->
        val model = model(scope)
        val first = model.ui.value.pool.size
        api.answer = { throw noNetwork }
        model.loadMore()
        this.scope.runCurrent()
        assertTrue(model.ui.value.tail.hasFailed)
        assertFalse(model.ui.value.tail.isLoading)
        api.answer = { null }
        model.loadMore()
        this.scope.runCurrent()
        assertFalse(model.ui.value.tail.hasFailed)
        assertTrue(model.ui.value.pool.size > first)
    }

    @Test
    fun `after a removal the copy on the phone is made new`() = bench { scope ->
        val model = model(scope)
        val asked = api.sentTo("/api/train/bank").size
        model.remove(model.ui.value.pool.first())
        assertTrue(model.confirmAll())
        this.scope.runCurrent()
        assertEquals(HttpMethod.DELETE, api.sent[api.sent.size - 2].method)
        assertEquals(asked + 1, api.sentTo("/api/train/bank").size)
    }

    @Test
    fun `Undo brings a row back, without it the server is told after six seconds`() = bench { scope ->
        val model = model(scope)
        val news = mutableListOf<BankNews>()
        scope.launch { model.news.collect { news += it } }
        val row = model.ui.value.pool.first()
        val all = checkNotNull(model.ui.value.page).counts.all
        model.remove(row)
        this.scope.runCurrent()
        assertFalse(row in model.ui.value.pool)
        assertEquals(all - 1, model.ui.value.page?.counts?.all)
        assertEquals(listOf<BankNews>(BankNews.Removed(row)), news)
        model.undo(row)
        this.scope.advanceTimeBy(10_000)
        this.scope.runCurrent()
        assertTrue(row in model.ui.value.pool)
        assertTrue(api.sent.none { it.method == HttpMethod.DELETE })
        model.remove(row)
        this.scope.advanceTimeBy(6_001)
        this.scope.runCurrent()
        assertEquals("/api/train/cards/${row.cardRef}", api.sent.single { it.method == HttpMethod.DELETE }.path)
        assertFalse(row in model.ui.value.pool)
    }

    @Test
    fun `leaving the screen confirms, and a refusal brings the row back`() = bench { scope ->
        val model = model(scope)
        val news = mutableListOf<BankNews>()
        scope.launch { model.news.collect { news += it } }
        val (first, second) = model.ui.value.pool
        api.answer = { if (it.method == HttpMethod.DELETE) throw failure(ApiErrorCode.NOT_FOUND, status = 404) else null }
        model.remove(first)
        assertTrue(model.confirmAll())
        assertFalse(model.confirmAll())
        this.scope.runCurrent()
        assertFalse(first in model.ui.value.pool)
        api.answer = { if (it.method == HttpMethod.DELETE) throw noNetwork else null }
        model.remove(second)
        assertTrue(model.confirmAll())
        this.scope.runCurrent()
        assertTrue(second in model.ui.value.pool)
        assertEquals(BankNews.NotRemoved, news.last())
    }

    @Test
    fun `starting a review, a drill of a filter and one position`() = bench { scope ->
        val model = model(scope)
        assertNotNull(model.start(checkNotNull(model.ui.value.button)))
        assertEquals(null, body()["filter"]?.takeIf { it != kotlinx.serialization.json.JsonNull })
        model.choose(BankFilter(theme = "endgame"))
        this.scope.runCurrent()
        assertIs<BankButton.Start>(model.ui.value.button)
        assertNotNull(model.start(checkNotNull(model.ui.value.button)))
        assertTrue("endgame" in body()["filter"].toString())
        val row = model.ui.value.pool.first()
        assertNotNull(model.solve(row))
        assertTrue(row.cardRef in body()["cardRefs"].toString())
    }

    private fun Bench.body() = api.sentTo("/api/train/sessions").last().body as kotlinx.serialization.json.JsonObject

    @Test
    fun `new cards come at their time and with the events`() = bench { scope ->
        val model = model(scope)
        model.whole.appeared()
        this.scope.runCurrent()
        scope.launch { model.watchTheClock() }
        val before = api.sentTo("/api/train/bank").size
        this.scope.advanceTimeBy(10 * 3_600_000L)
        this.scope.runCurrent()
        assertTrue(api.sentTo("/api/train/bank").size > before)
        val now = api.sentTo("/api/train/bank").size
        sentEvents.emit(UserEvent.BankDueChanged(4))
        this.scope.advanceTimeBy(31_000)
        this.scope.runCurrent()
        assertTrue(api.sentTo("/api/train/bank").size > now)
    }
}
