package tech.playchess.replaychess.feature.auth.onboarding

import androidx.core.net.toUri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AccountRating
import tech.playchess.replaychess.core.data.model.AccountRatings
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.ImportOverview
import tech.playchess.replaychess.core.data.model.ImportPhase
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.ImportStatus
import tech.playchess.replaychess.core.data.model.MeAccount
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.OnboardingChange
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.data.service.LichessReturn

@RunWith(RobolectricTestRunner::class)
class OnboardingRulesTest {
    private fun me(step: String? = null, linked: List<AccountProvider> = emptyList(), entitled: Boolean = false, name: String = "", email: String = "") =
        MeData(
            MeUser("anna", name = name, email = email),
            Entitlement(entitled = entitled),
            accounts = linked.map { MeAccount(it, "anna_chess") },
            onboarding = step?.let { OnboardingView(step = it) },
        )

    @Test
    fun `the set-up goes on where it was left`() {
        val chessCom = listOf(AccountProvider.ChessCom)
        assertEquals(OnboardingStep.Welcome, OnboardingRules.start(me()))
        assertEquals(OnboardingStep.Welcome, OnboardingRules.start(me("something new")))
        assertEquals(OnboardingStep.Link, OnboardingRules.start(me("link")))
        assertEquals(OnboardingStep.Level, OnboardingRules.start(me("link", chessCom)))
        assertEquals(OnboardingStep.Link, OnboardingRules.start(me("confirm")))
        assertEquals(OnboardingStep.Level, OnboardingRules.start(me("confirm", chessCom)))
        assertEquals(OnboardingStep.Confirm, OnboardingRules.start(me("confirm", listOf(AccountProvider.Lichess))))
        assertEquals(OnboardingStep.Plan, OnboardingRules.start(me("activating")))
        assertEquals(OnboardingStep.Plan, OnboardingRules.start(me("done")))
        assertEquals(OnboardingStep.Done, OnboardingRules.start(me("plan", entitled = true)))
        assertEquals(OnboardingStep.Goals, OnboardingRules.start(me("goals", entitled = true)))
    }

    @Test
    fun `the name of the welcome`() {
        assertEquals("anna_chess", OnboardingRules.displayName(me(linked = listOf(AccountProvider.Lichess), name = "Anna Rook")))
        assertEquals("Anna", OnboardingRules.displayName(me(name = " Anna  Rook")))
        assertEquals("rook.a", OnboardingRules.displayName(me(name = "Anonymous User", email = "rook.a+chess@example.com")))
        assertEquals("there", OnboardingRules.displayName(me()))
        assertEquals("bold", OnboardingRules.displayName(me(name = "<bold>")))
    }

    @Test
    fun `usernames of Chess_com`() {
        assertEquals("Hikaru", OnboardingRules.username(" @Hikaru "))
        assertNull(OnboardingRules.username("no"))
        assertNull(OnboardingRules.username("two words"))
        assertNull(OnboardingRules.username("a".repeat(26)))
    }

    @Test
    fun `the level of a linked account`() {
        fun of(ratings: AccountRatings, provider: AccountProvider) = BandSuggestion.of(ratings, provider)?.let { Triple(it.source, it.initialRating, it.band) }
        val many = AccountRatings(blitz = AccountRating(1350, games = 400), rapid = AccountRating(1420, games = 9))
        assertEquals(Triple("chesscom:blitz", 1350, RatingBand.From1200), of(many, AccountProvider.ChessCom))
        assertEquals(Triple("lichess:blitz", 1250, RatingBand.From1200), of(many, AccountProvider.Lichess))
        // The same number of games: rapid goes first.
        val same = AccountRatings(bullet = AccountRating(1700, games = 20), rapid = AccountRating(1500, games = 20))
        assertEquals(Triple("chesscom:rapid", 1500, RatingBand.From1200), of(same, AccountProvider.ChessCom))
        assertEquals(400, of(AccountRatings(rapid = AccountRating(210, games = 30)), AccountProvider.ChessCom)?.second)
        assertNull(of(AccountRatings(classical = AccountRating(1500, games = 30)), AccountProvider.ChessCom))
        assertNull(of(AccountRatings(rapid = AccountRating(1200, games = 0)), AccountProvider.ChessCom))
    }

