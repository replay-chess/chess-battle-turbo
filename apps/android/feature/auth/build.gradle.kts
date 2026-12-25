plugins {
    id("rc.android.feature")
}

dependencies {
    implementation(libs.clerk.api)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.credentials)
}

// The tests read the answers of packages/native-fixtures.
val scenarios = isolated.rootProject.projectDirectory.dir("../../packages/native-fixtures/scenarios")
tasks.withType<Test>().configureEach {
    inputs.dir(scenarios).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE)
}
