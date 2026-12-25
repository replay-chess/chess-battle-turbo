package tech.playchess.replaychess.feature.settings

import android.content.Context
import android.net.Uri
import androidx.core.net.toUri
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.feature.settings.account.AccountSecurity
import tech.playchess.replaychess.feature.settings.account.ExportSaver
import tech.playchess.replaychess.feature.settings.account.SecurityFailure
import tech.playchess.replaychess.feature.settings.account.SecurityProblem
import tech.playchess.replaychess.feature.settings.account.SignInMethods
import tech.playchess.replaychess.feature.settings.connected.LichessLink
import tech.playchess.replaychess.feature.settings.connected.LichessPage
import java.io.IOException
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.inject.Inject
import javax.inject.Singleton

/** Lichess in fixture mode and in tests: says yes at once, without a browser. [error]: what it says instead. */
internal class FixtureLichess(private val returns: LichessReturns, var error: String? = null) : LichessPage {
    val opened = mutableListOf<String>()

    override fun open(context: Context, address: String): Boolean {
        opened += address
        val state = address.toUri().getQueryParameter("state")
        return returns.offer("${LichessLink.REDIRECT}?${error?.let { "error=$it" } ?: "code=fixture"}&state=$state")
    }
}

/**
 * Clerk in fixture mode and in tests, where it is not configured. The right code is 424242 and the right password
 * "correct horse"; taken@example.com is taken and "password1" is too weak. [email] null: the page shows the one of `/api/me`.
 */
internal class FixtureAccountSecurity(email: String? = null, hasPassword: Boolean = true, var needsStepUp: Boolean = false) : AccountSecurity {
    override val methods = MutableStateFlow(
        SignInMethods(email, hasPassword, listOf(SignInMethods.Provider("Google", "knightowl@example.com"))),
    )
    private var newEmail: String? = null

    override suspend fun startEmailChange(email: String) {
        needConfirmation()
        if (email == "taken@example.com") throw SecurityProblem(SecurityFailure.EmailTaken)
        newEmail = email
    }

    override suspend fun resendEmailCode() = Unit

    override suspend fun confirmEmailChange(code: String) {
        if (code != "424242") throw SecurityProblem(SecurityFailure.WrongCode)
        methods.update { it.copy(email = newEmail) }
    }

    override suspend fun savePassword(current: String?, new: String) {
        needConfirmation()
        if (methods.value.hasPassword && current != "correct horse") throw SecurityProblem(SecurityFailure.WrongPassword)
        if (new == "password1") throw SecurityProblem(SecurityFailure.WeakPassword)
        methods.update { it.copy(hasPassword = true) }
    }

    /** Clerk asks once. */
    private fun needConfirmation() {
        if (!needsStepUp) return
        needsStepUp = false
        throw SecurityProblem(SecurityFailure.NeedsStepUp)
    }
}

/** Writes a small ZIP without asking a server. */
private class FixtureExports(private val context: Context) : ExportSaver {
    override suspend fun save(address: String, target: Uri) = withContext(Dispatchers.IO) {
        val output = context.contentResolver.openOutputStream(target, "wt") ?: throw IOException("Cannot write there")
        ZipOutputStream(output).use {
            it.putNextEntry(ZipEntry("settings.json"))
            it.write("{}".toByteArray())
            it.closeEntry()
        }
    }
}

@Singleton
internal class FixtureDoubles @Inject constructor(
    options: LaunchOptions,
    returns: LichessReturns,
    @ApplicationContext context: Context,
) : SettingsDoubles {
    private val isFixture = options.fixtures != null

    override val lichess: LichessPage? = if (isFixture) FixtureLichess(returns) else null
    override val security: AccountSecurity? = if (isFixture) FixtureAccountSecurity() else null
    override val exports: ExportSaver? = if (isFixture) FixtureExports(context) else null
}

@Module
@InstallIn(SingletonComponent::class)
internal interface FixtureDoublesModule {
    @Binds
    fun doubles(doubles: FixtureDoubles): SettingsDoubles
}
