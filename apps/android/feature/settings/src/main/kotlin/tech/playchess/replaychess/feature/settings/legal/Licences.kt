package tech.playchess.replaychess.feature.settings.legal

import android.content.res.AssetManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.ExpandableRow
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.RowBox

/**
 * Something the app ships that is made by others (compliance L7). [file] is the text in `assets/licences`.
 *
 * @property groups the Maven groups it stands for. `LicencesTest` fails when a module uses a library without an entry here.
 */
internal enum class Licence(val title: String, val note: String, val file: String, val groups: List<String> = emptyList()) {
    Chal("Chal 2.0.0", "The engine on your phone, changed by us. MIT License", "chal"),
    Geist("Geist and Geist Mono", "Typefaces. SIL Open Font License 1.1", "geist"),
    InstrumentSerif("Instrument Serif", "Typeface. SIL Open Font License 1.1", "instrument"),
    Lucide("Lucide", "Icons. ISC License", "lucide"),
    AndroidX("AndroidX and Jetpack Compose", "Google. Apache License 2.0", APACHE, listOf("androidx")),
    ProtocolBuffers("Protocol Buffers", "Google. BSD License", "protobuf", listOf("com.google.protobuf")),
    Kotlin(
        "Kotlin, coroutines and serialization", "JetBrains. Apache License 2.0", APACHE,
        listOf("org.jetbrains", "org.jspecify", "javax.inject", "jakarta.inject"),
    ),
    Hilt("Dagger and Hilt", "Google. Apache License 2.0", APACHE, listOf("com.google.dagger")),
    OkHttp("OkHttp, Okio, Retrofit and Curtains", "Square. Apache License 2.0", APACHE, listOf("com.squareup")),
    Coil("Coil", "Pictures. Apache License 2.0", APACHE, listOf("io.coil-kt")),
    ZXing("ZXing", "The code of an invitation. Apache License 2.0", APACHE, listOf("com.google.zxing")),
    Firebase(
        "Firebase Cloud Messaging and Gson", "Google. Apache License 2.0", APACHE,
        listOf("com.google.firebase", "com.google.android.datatransport", "com.google.code.gson", "com.google.errorprone"),
    ),
    PlayServices(
        "Google Play services and Google Play Billing", "Google. Android SDK License", "google",
        listOf("com.google.android.gms", "com.google.android.libraries", "com.google.android.play", "com.android.billingclient"),
    ),
    Clerk("Clerk", "Sign-in. MIT License", "clerk", listOf("com.clerk")),
    JwtDecode("JWTDecode.Android", "Auth0. MIT License", "jwtdecode", listOf("com.auth0.android")),
    PostHog("PostHog", "Usage statistics. MIT License", "posthog", listOf("com.posthog")),
    ;

    fun read(assets: AssetManager): String = assets.open("licences/$file.txt").bufferedReader().use { it.readText().trim() }
}

private const val APACHE = "apache2"

/** What stands in this app and under which licence, with the texts themselves: they can be read without a connection. */
@Composable
internal fun LicenceList() = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    var open by rememberSaveable { mutableStateOf<Licence?>(null) }
    val assets = LocalContext.current.assets
    PartTitle("In This App")
    RcText("The software, typefaces and icons inside the app. Open one to read its licence.", RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
    RowBox {
        Licence.entries.forEach { licence ->
            ExpandableRow(
                licence.title, open == licence, { open = if (open == licence) null else licence }, Modifier.testTag("licence-${licence.name}"),
                licence.note, last = licence == Licence.entries.last(),
            ) {
                val text by produceState("", licence) { value = withContext(Dispatchers.IO) { licence.read(assets) } }
                SelectionContainer { RcText(text, RcTextRole.Ui, color = RcTheme.colors.textSoft) }
            }
        }
    }
}
