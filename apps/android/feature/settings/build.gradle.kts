import org.gradle.api.tasks.PathSensitivity

plugins {
    id("rc.android.feature")
}

dependencies {
    // Changes of e-mail address and password go straight to Clerk; Lichess signs in on its own page in a Custom Tab.
    implementation(libs.clerk.api)
    implementation(libs.androidx.browser)
}

// The tests read the answers of the server from the shared fixtures.
val scenarios = isolated.rootProject.projectDirectory.dir("../../packages/native-fixtures/scenarios")
tasks.withType<Test>().configureEach { inputs.dir(scenarios).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE) }
