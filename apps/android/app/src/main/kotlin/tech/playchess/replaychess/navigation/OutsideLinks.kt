package tech.playchess.replaychess.navigation

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import tech.playchess.replaychess.core.data.route.LinkTarget

/** Opens what is not a screen of the app. False: the phone has no app for it. */
fun Activity.openOutside(target: LinkTarget, dark: Boolean, barColor: Int): Boolean = try {
    when (target) {
        is LinkTarget.SitePage -> openInApp(target.url.toUri(), dark, barColor)
        is LinkTarget.External -> openExternal(target.url.toUri())
        is LinkTarget.Screen -> Unit
    }
    true
} catch (_: ActivityNotFoundException) {
    false
}

/**
 * Names the browser. Without that the system would hand a link of our own site back to this app, which claims those links,
 * and it would go round in circles.
 */
private fun Activity.openInApp(uri: Uri, dark: Boolean, barColor: Int) {
    val browser = CustomTabsClient.getPackageName(this, null) ?: return startActivity(browserOnly(uri))
    val scheme = if (dark) CustomTabsIntent.COLOR_SCHEME_DARK else CustomTabsIntent.COLOR_SCHEME_LIGHT
    val tab = CustomTabsIntent.Builder()
        .setColorScheme(scheme)
        .setDefaultColorSchemeParams(CustomTabColorSchemeParams.Builder().setToolbarColor(barColor).build())
        .setShowTitle(true)
        .setUrlBarHidingEnabled(true)
        .build()
    tab.intent.setPackage(browser)
    tab.launchUrl(this, uri)
}

/** The mail app, the Play Store or the browser, whichever is made for the link. */
private fun Activity.openExternal(uri: Uri) =
    startActivity(Intent(if (uri.scheme == "mailto") Intent.ACTION_SENDTO else Intent.ACTION_VIEW, uri))

/** The person's browser, never this app. */
private fun browserOnly(uri: Uri): Intent = Intent(Intent.ACTION_VIEW, uri).apply {
    addCategory(Intent.CATEGORY_BROWSABLE)
    selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
}
