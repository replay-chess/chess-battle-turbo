import com.android.build.api.dsl.ApplicationExtension
import com.android.build.api.dsl.CommonExtension
import com.android.build.api.dsl.LibraryExtension
import org.gradle.api.JavaVersion
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.plugins.JavaPluginExtension
import org.gradle.kotlin.dsl.configure
import org.gradle.kotlin.dsl.dependencies
import org.gradle.kotlin.dsl.getByType
import org.gradle.kotlin.dsl.project
import org.gradle.kotlin.dsl.withType
import org.jetbrains.kotlin.compose.compiler.gradle.ComposeCompilerGradlePluginExtension
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

/** A plain JVM module: no Android, no Compose, so its tests run in milliseconds. */
class JvmLibraryPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("org.jetbrains.kotlin.jvm")
        extensions.configure<JavaPluginExtension> {
            sourceCompatibility = JavaVersion.VERSION_17
            targetCompatibility = JavaVersion.VERSION_17
        }
        configureKotlin()
        tasks.withType<KotlinCompile>().configureEach {
            // Only the Java 17 API: the code also runs on Android.
            compilerOptions.freeCompilerArgs.add("-Xjdk-release=17")
        }
        configureUnitTests()
    }
}

/** An Android library. The namespace follows the module path. */
class AndroidLibraryPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("com.android.library")
        extensions.configure<LibraryExtension> {
            configureAndroid(this)
            if (file("consumer-rules.pro").exists()) defaultConfig.consumerProguardFiles("consumer-rules.pro")
        }
        configureKotlin()
        configureUnitTests()
    }
}

/** Compose on top of `rc.android.library` or `rc.android.application`, with screenshot tests (Robolectric, Roborazzi). */
class AndroidComposePlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("org.jetbrains.kotlin.plugin.compose")
        pluginManager.apply("io.github.takahirom.roborazzi")
        val android = extensions.getByType<CommonExtension>()
        android.buildFeatures.compose = true
        extensions.configure<ComposeCompilerGradlePluginExtension> {
            stabilityConfigurationFiles.add(isolated.rootProject.projectDirectory.file("gradle/compose-stability.conf"))
        }
        tasks.withType<KotlinCompile>().configureEach {
            compilerOptions.optIn.addAll(
                "androidx.compose.material3.ExperimentalMaterial3Api",
                "androidx.compose.foundation.ExperimentalFoundationApi",
            )
        }
        dependencies {
            val bom = platform(libs.lib("compose-bom"))
            add("implementation", bom)
            add("androidTestImplementation", bom)
            add("implementation", libs.findBundle("compose").get())
            add("debugImplementation", libs.lib("compose-ui-tooling"))
            add("debugImplementation", libs.lib("compose-ui-test-manifest"))
            add("testImplementation", libs.lib("compose-ui-test-junit4"))
            add("testImplementation", libs.lib("robolectric"))
            add("testImplementation", libs.lib("androidx-test-junit"))
            add("testImplementation", libs.lib("roborazzi"))
            add("testImplementation", libs.lib("roborazzi-compose"))
            add("testImplementation", libs.lib("roborazzi-junit"))
            add("androidTestImplementation", libs.lib("compose-ui-test-junit4"))
            add("androidTestImplementation", libs.findBundle("android-test").get())
        }
    }
}

/** Only the Compose compiler and runtime, for a module that has composition locals but draws nothing. */
class AndroidComposeRuntimePlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("org.jetbrains.kotlin.plugin.compose")
        extensions.getByType<CommonExtension>().buildFeatures.compose = true
        dependencies {
            add("implementation", platform(libs.lib("compose-bom")))
            add("implementation", libs.lib("compose-runtime"))
        }
    }
}

class SerializationPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("org.jetbrains.kotlin.plugin.serialization")
        dependencies { add("implementation", libs.lib("kotlinx-serialization-json")) }
    }
}

class AndroidHiltPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("com.google.devtools.ksp")
        pluginManager.apply("com.google.dagger.hilt.android")
        dependencies {
            add("implementation", libs.lib("hilt-android"))
            add("ksp", libs.lib("hilt-compiler"))
        }
        // Hilt 2.61 brings a reader for Kotlin 2.4 classes at most. Drop this when Hilt reads the Kotlin of the catalog.
        val metadata = libs.lib("kotlin-metadata").get().toString()
        configurations.configureEach {
            if (name.startsWith("hiltAnnotationProcessor") || name.startsWith("ksp")) resolutionStrategy.force(metadata)
        }
    }
}

/** A `:feature:*` module: screens and view models. It sees every core module and never another feature. */
class AndroidFeaturePlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("rc.android.library")
        pluginManager.apply("rc.android.compose")
        pluginManager.apply("rc.android.hilt")
        pluginManager.apply("rc.serialization")
        dependencies {
            for (core in listOf("chess", "engine", "data", "realtime", "designsystem", "board")) {
                add("implementation", project(":core:$core"))
            }
            add("implementation", libs.lib("kotlinx-coroutines-android"))
            add("implementation", libs.lib("kotlinx-collections-immutable"))
            add("implementation", libs.lib("androidx-activity-compose"))
            add("implementation", libs.lib("androidx-lifecycle-runtime-compose"))
            add("implementation", libs.lib("androidx-lifecycle-viewmodel-compose"))
            add("implementation", libs.lib("androidx-hilt-viewmodel-compose"))
            add("implementation", libs.lib("coil-compose"))
        }
    }
}

class AndroidApplicationPlugin : Plugin<Project> {
    override fun apply(target: Project) = with(target) {
        pluginManager.apply("com.android.application")
        extensions.configure<ApplicationExtension> {
            configureAndroid(this)
            namespace = RcApp.NAMESPACE
            ndkVersion = RcApp.NDK
            defaultConfig {
                applicationId = RcApp.APPLICATION_ID
                targetSdk = RcApp.TARGET_SDK
                versionCode = RcApp.VERSION_CODE
                versionName = RcApp.VERSION_NAME
            }
            buildFeatures.buildConfig = true
            lint.checkDependencies = true
        }
        pluginManager.apply("rc.android.compose")
        pluginManager.apply("rc.android.hilt")
        pluginManager.apply("rc.serialization")
        // Firebase needs the file from the Firebase console. Without it the push service stays silent and nothing breaks.
        if (file("google-services.json").exists()) pluginManager.apply("com.google.gms.google-services")
        configureKotlin()
        configureUnitTests()
    }
}
