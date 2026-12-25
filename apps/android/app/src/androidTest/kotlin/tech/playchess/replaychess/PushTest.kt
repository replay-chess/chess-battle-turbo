package tech.playchess.replaychess

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.push.PushChannel
import tech.playchess.replaychess.push.PushMessage
import tech.playchess.replaychess.push.PushService
import kotlin.test.assertEquals

/** What happens after Firebase has handed over a message: the notification, its channel, and the tap. */
@RunWith(AndroidJUnit4::class)
class PushTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val message = PushMessage(
        id = "ntf_1",
        kind = "MISTAKES_DUE",
        url = "/train/bank?view=due",
        signature = "sig",
        title = "10 mistakes are due",
        body = "Five minutes are enough.",
        tag = "mistakes_due",
    )

    @Before
    fun allow() {
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        notifications.cancelAll()
    }

    @After
    fun clean() = notifications.cancelAll()

    @Test
    fun aMessageBecomesOneNotificationAndTheTapOpensItsScreen() {
        PushService.show(context, message)
        PushService.show(context, message.copy(title = "11 mistakes are due"))
        compose.waitUntil(10_000) { notifications.activeNotifications.size == 1 }
        val shown = notifications.activeNotifications.single()
        assertEquals(PushChannel.MistakesDue.id, shown.notification.channelId)
        assertEquals(PushChannel.entries.map { it.id }.toSet(), notifications.notificationChannels.map { it.id }.toSet())

        ActivityScenario.launch<MainActivity>(fixtureStart()).use {
            shown.notification.contentIntent.send()
            compose.waitUntil(10_000) {
                compose.onAllNodes(hasText("Mistake Bank") and isHeading()).fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithContentDescription("Back to Train").assertIsDisplayed()
        }
    }
}
