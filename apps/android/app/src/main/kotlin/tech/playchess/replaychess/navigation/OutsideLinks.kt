package tech.playchess.replaychess.navigation

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.core.net.toUri
import tech.playchess.replaychess.core.data.route.LinkTarget

/**
 * Opens what is not a screen of the app. Our own web pages go to the browser and never into a window of the app: they have
 * prices (ruling R28). False: the phone has no app for it.
 */
fun Activity.openOutside(target: LinkTarget): Boolean = try {
    when (target) {
        is LinkTarget.SitePage -> startActivity(browserOnly(target.url.toUri()))
        is LinkTarget.External -> openExternal(target.url.toUri())
        is LinkTarget.Screen -> Unit
    }
    true
} catch (_: ActivityNotFoundException) {
    false
}

/** The mail app, the Play Store or the browser, whichever is made for the link. */
private fun Activity.openExternal(uri: Uri) {
    val intent = Intent(if (uri.scheme == "mailto") Intent.ACTION_SENDTO else Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val isOurs = intent.resolveActivity(packageManager)?.packageName == packageName
    startActivity(if (isOurs) browserOnly(uri) else intent)
}

/** The person's browser. This app claims links of our site: without the selector they would come straight back. */
private fun browserOnly(uri: Uri): Intent = Intent(Intent.ACTION_VIEW, uri).apply {
    addCategory(Intent.CATEGORY_BROWSABLE)
    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    selector = Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
}
