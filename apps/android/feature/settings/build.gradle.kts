import org.gradle.api.tasks.PathSensitivity

plugins {
    id("rc.android.feature")
}

dependencies {
    // Changes of e-mail address and password go straight to Clerk; Lichess signs in on its own page in a Custom Tab.
    implementation(libs.clerk.api)
    implementation(libs.androidx.browser)
    // The pages read many services: the tests give them the ones they need.
    testImplementation(libs.mockk)
}

// The tests read the answers of the server from the shared fixtures.
val scenarios = isolated.rootProject.projectDirectory.dir("../../packages/native-fixtures/scenarios")
tasks.withType<Test>().configureEach { inputs.dir(scenarios).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE) }

// `LicencesTest` compares the licences in the app with what the modules use.
val modules = isolated.rootProject.projectDirectory.asFileTree.matching {
    include("app/build.gradle.kts", "core/*/build.gradle.kts", "feature/*/build.gradle.kts", "gradle/libs.versions.toml", "build-logic/src/**/*.kt")
}
tasks.withType<Test>().configureEach { inputs.files(modules).withPropertyName("modules").withPathSensitivity(PathSensitivity.RELATIVE) }
