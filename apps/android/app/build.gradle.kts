import java.util.Base64
import java.util.Properties

plugins {
    id("rc.android.application")
}

/** Everything that differs between the two back ends. Public values only: a secret never belongs in an app. */
data class Backend(val environment: String, val siteOrigin: String, val socketOrigin: String, val clerkHost: String, val live: Boolean) {
    /** A Clerk publishable key is nothing but `pk_live_` or `pk_test_` and its host in base 64. */
    val clerkKey: String
        get() = (if (live) "pk_live_" else "pk_test_") +
            Base64.getEncoder().withoutPadding().encodeToString("$clerkHost$".toByteArray())
}

val dev = Backend(
    environment = "dev",
    siteOrigin = "https://replay-chess-dev-replaychess007-1069.vercel.app",
    socketOrigin = "wss://ws-dev.80-225-200-210.sslip.io",
    clerkHost = "loving-martin-7959.clerk.accounts.dev",
    live = false,
)
val production = Backend(
    environment = "production",
    siteOrigin = "https://www.playchess.tech",
    socketOrigin = "wss://ws-chess.playchess.tech",
    clerkHost = "clerk.playchess.tech",
    live = true,
)

/** The upload key, described in a file that is never committed: see signing.properties.example. */
val signingFile = rootProject.layout.projectDirectory.file("signing.properties")
val signing = Properties().apply {
    signingFile.asFile.takeIf { it.exists() }?.inputStream()?.use(::load)
}

fun com.android.build.api.dsl.ApplicationBuildType.use(backend: Backend) {
    buildConfigField("String", "APP_ENV", "\"${backend.environment}\"")
    buildConfigField("String", "SITE_ORIGIN", "\"${backend.siteOrigin}\"")
    buildConfigField("String", "SOCKET_ORIGIN", "\"${backend.socketOrigin}\"")
    buildConfigField("String", "CLERK_PUBLISHABLE_KEY", "\"${backend.clerkKey}\"")
    manifestPlaceholders["siteHost"] = backend.siteOrigin.removePrefix("https://")
}

android {
    defaultConfig {
        // Ruling R11: -Prc.storePurchases=false hides every price and buy button.
        buildConfigField(
            "boolean",
            "RC_STORE_PURCHASES",
            providers.gradleProperty("rc.storePurchases").getOrElse("true").toBooleanStrict().toString(),
        )
        // Analytics stay off while the key is empty. On the web they are NEXT_PUBLIC_POSTHOG_KEY and NEXT_PUBLIC_POSTHOG_HOST.
        for ((field, property) in listOf("POSTHOG_KEY" to "rc.posthogKey", "POSTHOG_HOST" to "rc.posthogHost")) {
            buildConfigField("String", field, "\"${providers.gradleProperty(property).getOrElse("")}\"")
        }
        androidResources.localeFilters += "en"
        ndk.abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
    }

    signingConfigs {
        if (signing.isNotEmpty()) {
            create("upload") {
                storeFile = rootProject.file(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            use(dev)
        }
        release {
            use(production)
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Without the upload key the build still runs on a test phone. The Play Console refuses it.
            signingConfig = signingConfigs.findByName("upload") ?: signingConfigs.getByName("debug")
        }
        // The release build against the dev back end: for testers.
        create("staging") {
            initWith(getByName("release"))
            use(dev)
            matchingFallbacks += "release"
        }
    }
}

// Firebase starts only with this file, which is not in the repository. Without it the app builds and runs without push messages.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")

dependencies {
    implementation(project(":core:chess"))
    implementation(project(":core:engine"))
    implementation(project(":core:data"))
    implementation(project(":core:realtime"))
    implementation(project(":core:designsystem"))
    implementation(project(":core:board"))

    implementation(project(":feature:auth"))
    implementation(project(":feature:home"))
    implementation(project(":feature:play"))
    implementation(project(":feature:game"))
    implementation(project(":feature:train"))
    implementation(project(":feature:review"))
    implementation(project(":feature:coach"))
    implementation(project(":feature:learn"))
    implementation(project(":feature:profile"))
    implementation(project(":feature:settings"))
    implementation(project(":feature:tournaments"))
    implementation(project(":feature:membership"))

    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.viewmodel.navigation3)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.androidx.profileinstaller)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.kotlinx.coroutines.android)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.posthog.android)

    androidTestImplementation(libs.kotlin.test)
}
