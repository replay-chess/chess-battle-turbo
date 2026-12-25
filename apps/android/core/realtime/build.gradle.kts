plugins {
    id("rc.android.library")
    id("rc.android.hilt")
    id("rc.serialization")
}

dependencies {
    // Game states and actions speak of sides and squares.
    api(project(":core:chess"))
    api(project(":core:data"))
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    androidTestImplementation(libs.bundles.android.test)
}

val repo = isolated.rootProject.projectDirectory.dir("../..")

// The tests read the golden transcripts and the socket scripts of the fixture mode where they are.
tasks.withType<Test>().configureEach {
    val fixtures = listOf(repo.dir("packages/chess-fixtures/socket"), repo.dir("packages/native-fixtures/scenarios"))
    for ((index, dir) in fixtures.withIndex()) {
        inputs.dir(dir).withPropertyName("fixtures$index").withPathSensitivity(PathSensitivity.RELATIVE)
    }
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