    @Test
    fun `the minutes of a day are shared out`() {
        assertEquals(listOf(6, 4), SampleDay.split(10, listOf(0.45, 0.3)))
        val day = SampleDay.of(setOf(Goal.StudyLegends, Goal.StopBlundering, Goal.PlayFriends), 10)
        assertEquals(listOf(Goal.StopBlundering to 6, Goal.StudyLegends to 4, Goal.PlayFriends to null), day.rows.map { it.goal to it.minutes })
        assertEquals(10, day.total)
        assertEquals(5, SampleDay.of(Goal.entries.toSet(), 5).total)
        assertEquals(20, SampleDay.of(setOf(Goal.PlayFriends), 20).total)
    }

    private fun card(run: ImportRun?, isMember: Boolean = true) = ImportCard.of(
        run?.let { ImportOverview(listOf(it)) }, listOf(AccountProvider.ChessCom), isMember, isTrial = true, place = ImportCard.Place.Done, secondsLeft = 100.0,
    )

    @Test
    fun `the import card`() {
        val run = ImportRun("imp", AccountProvider.ChessCom, status = ImportStatus.Running, phase = ImportPhase.Saving, imported = 1212, total = 4800)
        assertEquals("1,212 / 4,800", card(run).count)
        assertEquals("About 2 minutes left. We’ll show your first review on Home.", card(run).hint)
        assertEquals(ImportCard.Bar.Share(1212f / 4800), card(run).bar)
        val stopped = card(run.copy(status = ImportStatus.Failed))
        assertEquals("Import Stopped at 1,212 of 4,800", stopped.title)
        assertEquals("imp", stopped.retry)
        assertNull(card(run.copy(status = ImportStatus.Failed), isMember = false).retry)
        assertEquals("1 game", card(run.copy(status = ImportStatus.Done, imported = 1)).count)
        assertEquals("Starts as soon as your trial is confirmed.", card(null, isMember = false).hint)
        assertFalse(ImportCard.isSettled(ImportOverview(listOf(run))))
        assertTrue(ImportCard.isSettled(ImportOverview(listOf(run.copy(status = ImportStatus.Failed)))))
    }

    @Test
    fun `a request to Lichess and its answer`() {
        // The example of RFC 7636.
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", LichessRequest.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        val request = LichessRequest.random()
        assertTrue(request.verifier.length in 43..128)
        assertTrue(request != LichessRequest.random())
        val address = request.address(isProduction = false).toUri()
        assertEquals("lichess.org", address.host)
        assertEquals("replay-chess-dev", address.getQueryParameter("client_id"))
        assertEquals("tech.playchess.app:/lichess", address.getQueryParameter("redirect_uri"))
        assertEquals("S256", address.getQueryParameter("code_challenge_method"))
        assertNull(address.getQueryParameter("scope"))
        assertEquals("playchess.tech", request.address(isProduction = true).toUri().getQueryParameter("client_id"))

        val good = LichessReturn("abc", request.state, null)
        assertEquals("abc", request.exchange(good)?.code)
        assertEquals(request.verifier, request.exchange(good)?.codeVerifier)
        assertEquals(LichessFailure.Denied, request.failureOf(LichessReturn(null, request.state, "access_denied")))
        assertEquals(LichessFailure.Stale, request.failureOf(good.copy(state = "another")))
        assertNull(request.exchange(good.copy(state = "another")))
    }

    @Test
    fun `an answer that was not saved goes along with the next one`() {
        val older = OnboardingChange(step = "goals", ratingBand = "under_800", initialRating = 700)
        val all = OnboardingChange(step = "plan", dailyMinutes = 10).over(older)
        assertEquals(OnboardingChange(step = "plan", ratingBand = "under_800", initialRating = 700, dailyMinutes = 10), all)
    }
}
