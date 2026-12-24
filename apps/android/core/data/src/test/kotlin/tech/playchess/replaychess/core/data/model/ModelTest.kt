package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelTest {
    @Test
    fun `me with fields and values of a newer server`() {
        val me = RcJson.decodeFromString<MeData>(
            """
            {"user":{"ref":"cuser","code":"AB12","name":"Night Owl","email":"owl@example.com","avatarUrl":null,"role":"owner",
              "onboarded":true,"ratingLabel":"1480","timeZone":"Asia/Kolkata","futureField":{"a":1}},
             "entitlement":{"state":"frozen","member":true,"entitled":true,"paywall":false,"planKey":"weekly","interval":"week",
              "priceCents":999,"status":"active","currentPeriodEnd":"2027-01-01T00:00:00.000Z","cancelAtPeriodEnd":false,
              "trial":{"active":false,"used":true,"endsAt":null,"daysLeft":null,"eligible":false},"paymentIssue":null,
              "hasBillingPortal":true,"managedBy":"google_play"},
             "flags":{"coach":true,"tournaments-v3":false},"buildId":"b1",
             "accounts":[{"provider":"chesscom","username":"owl","status":"hibernating","lastSyncAt":null}],
             "import":null,"badges":{"bankDue":3,"trainDot":true}}
            """,
        )
        assertEquals(UserRole.User, me.user.role)
        assertEquals(MembershipState.Unknown, me.entitlement.state)
        assertEquals(PlanKey.Unknown, me.entitlement.planKey)
        assertEquals(SubscriptionStatus.Active, me.entitlement.status)
        assertTrue(me.entitlement.entitled)
        assertEquals("google_play", me.entitlement.managedBy)
        assertEquals(AccountStatus.Unknown, me.accounts.single().status)
        assertTrue(me.flag("coach"))
        assertFalse(me.flag("tournaments-v3"))
        assertFalse(me.flag("not-there"))
        assertNull(me.onboarding)
        assertEquals(3, me.badges?.bankDue)
    }

    @Test
    fun `defaults of the preferences are the defaults of the server`() {
        // `prefsSectionDefaults()` of packages/contracts/src/http/preferences.plain.ts.
        val server = """
            {"board":{"theme":"graphite","coords":"inside","lastMove":true,"legalMoves":true,"orientation":"auto","input":"both",
              "premove":"one","autoQueen":false,"tapConfirm":false},
             "pieces":{"set":"replaychess","shadow":"classic","size":"standard","animation":"normal","materialDiff":true},
             "sound":{"volume":60,"board":true,"lowTimeTick":true,"coachVoice":true,"voiceRate":"1","haptics":true},
             "appearance":{"theme":"system","dimBoardInDark":true,"motion":"system","language":"en","singleKeyShortcuts":true},
             "notifications":{"channels":{"challenge":{"push":true,"email":false},"tournament_start":{"push":true,"email":true},
              "tournament_new":{"push":false,"email":false},"review_ready":{"push":true,"email":false},
              "mistakes_due":{"push":true,"email":false},"weekly_progress":{"push":false,"email":true},
              "product_news":{"push":false,"email":false}},"reminderTime":"19:00",
              "quietHours":{"enabled":true,"start":"22:00","end":"08:00"}},
             "ai":{"permission":"unset","version":0},
             "play":{}}
        """
        assertEquals(Preferences(), RcJson.decodeFromString<Preferences>(server))
        assertEquals(RcJson.parseToJsonElement(server), RcJson.encodeToJsonElement(Preferences.serializer(), Preferences()))
    }

    @Test
    fun `an unknown preference value reads as the default`() {
        val prefs = RcJson.decodeFromString<Preferences>(
            """{"board":{"theme":"marble","premove":"ten","coords":"off"},"appearance":{"theme":"sepia"},"extra":1}""",
        )
        assertEquals(BoardTheme.Graphite, prefs.board.theme)
        assertEquals(PremoveMode.One, prefs.board.premove)
        assertEquals(BoardCoords.Off, prefs.board.coords)
        assertEquals(ThemeChoice.System, prefs.appearance.theme)
    }

    @Test
    fun `no field with null goes into a request`() {
        val json = RcJson.encodeToJsonElement(PlayPreferences.serializer(), PlayPreferences(tc = "5+0")) as JsonObject
        assertEquals(setOf("tc"), json.keys)
        assertEquals("play", RcJson.parseToJsonElement("""{"play":{}}""").jsonObject.keys.single())
    }

    @Test
    fun `the coach may answer only after a yes to the current text`() {
        assertFalse(AiPreferences().allowed)
        assertFalse(AiPreferences(AiPermission.Declined, AiPreferences.CURRENT_VERSION).allowed)
        assertFalse(AiPreferences(AiPermission.Allowed, 0).allowed)
        assertTrue(AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION).allowed)
    }
}
