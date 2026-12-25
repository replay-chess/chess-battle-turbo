import com.android.build.api.dsl.CommonExtension
import com.android.build.api.dsl.Lint
import org.gradle.api.JavaVersion
import org.gradle.api.Project
import org.gradle.api.artifacts.MinimalExternalModuleDependency
import org.gradle.api.artifacts.VersionCatalog
import org.gradle.api.artifacts.VersionCatalogsExtension
import org.gradle.api.provider.Property
import org.gradle.api.provider.Provider
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.testing.Test
import org.gradle.kotlin.dsl.getByType
import org.gradle.kotlin.dsl.withType
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile
import org.gradle.process.CommandLineArgumentProvider

/** The one place that names the app on Android. The owner can change [APPLICATION_ID] until the first store upload. */
object RcApp {
    const val APPLICATION_ID = "tech.playchess.app"
    const val NAMESPACE = "tech.playchess.replaychess"
    const val VERSION_NAME = "1.0.0"
    const val VERSION_CODE = 1

    const val COMPILE_SDK = 37

    /** Compose 1.13 (BOM 2026.12.00) needs at least 37.1. */
    const val COMPILE_SDK_MINOR = 1
    const val TARGET_SDK = 36
    const val MIN_SDK = 26
    const val BUILD_TOOLS = "37.0.0"
    const val NDK = "28.2.13676358"
    const val CMAKE = "3.31.6"
}

internal val Project.libs: VersionCatalog
    get() = extensions.getByType<VersionCatalogsExtension>().named("libs")

internal fun VersionCatalog.lib(alias: String): Provider<MinimalExternalModuleDependency> =
    findLibrary(alias).orElseThrow { NoSuchElementException("libs.versions.toml has no library $alias") }

/** `:core:data` gives `tech.playchess.replaychess.core.data`. */
internal val Project.moduleNamespace: String
    get() = RcApp.NAMESPACE + path.replace(':', '.')

internal fun Project.configureAndroid(android: CommonExtension) {
    android.namespace = moduleNamespace
    android.compileSdk {
        version = release(RcApp.COMPILE_SDK) { minorApiLevel = RcApp.COMPILE_SDK_MINOR }
    }
    android.buildToolsVersion = RcApp.BUILD_TOOLS
    android.defaultConfig.minSdk = RcApp.MIN_SDK
    android.defaultConfig.testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    android.compileOptions.sourceCompatibility = JavaVersion.VERSION_17
    android.compileOptions.targetCompatibility = JavaVersion.VERSION_17
    android.testOptions.unitTests.isIncludeAndroidResources = true
    android.packaging.resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/LICENSE*", "/META-INF/NOTICE*")
    configureLint(android.lint)
}

private fun configureLint(lint: Lint) {
    lint.abortOnError = true
    lint.warningsAsErrors = true
    lint.checkReleaseBuilds = false
    // Versions are chosen in docs/native/analysis/12 section 2.1, not by the newest release.
    lint.disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    // The palette, the pieces and the sounds are generated as whole sets. R8 leaves the unused ones out of the store build.
    lint.disable += "UnusedResources"
    // The 3D art is generated too: two ids may share a picture, and mdpi phones scale the hdpi one.
    lint.disable += setOf("IconDuplicates", "IconMissingDensityFolder")
}

/** Java 17 bytecode, and a warning in our code fails the build. While you work: `-Prc.werror=false`. */
internal fun Project.configureKotlin() {
    val strict = providers.gradleProperty("rc.werror").map(String::toBoolean).orElse(true)
    tasks.withType<KotlinCompile>().configureEach {
        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_17)
            allWarningsAsErrors.set(strict)
            freeCompilerArgs.add("-Xjsr305=strict")
        }
    }
}

internal fun Project.configureUnitTests() {
    tasks.withType<Test>().configureEach {
        maxHeapSize = "2g"
        // A module may have no tests of its own yet.
        failOnNoDiscoveredTests.set(false)
        systemProperty("user.timezone", "UTC")
        systemProperty("user.language", "en")
        systemProperty("user.country", "US")
        testLogging {
            events("failed")
            setExceptionFormat("full")
        }
    }
    val bundle = libs.findBundle("unit-test").get()
    dependencies.add("testImplementation", bundle)
}

/**
 * Tells the tests where the repository is, as `rc.repo`. The place is not part of the build cache key, so a result of one
 * worktree counts in every other one. The files that a test reads there are its inputs: name them with `inputs.dir`.
 */
abstract class RepoPath : CommandLineArgumentProvider {
    @get:Internal
    abstract val path: Property<String>

    override fun asArguments() = listOf("-Drc.repo=${path.get()}")
}
