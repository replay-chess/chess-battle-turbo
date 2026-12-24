import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `kotlin-dsl`
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
        allWarningsAsErrors = true
    }
}

// On the runtime classpath (not compileOnly), so that every module gets all plugins from one class loader and no
// module has to name a version.
dependencies {
    implementation(libs.gradle.android)
    implementation(libs.gradle.kotlin)
    implementation(libs.gradle.kotlin.compose)
    implementation(libs.gradle.kotlin.serialization)
    implementation(libs.gradle.ksp)
    implementation(libs.gradle.hilt)
    implementation(libs.gradle.google.services)
    implementation(libs.gradle.roborazzi)
}

gradlePlugin {
    plugins {
        register("rc.jvm.library") {
            id = name
            implementationClass = "JvmLibraryPlugin"
        }
        register("rc.android.library") {
            id = name
            implementationClass = "AndroidLibraryPlugin"
        }
        register("rc.android.compose") {
            id = name
            implementationClass = "AndroidComposePlugin"
        }
        register("rc.android.compose.runtime") {
            id = name
            implementationClass = "AndroidComposeRuntimePlugin"
        }
        register("rc.android.hilt") {
            id = name
            implementationClass = "AndroidHiltPlugin"
        }
        register("rc.android.feature") {
            id = name
            implementationClass = "AndroidFeaturePlugin"
        }
        register("rc.android.application") {
            id = name
            implementationClass = "AndroidApplicationPlugin"
        }
        register("rc.serialization") {
            id = name
            implementationClass = "SerializationPlugin"
        }
    }
}
